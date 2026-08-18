import { execFileSync, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";

import { MAX_FFMPEG_STDERR_BYTES, MAX_VOICE_NOTE_OUTPUT_BYTES, transcodeVoiceNote } from "../src/transcode.js";
import type { FfmpegChild, SpawnFfmpeg } from "../src/transcode.js";

function tinyWav(): Buffer {
  const samples = Buffer.alloc(960);
  const wav = Buffer.alloc(44 + samples.length);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(48_000, 24);
  wav.writeUInt32LE(96_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples.length, 40);
  samples.copy(wav, 44);
  return wav;
}

const validOpus = Buffer.concat([Buffer.from("OggS"), Buffer.alloc(24), Buffer.from("OpusHead")]);

function child(afterStart?: (child: EventEmitter & { stdout: PassThrough; stderr: PassThrough }) => void): FfmpegChild {
  const process = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => true)
  });
  queueMicrotask(() => afterStart?.(process));
  return process as unknown as FfmpegChild;
}

function spawnThat(afterStart?: (child: EventEmitter & { stdout: PassThrough; stderr: PassThrough }) => void): SpawnFfmpeg {
  return vi.fn(() => child(afterStart)) as unknown as SpawnFfmpeg;
}

describe("buffered Ogg/Opus voice-note transcoding", () => {
  it("uses fixed direct argv and rejects malformed source before spawning", async () => {
    const spawn = spawnThat((process) => {
      process.stdout.write(validOpus);
      process.emit("close", 0);
    });
    await transcodeVoiceNote(tinyWav(), { ffmpegPath: "ffmpeg; touch /tmp/not-run", bitrateKbps: 32, inputFormat: "wav", timeoutMs: 1_000 }, spawn);

    expect(spawn).toHaveBeenCalledWith("ffmpeg; touch /tmp/not-run", expect.arrayContaining(["-i", "pipe:0", "-c:a", "libopus", "-application", "voip", "-ac", "1", "-ar", "48000", "-map_metadata", "-1", "pipe:1"]), { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: false });
    expect((spawn as ReturnType<typeof vi.fn>).mock.calls[0]![1]).not.toContain("/tmp/not-run");

    const shouldNotSpawn = vi.fn() as unknown as SpawnFfmpeg;
    await expect(transcodeVoiceNote(Buffer.from("not a wav"), { ffmpegPath: "ffmpeg", bitrateKbps: 32, inputFormat: "wav", timeoutMs: 1_000 }, shouldNotSpawn)).rejects.toThrow("Voice-note transcoding failed");
    expect(shouldNotSpawn).not.toHaveBeenCalled();
  });

  it("fails closed on missing FFmpeg, child failure, timeout, invalid output, output cap, and stderr cap", async () => {
    await expect(transcodeVoiceNote(tinyWav(), { ffmpegPath: "/definitely/not/an/ffmpeg", bitrateKbps: 32, inputFormat: "wav", timeoutMs: 100 }, spawnThat())).rejects.toThrow("Voice-note transcoding failed");

    for (const afterStart of [
      (process: EventEmitter) => process.emit("close", 1),
      (process: EventEmitter & { stdout: PassThrough }) => { process.stdout.write("not-ogg"); process.emit("close", 0); },
      (process: EventEmitter & { stdout: PassThrough }) => { process.stdout.write(Buffer.alloc(MAX_VOICE_NOTE_OUTPUT_BYTES + 1)); },
      (process: EventEmitter & { stderr: PassThrough }) => { process.stderr.write(Buffer.alloc(MAX_FFMPEG_STDERR_BYTES + 1)); }
    ]) {
      await expect(transcodeVoiceNote(tinyWav(), { ffmpegPath: "ffmpeg", bitrateKbps: 32, inputFormat: "wav", timeoutMs: 1_000 }, spawnThat(afterStart as never))).rejects.toThrow("Voice-note transcoding failed");
    }

    const neverChild = child();
    const neverSpawn = vi.fn(() => neverChild) as unknown as SpawnFfmpeg;
    await expect(transcodeVoiceNote(tinyWav(), { ffmpegPath: "ffmpeg", bitrateKbps: 32, inputFormat: "wav", timeoutMs: 10 }, neverSpawn)).rejects.toThrow("Voice-note transcoding failed");
    expect(neverChild.kill).toHaveBeenCalled();
  });

  const ffmpegWithLibopus = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" }).status === 0 && spawnSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" }).stdout.includes("libopus");
  const integration = ffmpegWithLibopus ? it : it.skip;

  integration("creates a nonempty Ogg/Opus mono 48 kHz artifact with local FFmpeg/libopus (skipped only when unavailable)", async () => {
    const opus = await transcodeVoiceNote(tinyWav(), { ffmpegPath: "ffmpeg", bitrateKbps: 32, inputFormat: "wav", timeoutMs: 10_000 });
    expect(opus.length).toBeGreaterThan(0);
    const raw = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=format_name:stream=codec_name,codec_type,sample_rate,channels", "-of", "json", "pipe:0"], { input: opus, encoding: "utf8" });
    const probe = JSON.parse(raw) as { format: { format_name: string }; streams: Array<{ codec_name: string; codec_type: string; sample_rate: string; channels: number }> };
    expect(probe.format.format_name).toContain("ogg");
    expect(probe.streams).toContainEqual(expect.objectContaining({ codec_name: "opus", codec_type: "audio", sample_rate: "48000", channels: 1 }));
  });
});

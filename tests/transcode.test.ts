import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { access, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";

import { MAX_OPUSENC_STDERR_BYTES, MAX_VOICE_NOTE_OUTPUT_BYTES, transcodeVoiceNote, VOICE_NOTE_TEMP_PREFIX } from "../src/transcode.js";
import type { OpusencChild, SpawnOpusenc } from "../src/transcode.js";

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
type FakeProcess = EventEmitter & { stderr: PassThrough; kill: ReturnType<typeof vi.fn> };
type Start = (args: readonly string[], process: FakeProcess) => void | Promise<void>;

function child(args: readonly string[], afterStart?: Start): OpusencChild {
  const process = Object.assign(new EventEmitter(), { stderr: new PassThrough(), kill: vi.fn(() => true) });
  queueMicrotask(() => {
    void Promise.resolve(afterStart?.(args, process)).catch(() => process.emit("error", new Error("test callback failed")));
  });
  return process as unknown as OpusencChild;
}

function spawnThat(afterStart?: Start): SpawnOpusenc {
  return vi.fn((_command: string, args: readonly string[]) => child(args, afterStart)) as unknown as SpawnOpusenc;
}

describe("buffered opusenc voice-note transcoding", () => {
  it("uses fixed direct argv, does not interpolate user input, and rejects malformed source before spawning", async () => {
    let successfulOutputPath: string | undefined;
    const spawn = spawnThat(async (args, process) => {
      successfulOutputPath = args.at(-1);
      await writeFile(args.at(-1)!, validOpus);
      process.emit("close", 0);
    });
    await transcodeVoiceNote(tinyWav(), { opusencPath: "opusenc; touch /tmp/not-run", bitrateKbps: 32, inputFormat: "wav", timeoutMs: 1_000 }, spawn);

    expect(spawn).toHaveBeenCalledWith("opusenc; touch /tmp/not-run", expect.arrayContaining(["--quiet", "--discard-comments", "--downmix-mono", "--bitrate", "32"]), { stdio: ["ignore", "ignore", "pipe"], windowsHide: true, shell: false });
    const args = (spawn as ReturnType<typeof vi.fn>).mock.calls[0]![1] as string[];
    expect(args).not.toContain("/tmp/not-run");
    expect(args.at(-2)).toMatch(new RegExp(`${VOICE_NOTE_TEMP_PREFIX}.*\\/input\\.wav$`));
    expect(args.at(-1)).toMatch(new RegExp(`${VOICE_NOTE_TEMP_PREFIX}.*\\/voice\\.opus$`));
    await expect(access(dirname(successfulOutputPath!))).rejects.toMatchObject({ code: "ENOENT" });

    const shouldNotSpawn = vi.fn() as unknown as SpawnOpusenc;
    await expect(transcodeVoiceNote(Buffer.alloc(0), { opusencPath: "opusenc", bitrateKbps: 32, inputFormat: "wav", timeoutMs: 1_000 }, shouldNotSpawn)).rejects.toThrow("Voice-note transcoding failed");
    await expect(transcodeVoiceNote(Buffer.from("not a wav"), { opusencPath: "opusenc", bitrateKbps: 32, inputFormat: "wav", timeoutMs: 1_000 }, shouldNotSpawn)).rejects.toThrow("Voice-note transcoding failed");
    expect(shouldNotSpawn).not.toHaveBeenCalled();
  });

  it("fails closed and removes its workspace for missing executable, child failure, timeout, malformed/oversize output, and stderr cap", async () => {
    await expect(transcodeVoiceNote(tinyWav(), { opusencPath: "/definitely/not/an/opusenc", bitrateKbps: 32, inputFormat: "wav", timeoutMs: 100 })).rejects.toThrow("Voice-note transcoding failed");

    const cases: Start[] = [
      (_args, process) => { process.emit("close", 1); },
      (_args, process) => { process.emit("error", new Error("child failure")); },
      async (args, process) => { await writeFile(args.at(-1)!, Buffer.alloc(0)); process.emit("close", 0); },
      async (args, process) => { await writeFile(args.at(-1)!, "not-ogg"); process.emit("close", 0); },
      async (args, process) => { await writeFile(args.at(-1)!, Buffer.alloc(MAX_VOICE_NOTE_OUTPUT_BYTES + 1)); process.emit("close", 0); },
      (_args, process) => { process.stderr.write(Buffer.alloc(MAX_OPUSENC_STDERR_BYTES + 1)); }
    ];
    for (const afterStart of cases) {
      let outputPath: string | undefined;
      const spawn = vi.fn((_command: string, args: readonly string[]) => {
        outputPath = args.at(-1);
        return child(args, afterStart);
      }) as unknown as SpawnOpusenc;
      await expect(transcodeVoiceNote(tinyWav(), { opusencPath: "opusenc", bitrateKbps: 32, inputFormat: "wav", timeoutMs: 1_000 }, spawn)).rejects.toThrow("Voice-note transcoding failed");
      await expect(access(dirname(outputPath!))).rejects.toMatchObject({ code: "ENOENT" });
    }

    let neverChild: OpusencChild | undefined;
    let neverOutputPath: string | undefined;
    const neverSpawn = vi.fn((_command: string, args: readonly string[]) => {
      neverOutputPath = args.at(-1);
      neverChild = child(args);
      return neverChild;
    }) as unknown as SpawnOpusenc;
    await expect(transcodeVoiceNote(tinyWav(), { opusencPath: "opusenc", bitrateKbps: 32, inputFormat: "wav", timeoutMs: 10 }, neverSpawn)).rejects.toThrow("Voice-note transcoding failed");
    expect(neverChild!.kill).toHaveBeenCalled();
    await expect(access(dirname(neverOutputPath!))).rejects.toMatchObject({ code: "ENOENT" });
  });

  const opusencAvailable = spawnSync("opusenc", ["--version"], { encoding: "utf8" }).status === 0;
  const integration = opusencAvailable ? it : it.skip;

  integration("creates a nonempty Ogg/Opus artifact with local opusenc (skipped: opusenc unavailable)", async () => {
    const opus = await transcodeVoiceNote(tinyWav(), { opusencPath: "opusenc", bitrateKbps: 32, inputFormat: "wav", timeoutMs: 10_000 });
    expect(opus.length).toBeGreaterThan(0);
    expect(opus.subarray(0, 4)).toEqual(Buffer.from("OggS"));
    expect(opus.includes(Buffer.from("OpusHead"))).toBe(true);
  });
});

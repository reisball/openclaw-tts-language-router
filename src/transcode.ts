import { spawn as nodeSpawn } from "node:child_process";

import type { SpeechFormat } from "./config.js";

/** Conservative standalone caps; the public beta.2 plugin API exposes no media limit. */
export const MAX_VOICE_NOTE_INPUT_BYTES = 16 * 1024 * 1024;
export const MAX_VOICE_NOTE_OUTPUT_BYTES = 2 * 1024 * 1024;
export const MAX_FFMPEG_STDERR_BYTES = 16 * 1024;

export interface FfmpegChild {
  stdin: NodeJS.WritableStream | null;
  stdout: NodeJS.ReadableStream;
  stderr: NodeJS.ReadableStream;
  kill: () => boolean;
  once: (event: "error" | "close", listener: (value?: Error | number | null) => void) => FfmpegChild;
}

export type SpawnFfmpeg = (command: string, args: readonly string[], options: { stdio: ["pipe", "pipe", "pipe"]; windowsHide: boolean; shell: false }) => FfmpegChild;

export interface VoiceNoteTranscodeOptions {
  ffmpegPath: string;
  bitrateKbps: number;
  inputFormat: SpeechFormat;
  timeoutMs: number;
}

function validWav(input: Buffer): boolean {
  return input.length >= 12 && input.subarray(0, 4).equals(Buffer.from("RIFF")) && input.subarray(8, 12).equals(Buffer.from("WAVE"));
}

function validOggOpus(output: Buffer): boolean {
  return output.length >= 32 && output.subarray(0, 4).equals(Buffer.from("OggS")) && output.subarray(0, Math.min(output.length, 64 * 1024)).includes(Buffer.from("OpusHead"));
}

function fail(): Error {
  return new Error("Voice-note transcoding failed.");
}

/**
 * Converts buffered source audio to the exact Ogg/Opus stream Telegram accepts.
 * All process diagnostics remain internal: callers must replace this error with
 * their provider-safe failure message.
 */
export async function transcodeVoiceNote(input: Buffer, options: VoiceNoteTranscodeOptions, spawnFfmpeg: SpawnFfmpeg = nodeSpawn as SpawnFfmpeg): Promise<Buffer> {
  if (input.length === 0 || input.length > MAX_VOICE_NOTE_INPUT_BYTES || options.timeoutMs <= 0 || (options.inputFormat === "wav" && !validWav(input))) {
    throw fail();
  }

  const args = [
    "-hide_banner", "-loglevel", "error",
    "-i", "pipe:0",
    "-map_metadata", "-1",
    "-vn",
    "-ac", "1",
    "-ar", "48000",
    "-c:a", "libopus",
    "-application", "voip",
    "-b:a", `${options.bitrateKbps}k`,
    "-f", "ogg",
    "pipe:1"
  ];

  let child: FfmpegChild;
  try {
    child = spawnFfmpeg(options.ffmpegPath, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: false });
  } catch {
    throw fail();
  }
  const stdin = child.stdin;
  if (!stdin) {
    child.kill();
    throw fail();
  }

  return await new Promise<Buffer>((resolve, reject) => {
    const output: Buffer[] = [];
    let outputSize = 0;
    let stderrSize = 0;
    let finished = false;
    const timer = setTimeout(() => finish(), options.timeoutMs);

    function finish(result?: Buffer): void {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.kill();
      if (result && validOggOpus(result)) resolve(result);
      else reject(fail());
    }

    child.once("error", () => finish());
    child.once("close", (code) => {
      if (code !== 0 || outputSize === 0) return finish();
      finish(Buffer.concat(output, outputSize));
    });
    child.stdout.on("data", (chunk: Buffer | Uint8Array) => {
      const bytes = Buffer.from(chunk);
      outputSize += bytes.length;
      if (outputSize > MAX_VOICE_NOTE_OUTPUT_BYTES) return finish();
      output.push(bytes);
    });
    child.stderr.on("data", (chunk: Buffer | Uint8Array) => {
      stderrSize += Buffer.byteLength(chunk);
      if (stderrSize > MAX_FFMPEG_STDERR_BYTES) finish();
    });
    stdin.once("error", () => finish());
    stdin.end(input);
  });
}

/** Reads a fetch body incrementally, bounding source buffering and deadline use. */
export async function readBoundedAudio(body: ReadableStream<Uint8Array>, maxBytes: number, timeoutMs: number): Promise<Buffer> {
  if (timeoutMs <= 0) throw fail();
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  const deadline = Date.now() + timeoutMs;
  try {
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw fail();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const next = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(fail()), remaining); })
      ]).finally(() => { if (timer) clearTimeout(timer); });
      if (next.done) break;
      const chunk = Buffer.from(next.value);
      total += chunk.length;
      if (total > maxBytes) throw fail();
      chunks.push(chunk);
    }
  } catch {
    await reader.cancel().catch(() => {});
    throw fail();
  }
  return Buffer.concat(chunks, total);
}

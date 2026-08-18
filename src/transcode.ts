import { spawn as nodeSpawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SpeechFormat } from "./config.js";

/** Conservative standalone caps; the public beta.2 plugin API exposes no media limit. */
export const MAX_VOICE_NOTE_INPUT_BYTES = 16 * 1024 * 1024;
export const MAX_VOICE_NOTE_OUTPUT_BYTES = 2 * 1024 * 1024;
export const MAX_OPUSENC_STDERR_BYTES = 16 * 1024;
export const VOICE_NOTE_TEMP_PREFIX = "openclaw-tts-opus-";

export interface OpusencChild {
  stderr: NodeJS.ReadableStream | null;
  kill: () => boolean;
  once: (event: "error" | "close", listener: (value?: Error | number | null) => void) => OpusencChild;
}

export type SpawnOpusenc = (command: string, args: readonly string[], options: { stdio: ["ignore", "ignore", "pipe"]; windowsHide: boolean; shell: false }) => OpusencChild;

export interface VoiceNoteTranscodeOptions {
  opusencPath: string;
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

function remainingTimeout(deadline: number): number {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw fail();
  return remaining;
}

async function runOpusenc(opusencPath: string, inputPath: string, outputPath: string, bitrateKbps: number, timeoutMs: number, spawnOpusenc: SpawnOpusenc): Promise<void> {
  let child: OpusencChild;
  try {
    child = spawnOpusenc(opusencPath, ["--quiet", "--discard-comments", "--downmix-mono", "--bitrate", String(bitrateKbps), inputPath, outputPath], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true, shell: false });
  } catch {
    throw fail();
  }

  await new Promise<void>((resolve, reject) => {
    let stderrSize = 0;
    let finished = false;
    const timer = setTimeout(() => finish(false), timeoutMs);

    function finish(success: boolean): void {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (!success) child.kill();
      if (success) resolve();
      else reject(fail());
    }

    child.once("error", () => finish(false));
    child.once("close", (code) => finish(code === 0));
    if (!child.stderr) return finish(false);
    child.stderr.on("data", (chunk: Buffer | Uint8Array) => {
      stderrSize += Buffer.byteLength(chunk);
      if (stderrSize > MAX_OPUSENC_STDERR_BYTES) finish(false);
    });
  });
}

/**
 * Converts a buffered WAV to the Ogg/Opus form Telegram accepts. opusenc uses
 * filenames, so a unique process-owned directory prevents filename races and
 * permits unconditional cleanup without exposing request data in a pathname.
 */
export async function transcodeVoiceNote(input: Buffer, options: VoiceNoteTranscodeOptions, spawnOpusenc: SpawnOpusenc = nodeSpawn as SpawnOpusenc): Promise<Buffer> {
  if (input.length === 0 || input.length > MAX_VOICE_NOTE_INPUT_BYTES || options.timeoutMs <= 0 || !Number.isInteger(options.bitrateKbps) || options.bitrateKbps < 6 || options.bitrateKbps > 128 || options.inputFormat !== "wav" || !validWav(input)) {
    throw fail();
  }

  let workspace: string | undefined;
  const deadline = Date.now() + options.timeoutMs;
  try {
    workspace = await mkdtemp(join(tmpdir(), VOICE_NOTE_TEMP_PREFIX));
    const inputPath = join(workspace, "input.wav");
    const outputPath = join(workspace, "voice.opus");
    await writeFile(inputPath, input, { mode: 0o600 });
    await runOpusenc(options.opusencPath, inputPath, outputPath, options.bitrateKbps, remainingTimeout(deadline), spawnOpusenc);
    const outputInfo = await stat(outputPath);
    remainingTimeout(deadline);
    if (outputInfo.size <= 0 || outputInfo.size > MAX_VOICE_NOTE_OUTPUT_BYTES) throw fail();
    const output = await readFile(outputPath);
    remainingTimeout(deadline);
    if (!validOggOpus(output)) throw fail();
    return output;
  } catch {
    throw fail();
  } finally {
    if (workspace) await rm(workspace, { recursive: true, force: true, maxRetries: 3 });
  }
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

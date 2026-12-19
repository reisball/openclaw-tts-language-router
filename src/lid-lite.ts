import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { PLUGIN_ID, type RouteKey } from "./constants.js";
import { prepareDetectionText, type DetectionResult, type LanguageDetector } from "./detect.js";

const MODEL_URL = "https://huggingface.co/olaverse/lid-lite-608/resolve/ac18aabc62d28050898c48f10ddd6b989daf2032/model.ftz";
const MODEL_SIZE = 37_230_768;
const MODEL_SHA256 = "fa405a26640a586587a058673d2a24c2bd423c8e166f099528222a776459f68e";
const LID_LABELS = new Map<string, RouteKey>([
  ["deu_Latn", "de"], ["eng_Latn", "en"], ["spa_Latn", "es"],
  ["fra_Latn", "fr"], ["ita_Latn", "it"], ["cmn_Hani", "zh"]
]);

export const LID_DOWNLOAD_COMMAND = "openclaw tts-language-router download-model";

function modelFile(stateDir: string): string {
  return join(stateDir, "models", PLUGIN_ID, "lid-lite-608", `model-${MODEL_SHA256}.ftz`);
}

function verify(bytes: Uint8Array): void {
  if (bytes.byteLength !== MODEL_SIZE || createHash("sha256").update(bytes).digest("hex") !== MODEL_SHA256) {
    throw new Error("lid-lite-608 model does not match the pinned size and SHA-256.");
  }
}

class InvalidCachedModel extends Error {}

async function readModel(file: string): Promise<ArrayBuffer> {
  const handle = await open(file, "r");
  try {
    if ((await handle.stat()).size !== MODEL_SIZE) throw new InvalidCachedModel(`Unexpected lid-lite-608 model size: ${file}`);
    const bytes = new Uint8Array(MODEL_SIZE);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== MODEL_SIZE) throw new InvalidCachedModel(`Incomplete lid-lite-608 model: ${file}`);
    try {
      verify(bytes);
    } catch (error) {
      throw new InvalidCachedModel(`Invalid lid-lite-608 model: ${file}`, { cause: error });
    }
    return bytes.buffer;
  } finally {
    await handle.close();
  }
}

export async function downloadLidLite(stateDir: string, fetchModel: typeof fetch = fetch): Promise<void> {
  const file = modelFile(stateDir);
  try {
    await readModel(file);
    return;
  } catch (error) {
    if (!(error instanceof InvalidCachedModel) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resetStallTimer!: () => void;
  // Bound header/body inactivity, not total transfer time. Racing also covers
  // injected streams whose pending reads do not observe the fetch signal.
  const stalled = new Promise<never>((_resolve, reject) => {
    resetStallTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const error = new DOMException("lid-lite-608 download stalled for 120 seconds.", "TimeoutError");
        controller.abort(error);
        reject(error);
      }, 120_000);
    };
    resetStallTimer();
  });
  const bytes = new Uint8Array(MODEL_SIZE);
  let offset = 0;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let complete = false;
  try {
    // One race for the transfer avoids retaining a stalled-promise reaction
    // for every chunk in a long-running download.
    await Promise.race([(async () => {
      const response = await fetchModel(MODEL_URL, { signal: controller.signal });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(`lid-lite-608 download failed (HTTP ${response.status}).`);
      }
      reader = response.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          complete = true;
          break;
        }
        if (value.byteLength > 0) resetStallTimer();
        if (offset + value.byteLength > MODEL_SIZE) throw new Error("Unexpected lid-lite-608 download size.");
        bytes.set(value, offset);
        offset += value.byteLength;
      }
    })(), stalled]);
  } finally {
    clearTimeout(timer);
    if (reader) {
      if (!complete) await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
  if (offset !== MODEL_SIZE) throw new Error("Incomplete lid-lite-608 download.");
  verify(bytes);

  const parent = dirname(file);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(join(parent, ".download-"));
  try {
    const staged = join(temp, "model.ftz");
    await writeFile(staged, bytes, { mode: 0o600 });
    await rename(staged, file);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function loadModel(stateDir: string) {
  const bytes = await readModel(modelFile(stateDir));
  const { initFastText } = await import("@xushengfeng/fasttext_wasm");
  const runtime = await initFastText();
  return await runtime.FastText().loadModel(bytes);
}

export function classifyLidLite(
  text: string,
  prediction: readonly [number, string] | undefined
): DetectionResult {
  const [score, label] = prediction ?? [0, ""];
  // The model's approximate softmax can return just over 1.
  const confidence = Math.min(1, score);
  if (!Number.isFinite(score) || confidence < 0.7) return { confidence: 0, category: "ambiguous" };
  const language = LID_LABELS.get(label.replace(/^__label__/u, ""));
  if (!language) return { confidence, category: "unsupported" };
  if (language === "zh" ? (text.match(/\p{L}/gu)?.length ?? 0) < 3 : (text.match(/\p{L}[\p{L}\p{M}]*(?:[-'’\u2010\u2011]\p{L}[\p{L}\p{M}]*)*/gu)?.length ?? 0) < 3) {
    return { confidence: 0, category: "ambiguous" };
  }
  return { language, confidence, category: "lid-lite" };
}

export function createLidLiteDetector(stateDir: () => string, warn: (message: string) => void): LanguageDetector {
  let model: ReturnType<typeof loadModel> | undefined;
  let warned = false;
  return {
    async detect(text, context) {
      const clean = prepareDetectionText(text, context);
      if (!/\p{L}/u.test(clean)) return { confidence: 0, category: "empty" };
      try {
        model ??= loadModel(stateDir());
        const result = (await model).predict(clean, 1, 0);
        try {
          return classifyLidLite(clean, result.size() ? result.get(0) : undefined);
        } finally {
          result.delete();
        }
      } catch (error) {
        if (!warned) {
          warned = true;
          const reason = error instanceof Error ? error.message : String(error);
          warn(`lid-lite-608 is unavailable (${reason}). Run "${LID_DOWNLOAD_COMMAND}" and restart, or select ELD.`);
        }
        return { confidence: 0, category: "ambiguous" };
      }
    }
  };
}

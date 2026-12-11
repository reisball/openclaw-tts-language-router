import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import entry from "../src/index.js";
import { classifyLidLite, createLidLiteDetector, downloadLidLite } from "../src/lid-lite.js";

const referenceModel = process.env.LID_LITE_TEST_MODEL;
const modelPath = (state: string) => join(state, "models", "openclaw-tts-language-router", "lid-lite-608",
  "model-fa405a26640a586587a058673d2a24c2bd423c8e166f099528222a776459f68e.ftz");

describe("optional lid-lite-608 detector", () => {
  it.each([
    ["this is an English transcript", "__label__eng_Latn", "en"],
    ["wir nehmen morgen den zug", "__label__deu_Latn", "de"],
    ["a qué hora sale el tren", "__label__spa_Latn", "es"],
    ["je cherche la gare", "__label__fra_Latn", "fr"],
    ["puoi dirmi dove andare", "__label__ita_Latn", "it"],
    ["这是一个中文转录", "__label__cmn_Hani", "zh"]
  ] as const)("maps %s only to a supported route", (text, label, language) => {
    expect(classifyLidLite(text, [1.00001, label])).toEqual({ language, confidence: 1, category: "lid-lite" });
  });

  it("does not substitute a supported language for an unsupported or weak winner", () => {
    expect(classifyLidLite("это русское предложение", [0.99, "__label__rus_Cyrl"]).category).toBe("unsupported");
    expect(classifyLidLite("this looks like English", [0.66, "__label__eng_Latn"]).language).toBeUndefined();
    expect(classifyLidLite("ok", [0.99, "__label__eng_Latn"]).language).toBeUndefined();
  });

  it("reports an unavailable model once without changing detector or fetching on inference", async () => {
    const state = await mkdtemp(join(tmpdir(), "lid-lite-unavailable-"));
    const warn = vi.fn();
    try {
      const adapter = createLidLiteDetector(() => state, warn);
      expect(await adapter.detect("[Audio]\n", "inbound")).toEqual({ confidence: 0, category: "empty" });
      expect(warn).not.toHaveBeenCalled();
      expect(await adapter.detect("[Audio]\nwir nehmen morgen den Zug", "inbound")).toEqual({ confidence: 0, category: "ambiguous" });
      expect(await adapter.detect("This is an English reply", "reply")).toEqual({ confidence: 0, category: "ambiguous" });
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("download-model"));
    } finally {
      await rm(state, { recursive: true, force: true });
    }
  });

  it("registers the documented download-model CLI command", () => {
    const action = vi.fn();
    const child = { description: vi.fn().mockReturnThis(), action };
    const command = vi.fn().mockReturnValue(child);
    const parent = { description: vi.fn().mockReturnThis(), command };
    const root = vi.fn().mockReturnValue(parent);
    const registerCli = vi.fn((register: (context: { program: { command: typeof root } }) => void) => {
      register({ program: { command: root } });
    });
    entry.register({ registerCli, registerSpeechProvider: vi.fn(), logger: {} } as never);
    expect(root).toHaveBeenCalledExactlyOnceWith("tts-language-router");
    expect(command).toHaveBeenCalledExactlyOnceWith("download-model");
    expect(action).toHaveBeenCalledExactlyOnceWith(expect.any(Function));
  });

  it("attempts to repair an invalid cached file without replacing it with a bad download", async () => {
    const state = await mkdtemp(join(tmpdir(), "lid-lite-repair-"));
    const file = modelPath(state);
    const download = vi.fn<typeof fetch>(async () => new Response("short"));
    try {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, "corrupt");
      await expect(downloadLidLite(state, download)).rejects.toThrow("Incomplete lid-lite-608 download");
      expect(download).toHaveBeenCalledOnce();
      expect(await readFile(file, "utf8")).toBe("corrupt");
    } finally {
      await rm(state, { recursive: true, force: true });
    }
  });

  it.skipIf(!referenceModel)("repairs the cache and preserves the punctuation expected by the pinned model", async () => {
    const state = await mkdtemp(join(tmpdir(), "lid-lite-reference-"));
    const file = modelPath(state);
    try {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, await readFile(referenceModel!));
      const warn = vi.fn();
      const adapter = createLidLiteDetector(() => state, warn);
      expect(await adapter.detect("[Audio]\nThanks, see you later.", "inbound")).toMatchObject({ language: "en" });
      expect(await adapter.detect("Your package will arrive on Monday.", "reply")).toMatchObject({ language: "en" });
      expect(warn).not.toHaveBeenCalled();

      const on = vi.fn();
      entry.register({
        pluginConfig: { languageDetector: "lid-lite-608", inboundLanguage: { enabled: true, agentIds: ["voice"] } },
        runtime: { state: { resolveStateDir: () => state } },
        registerCli: vi.fn(),
        registerSpeechProvider: vi.fn(),
        on,
        logger: { warn }
      } as never);
      expect(on).toHaveBeenCalledExactlyOnceWith("before_prompt_build", expect.any(Function));
      const instruction = on.mock.calls[0]![1]({ prompt: "[Audio]\nThanks, see you later." }, { agentId: "voice" });
      expect(instruction).toBeInstanceOf(Promise);
      await expect(instruction).resolves.toEqual({ appendSystemContext: "Reply to the user's current message in English (en)." });

      await writeFile(file, "corrupt");
      const data = await readFile(referenceModel!);
      const download = vi.fn<typeof fetch>(async () => new Response(new Uint8Array(data)));
      await downloadLidLite(state, download);
      expect(createHash("sha256").update(await readFile(file)).digest("hex"))
        .toBe(createHash("sha256").update(data).digest("hex"));
      await downloadLidLite(state, download);
      expect(download).toHaveBeenCalledOnce();
    } finally {
      await rm(state, { recursive: true, force: true });
    }
  }, 30_000);

  it("does not persist a truncated download", async () => {
    const state = await mkdtemp(join(tmpdir(), "lid-lite-download-"));
    const download = vi.fn<typeof fetch>(async () => new Response("short"));
    try {
      await expect(downloadLidLite(state, download)).rejects.toThrow("Incomplete lid-lite-608 download");
      await expect(downloadLidLite(state, download)).rejects.toThrow("Incomplete lid-lite-608 download");
      expect(download).toHaveBeenCalledTimes(2);
      expect(download).toHaveBeenCalledWith(
        expect.stringMatching(/^https:\/\/huggingface\.co\/olaverse\/lid-lite-608\/resolve\/[a-f0-9]{40}\/model\.ftz$/u),
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      );
    } finally {
      await rm(state, { recursive: true, force: true });
    }
  });
});

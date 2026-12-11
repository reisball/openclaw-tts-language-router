import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { classifyLidLite, createLidLiteDetector, downloadLidLite } from "../src/lid-lite.js";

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

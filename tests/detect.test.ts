import { describe, expect, it } from "vitest";

import { detectInboundLanguage, detectReplyLanguage } from "../src/detect.js";

describe("detectReplyLanguage", () => {
  it("detects clear German, English, and Spanish text locally", () => {
    expect(detectReplyLanguage("Dies ist eine klare deutsche Antwort und sie ist heute für dich.").language).toBe("de");
    expect(detectReplyLanguage("This is a clear English response and it will help you today.").language).toBe("en");
    expect(detectReplyLanguage("Esta es una respuesta clara en español y también es para ti hoy.").language).toBe("es");
  });

  it.each([
    ["fr", "euh tu peux me dire à quelle heure passe le prochain bus"],
    ["it", "ho lasciato le chiavi a mara chiamami quando arrivi"]
  ])("detects %s in voice-note transcripts", (language, text) => {
    expect(detectReplyLanguage(text).language).toBe(language);
    expect(detectInboundLanguage(text).language).toBe(language);
  });

  it("detects simplified, traditional, and neutral Han before Latin classification", () => {
    expect(detectReplyLanguage("这是一个清晰的中文回答，今天我们会继续。 ").language).toBe("zh-CN");
    expect(detectReplyLanguage("這是一個清晰的中文回答，今天我們會繼續。 ").language).toBe("zh-TW");
    expect(detectReplyLanguage("中文回答").language).toBe("zh");
  });

  it("keeps English for a transcript with a short Han place name", () => {
    const text = "the train will arrive at 北京 station in ten minutes";
    expect(detectReplyLanguage(text).language).toBe("en");
    expect(detectInboundLanguage(text).language).toBe("en");
  });

  it.each(["Max Mustermann", "max mustermann"])("abstains on the short name %s", (text) => {
    expect(detectReplyLanguage(text).language).toBeUndefined();
    expect(detectInboundLanguage(text).language).toBeUndefined();
  });

  it("abstains when consecutive sentences carry clear evidence for different languages", () => {
    const sentences = ["Danke für die Einladung.", "Gracias por la invitación."];
    for (const text of [sentences.join(" "), [...sentences].reverse().join(" ")]) {
      expect(detectReplyLanguage(text).category).toBe("mixed");
      expect(detectReplyLanguage(text).language).toBeUndefined();
      expect(detectInboundLanguage(text).category).toBe("mixed");
      expect(detectInboundLanguage(text).language).toBeUndefined();
    }
  });

  it("checks later parts of a long transcript even without punctuation", () => {
    const passages = [
      "we will meet at the station and then catch the train to the city center ".repeat(7).trim(),
      "después vamos a tomar el tren y recorrer el centro de la ciudad ".repeat(7).trim()
    ];
    for (const text of [passages.join(" "), [...passages].reverse().join(" ")]) {
      expect(detectReplyLanguage(text).category).toBe("mixed");
      expect(detectReplyLanguage(text).language).toBeUndefined();
      expect(detectInboundLanguage(text).category).toBe("mixed");
      expect(detectInboundLanguage(text).language).toBeUndefined();
    }
  });

  it("uses neutral zh for mixed Simplified and Traditional evidence", () => {
    expect(detectReplyLanguage("这是繁體中文和简体中文混合的回答。")).toMatchObject({ language: "zh", category: "han" });
  });

  it("ignores punctuation, emoji, URLs, Markdown, and code fences", () => {
    const text = "## Hello! 👋 This is a clear English response for you. https://example.invalid/x\n```js\nconst ignored = true;\n```";
    expect(detectReplyLanguage(text)).toMatchObject({ language: "en", category: "latin" });
  });

  it("refuses short and mixed Latin snippets", () => {
    expect(detectReplyLanguage("Hello!")).toMatchObject({ category: "ambiguous" });
    expect(detectReplyLanguage("Dies ist eine klare Antwort und the English response is clear today.").category).toBe("mixed");
  });

  it("does not let a tiny Han fragment override a dominant supported Latin reply", () => {
    expect(detectReplyLanguage("This is a clear English response with one 中 character and it will help you today.").language).toBe("en");
    expect(detectReplyLanguage("Dies ist eine klare deutsche Antwort mit einem 中 Zeichen und sie ist heute für dich.").language).toBe("de");
    expect(detectReplyLanguage("Esta es una respuesta clara con un 中 carácter y también es para ti hoy.").language).toBe("es");
  });

  it("treats Japanese Kana plus Kanji as unsupported rather than Chinese", () => {
    expect(detectReplyLanguage("これは日本語の回答です。漢字とかながあります。")).toMatchObject({ category: "unsupported" });
  });

  it("requires more evidence for an inbound Chinese reply instruction without changing output routing", () => {
    expect(detectReplyLanguage("中").language).toBe("zh");
    expect(detectInboundLanguage("中")).toMatchObject({ category: "ambiguous" });
    expect(detectInboundLanguage("你好").language).toBe("zh");
  });
});

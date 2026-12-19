import { describe, expect, it } from "vitest";

import { detectInboundLanguage, detectReplyLanguage, prepareDetectionText } from "../src/detect.js";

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

  it.each([
    "这是一个清晰的中文回答，今天我们会继续。",
    "這是一個清晰的中文回答，今天我們會繼續。"
  ])("returns zh for both reply and transcript: %s", (text) => {
    expect(detectReplyLanguage(text)).toMatchObject({ language: "zh", category: "eld" });
    expect(detectInboundLanguage("[Audio]\n" + text)).toMatchObject({ language: "zh", category: "eld" });
  });

  it.each(["明日の天気を教えてください。", "新宿駅東口", "日本語"])(
    "does not route Japanese text to zh: %s", (text) => {
      expect(detectReplyLanguage(text).language).toBeUndefined();
      expect(detectInboundLanguage(text).language).toBeUndefined();
    }
  );

  it("abstains when Chinese and English scores are close", () => {
    const text = "帮我把明天的会议改到三点 and send the updated meeting invite to the whole team";
    expect(detectInboundLanguage(text).language).toBeUndefined();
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
    expect(detectReplyLanguage("这是繁體中文和简体中文混合的回答。")).toMatchObject({ language: "zh", category: "eld" });
  });

  it("ignores punctuation, emoji, URLs, Markdown, and code fences", () => {
    const text = "## Hello! 👋 This is a clear English response for you. https://example.invalid/x\n```js\nconst ignored = true;\n```";
    expect(detectReplyLanguage(text)).toMatchObject({ language: "en", category: "eld" });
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

  it.each(["中", "你好", "中文回答"])("does not force zh on inconclusive input: %s", (text) => {
    expect(detectReplyLanguage(text).language).toBeUndefined();
    expect(detectInboundLanguage(text).language).toBeUndefined();
  });
});

describe("host audio transcript framing", () => {
  it.each(["Buenos días", "Sehr gut", "Danke schön", "euh tu peux me dire à quelle heure passe le prochain bus", "这是一个清晰的中文请求，今天我们会继续。"])("does not count the host label as transcript evidence: %s", (text) => {
    expect(detectInboundLanguage(`[Audio]\nTranscript:\n${text}`)).toEqual(detectInboundLanguage(text));
    expect(prepareDetectionText(`[Audio]\nTranscript:\n${text}`, "inbound")).toBe(prepareDetectionText(text, "inbound"));
  });

  it("excludes a caption and framing but preserves the transcript verbatim for either detector", () => {
    const text = "Merci, peux-tu me rappeler demain matin ?";
    const prompt = `[Audio]\r\nUser text:\r\nPlease listen to this voice message.\r\nTranscript:\r\n${text}`;
    expect(prepareDetectionText(prompt, "inbound")).toBe(text);
    expect(detectInboundLanguage(prompt)).toEqual(detectInboundLanguage(text));
  });

  it("does not remove label-like text from ordinary messages, replies or the transcript itself", () => {
    const text = "Transcript:\nthis is an ordinary English message";
    expect(prepareDetectionText(text, "inbound")).toBe("Transcript: this is an ordinary English message");
    expect(prepareDetectionText(`[Audio]\nTranscript:\n${text}`, "inbound")).toBe(prepareDetectionText(text, "inbound"));
    expect(prepareDetectionText(`[Audio]\nTranscript:\nhello there`, "reply")).toBe("[Audio] Transcript: hello there");
    expect(prepareDetectionText("[Audio]\nold unlabelled transcript", "inbound")).toBe("old unlabelled transcript");
  });

  it("leaves empty host transcripts empty", () => {
    expect(detectInboundLanguage("[Audio]\nTranscript:\n")).toEqual({ confidence: 0, category: "empty" });
    expect(prepareDetectionText("[Audio]\nUser text:\ncaption\nTranscript:\n", "inbound")).toBe("");
  });
});

import { eld } from "eld/extrasmall";
import type { RouteKey } from "./constants.js";

export type DetectionCategory = "han" | "latin" | "ambiguous" | "empty" | "mixed" | "unsupported";

export interface DetectionResult {
  language?: RouteKey;
  confidence: number;
  category: DetectionCategory;
}

export interface DetectionOptions {
  minimumHanCharacters?: number;
}

export interface LanguageDetector {
  detect(text: string, context: "reply" | "inbound"): DetectionResult;
}

export const localLanguageDetector: LanguageDetector = {
  detect: (text, context) => context === "inbound" ? detectInboundLanguage(text) : detectReplyLanguage(text)
};

const TRADITIONAL_ONLY = /[體臺灣萬與為國學語龍門風雲聽說讀寫樂還這個們裡後]/gu;
const SIMPLIFIED_ONLY = /[体台湾万与为国学语龙门风云听说读写乐还这个们里后]/gu;
const HAN = /\p{Script=Han}/gu;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const LATIN = /\p{Script=Latin}/gu;
const URL = /https?:\/\/\S+/giu;
const MARKDOWN_LINK_TARGET = /\]\([^)]*\)/gu;
const CODE_FENCE = /```[\s\S]*?```/gu;

function spokenText(text: string): string {
  return text
    .replace(CODE_FENCE, " ")
    .replace(MARKDOWN_LINK_TARGET, "]")
    .replace(URL, " ")
    .replace(/[#>*_`~|]/gu, " ")
    .replace(/[\p{Extended_Pictographic}\p{P}\p{S}\p{N}_]+/gu, " ");
}

function countMatches(text: string, expression: RegExp): number {
  return [...text.matchAll(expression)].length;
}

function detectHan(text: string): DetectionResult | undefined {
  const hanCount = [...text.matchAll(HAN)].length;
  if (hanCount === 0) return undefined;

  const traditionalCount = countMatches(text, TRADITIONAL_ONLY);
  const simplifiedCount = countMatches(text, SIMPLIFIED_ONLY);
  // Evidence from both writing systems is intentionally neutral: no regex
  // ordering can turn mixed Chinese content into a regional assertion.
  if (traditionalCount > 0 && simplifiedCount > 0) return { language: "zh", confidence: 0.9, category: "han" };
  if (traditionalCount > 0) return { language: "zh-TW", confidence: 0.99, category: "han" };
  if (simplifiedCount > 0) return { language: "zh-CN", confidence: 0.99, category: "han" };
  return { language: "zh", confidence: Math.min(0.98, 0.8 + hanCount / 100), category: "han" };
}

function detectLatin(text: string): DetectionResult {
  const count = countMatches(text, LATIN);
  if (count < 8) return { confidence: 0, category: text ? "ambiguous" : "empty" };
  const result = eld.detect(text);
  const language = result.language;
  if (result.isReliable() && (language === "de" || language === "en" || language === "es" || language === "fr" || language === "it")) {
    const scores = result.getScores();
    const confidence = scores[language] ?? 0;
    // ELD can mark a winner reliable even when the runner-up is nearly tied.
    if (Object.entries(scores).some(([other, score]) => other !== language && confidence - score < 0.10)) {
      return { confidence, category: "mixed" };
    }
    return { language, confidence, category: "latin" };
  }
  return { confidence: 0, category: "ambiguous" };
}

function detectLanguage(text: string, options: DetectionOptions): DetectionResult {
  const normalized = spokenText(text).trim();
  // Japanese combines Kanji with Kana. It is intentionally unsupported in v1,
  // so Kana prevents a Kanji-only Chinese classification.
  if (KANA.test(normalized)) return { confidence: 0, category: "unsupported" };

  const latin = detectLatin(normalized);
  const han = detectHan(normalized);
  if (han) {
    const hanCount = countMatches(normalized, HAN);
    const latinCount = countMatches(normalized, LATIN);
    // A small Han fragment (for example a quoted name) must not override a
    // clearly recognized supported Latin-language response.
    if (latin.language && hanCount / Math.max(1, hanCount + latinCount) <= 0.1) return latin;
    if (hanCount < (options.minimumHanCharacters ?? 1)) return { confidence: 0, category: "ambiguous" };
    return han;
  }

  return latin;
}

/** Detects final assistant-reply text for output TTS routing. */
export function detectReplyLanguage(text: string): DetectionResult {
  return detectLanguage(text, { minimumHanCharacters: 1 });
}

/**
 * Detects the current inbound prompt for response-language guidance. A single
 * Han character is too little evidence for a model-control instruction, while
 * the output router intentionally retains its established one-character route.
 */
export function detectInboundLanguage(text: string): DetectionResult {
  return detectLanguage(text, { minimumHanCharacters: 2 });
}

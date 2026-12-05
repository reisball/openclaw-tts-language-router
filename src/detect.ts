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

function stripNonSpeech(text: string): string {
  return text
    .replace(CODE_FENCE, " ")
    .replace(MARKDOWN_LINK_TARGET, "]")
    .replace(URL, " ");
}

function spokenText(text: string): string {
  return text.replace(/[#>*_`~|]/gu, " ")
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

function detectLatin(text: string, minimumMargin = 0.10): DetectionResult {
  const count = countMatches(text, LATIN);
  if (count < 8 || (text.match(/\p{Script=Latin}+/gu)?.length ?? 0) < 3) return { confidence: 0, category: text ? "ambiguous" : "empty" };
  const result = eld.detect(text);
  const language = result.language;
  if (result.isReliable() && (language === "de" || language === "en" || language === "es" || language === "fr" || language === "it")) {
    const scores = result.getScores();
    const confidence = scores[language] ?? 0;
    // ELD can mark a winner reliable even when the runner-up is nearly tied.
    if (Object.entries(scores).some(([other, score]) => other !== language && confidence - score < minimumMargin)) {
      return { confidence, category: "mixed" };
    }
    return { language, confidence, category: "latin" };
  }
  return { confidence: 0, category: "ambiguous" };
}

function detectLatinMessage(text: string, hasSmallHanFragment: boolean): DetectionResult {
  const latinText = (part: string) => spokenText(part).replace(HAN, " ").trim();
  const normalized = latinText(text);
  // Count words before punctuation stripping so a hyphenated name does not
  // manufacture a third word. ELD still receives its normal cleaned text.
  if ((text.match(/\p{Script=Latin}[\p{Script=Latin}\p{M}]*(?:[-\u2010\u2011]\p{Script=Latin}[\p{Script=Latin}\p{M}]*)*/gu)?.length ?? 0) < 3) {
    return { confidence: 0, category: normalized ? "ambiguous" : "empty" };
  }
  const whole = detectLatin(normalized, hasSmallHanFragment ? 0.08 : 0.10);
  const sentences = text.split(/[.!?。！？\r\n]+/u).map(latinText).filter(Boolean);
  // A short greeting cannot be classified on its own and shouldn't disable
  // corroboration of the only substantial passage.
  const passages = sentences.filter((sentence) => sentence.split(/\s+/u).length >= 3);
  const closeWinner = whole.category === "mixed" && passages.length === 1
    ? detectLatin(normalized, 0).language
    : undefined;
  let corroborated = false;
  let segmentLanguage: RouteKey | undefined;
  // ELD scores only a prefix of long inputs. Check independently usable
  // sentences and bounded word windows, including transcripts without punctuation.
  for (const sentence of sentences) {
    const words = sentence.split(/\s+/u);
    // A short transcript can contain two clauses even without punctuation.
    // Compare the halves only when there are enough words for both.
    if (words.length >= 8 && words.length <= 24) {
      const midpoint = Math.floor(words.length / 2);
      const firstText = words.slice(0, midpoint).join(" ");
      const secondText = words.slice(midpoint).join(" ");
      const first = detectLatin(firstText).language;
      const second = detectLatin(secondText).language;
      if (first && second && first !== second) return { confidence: 0, category: "mixed" };
      // Agreement at zero margin isn't enough: one half must independently
      // clear the normal margin so two weak matches cannot force a route.
      if (closeWinner !== undefined && (first === closeWinner || second === closeWinner)) {
        corroborated = (first ?? detectLatin(firstText, 0).language) === closeWinner
          && (second ?? detectLatin(secondText, 0).language) === closeWinner;
      }
    }
    for (let offset = 0; offset < words.length; offset += 24) {
      const segment = detectLatin(words.slice(offset, offset + 24).join(" "), 0.08);
      if (!segment.language) continue;
      if (segmentLanguage && segment.language !== segmentLanguage) {
        return { confidence: 0, category: "mixed" };
      }
      segmentLanguage = segment.language;
    }
  }
  return corroborated && closeWinner ? { language: closeWinner, confidence: whole.confidence, category: "latin" } : whole;
}

function detectLanguage(text: string, options: DetectionOptions): DetectionResult {
  const raw = stripNonSpeech(text);
  const normalized = spokenText(raw).trim();
  // Japanese combines Kanji with Kana. It is intentionally unsupported in v1,
  // so Kana prevents a Kanji-only Chinese classification.
  if (KANA.test(normalized)) return { confidence: 0, category: "unsupported" };

  const hanCount = countMatches(normalized, HAN);
  const latinCount = countMatches(normalized, LATIN);
  // A short Han fragment is not evidence that a mostly Latin-script message
  // is Chinese, even when the Latin detector itself abstains.
  if (hanCount === 0 || hanCount / (hanCount + latinCount) <= 0.1) {
    return detectLatinMessage(raw, hanCount > 0);
  }

  if (hanCount < (options.minimumHanCharacters ?? 1)) return { confidence: 0, category: "ambiguous" };
  return detectHan(normalized) ?? { confidence: 0, category: "ambiguous" };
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
  // The host's leading audio marker is metadata, not transcript evidence.
  const transcript = text.replace(/^\s*\[Audio\][\t ]*\r?\n/u, "");
  return detectLanguage(transcript, { minimumHanCharacters: 2 });
}

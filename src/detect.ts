import type { RouteKey } from "./constants.js";

export type DetectionCategory = "han" | "latin" | "ambiguous" | "empty" | "mixed";

export interface DetectionResult {
  language?: RouteKey;
  confidence: number;
  category: DetectionCategory;
}

const WORDS: Readonly<Record<"de" | "en" | "es", ReadonlySet<string>>> = {
  de: new Set(["der", "die", "das", "und", "ist", "ein", "eine", "mit", "nicht", "für", "auf", "wir", "ich", "sie", "dies", "diese", "diesen", "antwort", "danke", "bitte", "heute", "wird", "zum", "von", "im"]),
  en: new Set(["the", "and", "is", "are", "this", "that", "with", "for", "you", "your", "we", "our", "a", "an", "to", "of", "in", "on", "it", "will", "can", "please", "thank", "response", "today"]),
  es: new Set(["el", "la", "los", "las", "y", "es", "una", "un", "con", "para", "que", "por", "en", "de", "esta", "este", "respuesta", "gracias", "por", "favor", "hoy", "como", "también", "más"])
};

const TRADITIONAL_ONLY = /[體臺灣萬與為國學語龍門風雲聽說讀寫樂還這個們裡後]/u;
const SIMPLIFIED_ONLY = /[体台湾万与为国学语龙门风云听说读写乐还这个们里后]/u;
const HAN = /\p{Script=Han}/gu;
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

function detectHan(text: string): DetectionResult | undefined {
  const hanCount = [...text.matchAll(HAN)].length;
  if (hanCount === 0) return undefined;

  if (TRADITIONAL_ONLY.test(text)) return { language: "zh-TW", confidence: 0.99, category: "han" };
  if (SIMPLIFIED_ONLY.test(text)) return { language: "zh-CN", confidence: 0.99, category: "han" };
  return { language: "zh", confidence: Math.min(0.98, 0.8 + hanCount / 100), category: "han" };
}

/**
 * A deliberately bounded local detector. It refuses one- and two-token Latin
 * snippets and near-ties, instead allowing the configured fallback to speak.
 */
export function detectReplyLanguage(text: string): DetectionResult {
  const normalized = spokenText(text).trim();
  const han = detectHan(normalized);
  if (han) return han;

  const tokens = normalized.toLocaleLowerCase("und").match(/\p{L}+/gu) ?? [];
  if (tokens.length < 3) return { confidence: 0, category: tokens.length === 0 ? "empty" : "ambiguous" };

  const scores = (Object.keys(WORDS) as Array<keyof typeof WORDS>).map((language) => ({
    language,
    score: tokens.reduce((total, token) => total + (WORDS[language].has(token) ? 1 : 0), 0)
  })).sort((left, right) => right.score - left.score);
  const best = scores[0];
  const second = scores[1];
  if (!best || !second || best.score < 3) return { confidence: 0, category: "ambiguous" };

  const confidence = best.score / Math.max(tokens.length, 1);
  if (second.score > 0 && second.score / best.score >= 0.7) {
    return { confidence, category: "mixed" };
  }

  return { language: best.language, confidence, category: "latin" };
}

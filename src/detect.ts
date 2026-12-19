import { eld } from "eld/extrasmall";
import { SUPPORTED_ROUTE_KEYS, type RouteKey } from "./constants.js";

export type DetectionCategory = "eld" | "lid-lite" | "ambiguous" | "empty" | "mixed" | "unsupported";

export interface DetectionResult {
  language?: RouteKey;
  confidence: number;
  category: DetectionCategory;
}

export interface LanguageDetector {
  detect(text: string, context: "reply" | "inbound"): DetectionResult | Promise<DetectionResult>;
}

export const localLanguageDetector: LanguageDetector = {
  detect: (text, context) => context === "inbound" ? detectInboundLanguage(text) : detectReplyLanguage(text)
};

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

function detectWithEld(text: string, minimumMargin = 0.10): DetectionResult {
  if (!text) return { confidence: 0, category: "empty" };
  const result = eld.detect(text);
  const language = SUPPORTED_ROUTE_KEYS.find((key) => key === result.language);
  if (!language) return { confidence: 0, category: result.language && result.isReliable() ? "unsupported" : "ambiguous" };
  // Word-count safeguards apply to spaced languages, not Chinese.
  if (language !== "zh" && ((text.match(/\p{L}/gu)?.length ?? 0) < 8 || text.split(/\s+/u).length < 3)) {
    return { confidence: 0, category: "ambiguous" };
  }
  if (result.isReliable()) {
    const scores = result.getScores();
    const confidence = scores[language] ?? 0;
    // ELD can mark a winner reliable even when the runner-up is nearly tied.
    if (Object.entries(scores).some(([other, score]) => other !== language && confidence - score < minimumMargin)) {
      return { confidence, category: "mixed" };
    }
    return { language, confidence, category: "eld" };
  }
  return { confidence: 0, category: "ambiguous" };
}

function detectLanguage(raw: string): DetectionResult {
  const text = stripNonSpeech(raw);
  const clean = (part: string) => spokenText(part).trim();
  const normalized = clean(text);
  const whole = detectWithEld(normalized);
  // Do not count punctuation within names as word boundaries. Chinese
  // does not require whitespace-delimited words.
  const enoughWords = (text.match(/\p{L}[\p{L}\p{M}]*(?:[-'’\u2010\u2011]\p{L}[\p{L}\p{M}]*)*/gu)?.length ?? 0) >= 3;
  if (whole.language && whole.language !== "zh" && !enoughWords) {
    return { confidence: 0, category: "ambiguous" };
  }
  const sentences = text.split(/[.!?。！？\r\n]+/u).map(clean).filter(Boolean);
  // A short greeting cannot be classified on its own and shouldn't disable
  // corroboration of the only substantial passage.
  const passages = sentences.filter((sentence) => sentence.split(/\s+/u).length >= 3);
  const closeWinner = whole.category === "mixed" && passages.length === 1
    ? detectWithEld(normalized, 0).language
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
      const first = detectWithEld(firstText).language;
      const second = detectWithEld(secondText).language;
      if (first && second && first !== second) return { confidence: 0, category: "mixed" };
      // Agreement at zero margin isn't enough: one half must independently
      // clear the normal margin so two weak matches cannot force a route.
      if (closeWinner !== undefined && (first === closeWinner || second === closeWinner)) {
        corroborated = (first ?? detectWithEld(firstText, 0).language) === closeWinner
          && (second ?? detectWithEld(secondText, 0).language) === closeWinner;
      }
    }
    for (let offset = 0; offset < words.length; offset += 24) {
      const segment = detectWithEld(words.slice(offset, offset + 24).join(" "), 0.08);
      if (!segment.language) continue;
      if (segmentLanguage && segment.language !== segmentLanguage) {
        return { confidence: 0, category: "mixed" };
      }
      segmentLanguage = segment.language;
    }
  }
  return corroborated && closeWinner && (closeWinner === "zh" || enoughWords) ? { language: closeWinner, confidence: whole.confidence, category: "eld" } : whole;
}

function stripAudioFraming(text: string): string {
  const marker = /^\s*\[Audio\][\t ]*\r?\n/u.exec(text);
  if (!marker) return text;
  const body = text.slice(marker[0].length);
  // OpenClaw's single-audio format optionally puts a caption before the
  // transcript. Only transcript content is language evidence, not host labels
  // or the independently written caption. Older unlabelled prompts still work.
  const transcript = /^(?:User text:[\t ]*\r?\n[\s\S]*?\r?\n)?Transcript:[\t ]*\r?\n/u.exec(body);
  return transcript ? body.slice(transcript[0].length) : body;
}

export function prepareDetectionText(text: string, context: "reply" | "inbound"): string {
  return stripNonSpeech(context === "inbound" ? stripAudioFraming(text) : text)
    .trim().replace(/\s+/gu, " ");
}

/** Detects final assistant-reply text for output TTS routing. */
export function detectReplyLanguage(text: string): DetectionResult {
  return detectLanguage(text);
}

/** Detects the current inbound prompt for response-language guidance. */
export function detectInboundLanguage(text: string): DetectionResult {
  // Host audio framing is metadata, not transcript evidence.
  return detectLanguage(stripAudioFraming(text));
}

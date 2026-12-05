import type { RouteKey } from "./constants.js";
import { asRecord } from "./config.js";

export interface InboundLanguageConfig {
  enabled: boolean;
  agentIds: readonly string[];
}

const RESPONSE_LANGUAGE_NAMES: Readonly<Record<RouteKey, string>> = {
  de: "German",
  en: "English",
  es: "Spanish",
  fr: "French",
  it: "Italian",
  zh: "Chinese",
  "zh-CN": "Simplified Chinese",
  "zh-TW": "Traditional Chinese"
};

const RESPONSE_LANGUAGE_TEMPLATE = "Reply to the user's current message in {languageName} ({languageCode}).";

/**
 * Parses the opt-in inbound policy independently of speech-routing settings.
 * Missing configuration intentionally preserves speech-router-only behavior.
 */
export function parseInboundLanguageConfig(value: unknown): InboundLanguageConfig {
  const root = asRecord(value);
  const raw = root?.inboundLanguage;
  if (raw === undefined) return { enabled: false, agentIds: [] };

  const record = asRecord(raw);
  if (!record) throw new Error("inboundLanguage must be an object when provided.");
  if (record.enabled !== undefined && typeof record.enabled !== "boolean") {
    throw new Error("inboundLanguage.enabled must be a boolean when provided.");
  }

  const agentIds = record.agentIds;
  if (agentIds !== undefined && (!Array.isArray(agentIds) || agentIds.some((id) => typeof id !== "string" || id.trim() === ""))) {
    throw new Error("inboundLanguage.agentIds must be an array of non-empty strings when provided.");
  }

  const uniqueAgentIds = agentIds === undefined ? [] : [...new Set(agentIds.map((id) => id.trim()))];
  const enabled = record.enabled === true;
  if (enabled && uniqueAgentIds.length === 0) {
    throw new Error("inboundLanguage.agentIds must contain at least one agent id when inboundLanguage.enabled is true.");
  }

  return { enabled, agentIds: uniqueAgentIds };
}

/** A fixed system-context template; no user-controlled text is interpolated. */
export function responseLanguageInstruction(language: RouteKey): string {
  return RESPONSE_LANGUAGE_TEMPLATE
    .replace("{languageName}", RESPONSE_LANGUAGE_NAMES[language])
    .replace("{languageCode}", language);
}

export function inboundLanguageApplies(config: InboundLanguageConfig, agentId: string | undefined): boolean {
  return config.enabled && agentId !== undefined && config.agentIds.includes(agentId);
}

import { PLUGIN_ID } from "./constants.js";
import type { RouteKey } from "./constants.js";

export type UnknownRecord = Record<string, unknown>;

export interface RouteConfig {
  profile: string;
  model?: string;
  voice?: string;
  overrides?: UnknownRecord;
}

export type SpeechFormat = "mp3" | "opus" | "wav" | "aac" | "flac" | "pcm" | "ulaw";

export interface BackendProfile {
  kind: "openai-compatible";
  endpoint: string;
  apiKey?: string;
  headers?: Record<string, string>;
  model: string;
  voice: string;
  responseFormat?: SpeechFormat;
  voiceNoteResponseFormat?: SpeechFormat;
  /** Opt-in buffered opusenc conversion of the declared WAV source to Ogg/Opus. */
  voiceNoteTranscode?: {
    outputFormat: "opus";
    opusencPath: string;
    bitrateKbps: number;
  };
  streaming: boolean;
  telephony?: {
    responseFormat: "pcm" | "ulaw";
    sampleRate: number;
  };
  overrides?: UnknownRecord;
}

export interface RouterConfig extends UnknownRecord {
  profiles: Record<string, BackendProfile>;
  routes: Record<RouteKey, RouteConfig | undefined>;
  fallback: RouteConfig;
  debug: boolean;
}

export function asRecord(value: unknown): UnknownRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;
}

const SECRET_REF_SOURCES = new Set(["env", "file", "exec", "store"]);

function isPlausibleSecretRef(value: unknown): boolean {
  const record = asRecord(value);
  if (!record) return false;
  return (
    typeof record.source === "string" &&
    SECRET_REF_SOURCES.has(record.source) &&
    typeof record.provider === "string" &&
    record.provider.trim() !== "" &&
    typeof record.id === "string" &&
    record.id.trim() !== ""
  );
}

/**
 * Reads one credential value after OpenClaw SecretRef materialization.
 * Accepts only plaintext strings and non-empty resolved strings; an
 * unresolved or malformed object fails closed. Diagnostics never include the
 * credential value or object content. In production only the host resolves
 * SecretRefs; an export never sees a post-materialization ref object.
 */
function resolvedCredentialString(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string" && value.trim() !== "") return value;
  const detail = isPlausibleSecretRef(value)
    ? "unresolved or non-string SecretRef"
    : "unsupported credential value";
  throw new Error(`${path}: ${detail}.`);
}

function optionalNonEmptyString(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${path} must be a non-empty string when provided.`);
  }
  return value;
}

function parseRoute(value: unknown, path: string): RouteConfig {
  const record = asRecord(value);
  if (!record) throw new Error(`${path} must be an object.`);

  const profile = optionalNonEmptyString(record.profile, `${path}.profile`);
  if (!profile) throw new Error(`${path}.profile is required.`);

  const overrides = record.overrides === undefined ? undefined : asRecord(record.overrides);
  if (record.overrides !== undefined && !overrides) {
    throw new Error(`${path}.overrides must be an object when provided.`);
  }

  const model = optionalNonEmptyString(record.model, `${path}.model`);
  const voice = optionalNonEmptyString(record.voice, `${path}.voice`);
  return {
    profile,
    ...(model ? { model } : {}),
    ...(voice ? { voice } : {}),
    ...(overrides ? { overrides: { ...overrides } } : {})
  };
}

const FORMAT_NAMES = new Set<SpeechFormat>(["mp3", "opus", "wav", "aac", "flac", "pcm", "ulaw"]);

function parseFormat(value: unknown, path: string): SpeechFormat | undefined {
  const format = optionalNonEmptyString(value, path);
  if (format && !FORMAT_NAMES.has(format as SpeechFormat)) {
    throw new Error(`${path} must be one of: ${[...FORMAT_NAMES].join(", ")}.`);
  }
  return format as SpeechFormat | undefined;
}

/**
 * Parses materialized header map values. Header entries are credential
 * fields: a configured header whose value is missing, empty, or not a
 * non-empty string fails closed — it is never silently dropped or accepted.
 * Diagnostics never echo the header value or SecretRef object content.
 */
function parseStringMap(value: unknown, path: string): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  const record = asRecord(value);
  if (!record) throw new Error(`${path} must be an object with non-empty string values.`);
  return Object.fromEntries(
    Object.entries(record).map(([key, item]) => {
      if (item === undefined) throw new Error(`${path}.${key}: missing credential value.`);
      const resolved = resolvedCredentialString(item, `${path}.${key}`);
      return [key, resolved as string];
    })
  );
}

function parseVoiceNoteTranscode(value: unknown, sourceFormat: SpeechFormat | undefined, path: string): BackendProfile["voiceNoteTranscode"] | undefined {
  if (value === undefined) return undefined;
  const record = asRecord(value);
  if (!record) throw new Error(`${path} must be an object when provided.`);
  if (Object.keys(record).some((key) => key !== "outputFormat" && key !== "opusencPath" && key !== "bitrateKbps")) {
    throw new Error(`${path} contains an unsupported property.`);
  }
  if (sourceFormat === undefined) {
    throw new Error(`${path} requires voiceNoteResponseFormat to declare the backend source format.`);
  }
  if (sourceFormat !== "wav") {
    throw new Error(`${path} requires voiceNoteResponseFormat "wav" for opusenc input.`);
  }
  if (record.outputFormat !== "opus") {
    throw new Error(`${path}.outputFormat must be "opus".`);
  }
  const opusencPath = optionalNonEmptyString(record.opusencPath, `${path}.opusencPath`) ?? "opusenc";
  const bitrateKbps = record.bitrateKbps ?? 32;
  if (typeof bitrateKbps !== "number" || !Number.isInteger(bitrateKbps) || bitrateKbps < 6 || bitrateKbps > 128) {
    throw new Error(`${path}.bitrateKbps must be an integer between 6 and 128.`);
  }
  return { outputFormat: "opus", opusencPath, bitrateKbps };
}

function parseProfile(value: unknown, path: string): BackendProfile {
  const record = asRecord(value);
  if (!record) throw new Error(`${path} must be an object.`);
  if (record.kind !== "openai-compatible") {
    throw new Error(`${path}.kind must be "openai-compatible".`);
  }
  const endpoint = optionalNonEmptyString(record.endpoint, `${path}.endpoint`);
  const model = optionalNonEmptyString(record.model, `${path}.model`);
  const voice = optionalNonEmptyString(record.voice, `${path}.voice`);
  if (!endpoint || !model || !voice) throw new Error(`${path} requires endpoint, model, and voice.`);
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("bad protocol");
  } catch {
    throw new Error(`${path}.endpoint must be an absolute http(s) URL.`);
  }
  const apiKey = resolvedCredentialString(record.apiKey, `${path}.apiKey`);
  const headers = parseStringMap(record.headers, `${path}.headers`);
  const profileOverrides = record.overrides === undefined ? undefined : asRecord(record.overrides);
  if (record.overrides !== undefined && !profileOverrides) throw new Error(`${path}.overrides must be an object when provided.`);

  const telephonyRecord = record.telephony === undefined ? undefined : asRecord(record.telephony);
  if (record.telephony !== undefined && !telephonyRecord) throw new Error(`${path}.telephony must be an object when provided.`);
  const telephonyFormat = telephonyRecord ? parseFormat(telephonyRecord.responseFormat, `${path}.telephony.responseFormat`) : undefined;
  const sampleRate = telephonyRecord?.sampleRate;
  if (telephonyRecord && (telephonyFormat !== "pcm" && telephonyFormat !== "ulaw" || typeof sampleRate !== "number" || !Number.isInteger(sampleRate) || sampleRate <= 0)) {
    throw new Error(`${path}.telephony requires responseFormat "pcm" or "ulaw" and a positive integer sampleRate.`);
  }

  const responseFormat = parseFormat(record.responseFormat, `${path}.responseFormat`);
  const voiceNoteResponseFormat = parseFormat(record.voiceNoteResponseFormat, `${path}.voiceNoteResponseFormat`);
  const voiceNoteTranscode = parseVoiceNoteTranscode(record.voiceNoteTranscode, voiceNoteResponseFormat, `${path}.voiceNoteTranscode`);
  return {
    kind: "openai-compatible",
    endpoint,
    ...(apiKey ? { apiKey } : {}),
    ...(headers ? { headers } : {}),
    model,
    voice,
    ...(responseFormat ? { responseFormat } : {}),
    ...(voiceNoteResponseFormat ? { voiceNoteResponseFormat } : {}),
    ...(voiceNoteTranscode ? { voiceNoteTranscode } : {}),
    streaming: record.streaming === true,
    ...(telephonyRecord && telephonyFormat && typeof sampleRate === "number" ? { telephony: { responseFormat: telephonyFormat as "pcm" | "ulaw", sampleRate } } : {}),
    ...(profileOverrides ? { overrides: { ...profileOverrides } } : {})
  };
}

/** Validates the small runtime representation after OpenClaw schema validation. */
export function parseRouterConfig(value: unknown): RouterConfig {
  const record = asRecord(value);
  if (!record) throw new Error("Language router configuration must be an object.");

  const routeRecord = asRecord(record.routes);
  if (!routeRecord) throw new Error("routes must be an object.");
  const profileRecord = asRecord(record.profiles);
  if (!profileRecord || Object.keys(profileRecord).length === 0) throw new Error("profiles must be a non-empty object.");
  const profiles = Object.fromEntries(Object.entries(profileRecord).map(([id, profile]) => [id, parseProfile(profile, `profiles.${id}`)]));

  const routes: RouterConfig["routes"] = {
    de: parseRoute(routeRecord.de, "routes.de"),
    en: parseRoute(routeRecord.en, "routes.en"),
    es: parseRoute(routeRecord.es, "routes.es"),
    zh: parseRoute(routeRecord.zh, "routes.zh"),
    "zh-CN": routeRecord["zh-CN"] === undefined ? undefined : parseRoute(routeRecord["zh-CN"], "routes.zh-CN"),
    "zh-TW": routeRecord["zh-TW"] === undefined ? undefined : parseRoute(routeRecord["zh-TW"], "routes.zh-TW")
  };

  if (record.debug !== undefined && typeof record.debug !== "boolean") {
    throw new Error("debug must be a boolean when provided.");
  }

  return {
    profiles,
    routes,
    fallback: parseRoute(record.fallback, "fallback"),
    debug: record.debug === true
  };
}

/**
 * Plugin configuration lives at plugins.entries.<plugin id>.config. The raw
 * TTS provider block is accepted as a compatibility-free local test surface,
 * but normal configurations need only define the plugin config once.
 */
export function resolveRouterConfig(cfg: unknown, rawProviderConfig: unknown): RouterConfig {
  const config = asRecord(cfg);
  const pluginConfig = asRecord(asRecord(asRecord(config?.plugins)?.entries)?.[PLUGIN_ID])?.config;
  return parseRouterConfig(pluginConfig ?? rawProviderConfig);
}

export function routeOverrides(profile: BackendProfile, route: RouteConfig, requestOverrides: UnknownRecord | undefined): UnknownRecord {
  return {
    ...(profile.overrides ?? {}),
    ...(requestOverrides ?? {}),
    ...(route.overrides ?? {}),
    ...(route.model ? { model: route.model } : {}),
    ...(route.voice ? { speakerVoice: route.voice } : {})
  };
}

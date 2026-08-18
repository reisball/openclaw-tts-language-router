import { PLUGIN_ID } from "./constants.js";
import type { RouteKey } from "./constants.js";

export type UnknownRecord = Record<string, unknown>;

export interface RouteConfig {
  provider: string;
  model?: string;
  voice?: string;
  overrides?: UnknownRecord;
}

export interface RouterConfig extends UnknownRecord {
  routes: Record<RouteKey, RouteConfig | undefined>;
  fallback: RouteConfig;
  debug: boolean;
}

export function asRecord(value: unknown): UnknownRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;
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

  const provider = optionalNonEmptyString(record.provider, `${path}.provider`);
  if (!provider) throw new Error(`${path}.provider is required.`);

  const overrides = record.overrides === undefined ? undefined : asRecord(record.overrides);
  if (record.overrides !== undefined && !overrides) {
    throw new Error(`${path}.overrides must be an object when provided.`);
  }

  const model = optionalNonEmptyString(record.model, `${path}.model`);
  const voice = optionalNonEmptyString(record.voice, `${path}.voice`);
  return {
    provider,
    ...(model ? { model } : {}),
    ...(voice ? { voice } : {}),
    ...(overrides ? { overrides: { ...overrides } } : {})
  };
}

/** Validates the small runtime representation after OpenClaw schema validation. */
export function parseRouterConfig(value: unknown): RouterConfig {
  const record = asRecord(value);
  if (!record) throw new Error("Language router configuration must be an object.");

  const routeRecord = asRecord(record.routes);
  if (!routeRecord) throw new Error("routes must be an object.");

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

export function routeOverrides(route: RouteConfig, requestOverrides: UnknownRecord | undefined): UnknownRecord {
  return {
    ...(requestOverrides ?? {}),
    ...(route.overrides ?? {}),
    ...(route.model ? { model: route.model } : {}),
    ...(route.voice ? { speakerVoice: route.voice } : {})
  };
}

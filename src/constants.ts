export const PLUGIN_ID = "openclaw-tts-language-router";
export const ROUTER_PROVIDER_ID = "tts-language-router";

export const SUPPORTED_ROUTE_KEYS = ["de", "en", "es", "fr", "it", "zh", "zh-CN", "zh-TW"] as const;

export type RouteKey = (typeof SUPPORTED_ROUTE_KEYS)[number];

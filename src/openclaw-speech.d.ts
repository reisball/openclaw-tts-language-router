/**
 * The 2026.8.1-beta.2 package publicly exports this SDK subpath but omits its
 * declaration redirect. Keep this narrow declaration adjacent to the one beta
 * version this package supports.
 */
declare module "openclaw/plugin-sdk/speech" {
  import type { OpenClawConfig, SpeechProviderPlugin } from "openclaw/plugin-sdk/core";

  export function getSpeechProvider(providerId: string | undefined, cfg?: OpenClawConfig): SpeechProviderPlugin | undefined;
  export function canonicalizeSpeechProviderId(providerId: string | undefined, cfg?: OpenClawConfig): string | undefined;
}

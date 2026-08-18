import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { canonicalizeSpeechProviderId, getSpeechProvider } from "openclaw/plugin-sdk/speech";

import { PLUGIN_ID } from "./constants.js";
import { createLanguageRouterProvider } from "./router.js";

export { detectReplyLanguage } from "./detect.js";
export { createLanguageRouterProvider } from "./router.js";
export { PLUGIN_ID, ROUTER_PROVIDER_ID } from "./constants.js";

export default definePluginEntry({
  id: PLUGIN_ID,
  name: "OpenClaw TTS Language Router",
  description: "Routes final assistant-reply speech by locally detected language.",
  register(api) {
    const dependencies = {
      getProvider: (providerId: string, cfg: Parameters<typeof getSpeechProvider>[1]) => getSpeechProvider(providerId, cfg),
      canonicalizeProviderId: (providerId: string, cfg: Parameters<typeof canonicalizeSpeechProviderId>[1]) => canonicalizeSpeechProviderId(providerId, cfg)
    };
    api.registerSpeechProvider(createLanguageRouterProvider({
      ...dependencies,
      ...(api.logger.debug ? { debug: api.logger.debug } : {})
    }));
  }
});

import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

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
    api.registerSpeechProvider(createLanguageRouterProvider({
      fetch: (input, init) => fetch(input, init),
      ...(api.logger.debug ? { debug: api.logger.debug } : {})
    }));
  }
});

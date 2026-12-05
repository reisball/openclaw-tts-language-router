import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

import { PLUGIN_ID } from "./constants.js";
import { localLanguageDetector } from "./detect.js";
import { inboundLanguageApplies, parseInboundLanguageConfig, responseLanguageInstruction } from "./inbound.js";
import { createLanguageRouterProvider } from "./router.js";

export { detectInboundLanguage, detectReplyLanguage } from "./detect.js";
export { inboundLanguageApplies, parseInboundLanguageConfig, responseLanguageInstruction } from "./inbound.js";
export { createLanguageRouterProvider } from "./router.js";
export { PLUGIN_ID, ROUTER_PROVIDER_ID } from "./constants.js";

export default definePluginEntry({
  id: PLUGIN_ID,
  name: "OpenClaw TTS Language Router",
  description: "Optionally guides selected agent turns by inbound language and routes final reply speech locally.",
  register(api) {
    api.registerSpeechProvider(createLanguageRouterProvider({
      // redirect: "error" is applied by the router; this binding only ties the
      // request to the host's native fetch implementation.
      fetch: (input, init) => fetch(input, init),
      ...(api.logger.debug ? { debug: api.logger.debug } : {})
    }));

    const inboundLanguage = parseInboundLanguageConfig(api.pluginConfig);
    if (!inboundLanguage.enabled) return;

    api.on("before_prompt_build", (event, ctx) => {
      // agentId comes from OpenClaw's typed agent-hook context. Missing identity
      // fails closed instead of widening an explicitly selected-agent policy.
      if (!inboundLanguageApplies(inboundLanguage, ctx.agentId)) return;

      const detected = localLanguageDetector.detect(event.prompt, "inbound");
      if (!detected.language) return;

      return { appendSystemContext: responseLanguageInstruction(detected.language) };
    });
  }
});

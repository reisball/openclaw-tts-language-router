import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

import { PLUGIN_ID } from "./constants.js";
import { localLanguageDetector } from "./detect.js";
import { inboundLanguageApplies, parseInboundLanguageConfig, responseLanguageInstruction } from "./inbound.js";
import { createLidLiteDetector, downloadLidLite } from "./lid-lite.js";
import { createLanguageRouterProvider } from "./router.js";

export { detectInboundLanguage, detectReplyLanguage } from "./detect.js";
export { inboundLanguageApplies, parseInboundLanguageConfig, responseLanguageInstruction } from "./inbound.js";
export { createLanguageRouterProvider } from "./router.js";
export { PLUGIN_ID, ROUTER_PROVIDER_ID } from "./constants.js";

const command = {
  name: "tts-language-router",
  description: "Manage the TTS Language Router",
  hasSubcommands: true
};

export default definePluginEntry({
  id: PLUGIN_ID,
  name: "OpenClaw TTS Language Router",
  description: "Optionally guides selected agent turns by inbound language and routes final reply speech locally.",
  register(api) {
    const stateDir = () => api.runtime.state.resolveStateDir();
    const detector = api.pluginConfig?.languageDetector === "lid-lite-608"
      ? createLidLiteDetector(stateDir, (message) => api.logger.warn(message))
      : localLanguageDetector;

    api.registerCli(({ program }) => {
      program.command(command.name)
        .description(command.description)
        .command("download-model")
        .description("Download and verify the optional lid-lite-608 model")
        .action(async () => {
          await downloadLidLite(stateDir());
          api.logger.info("lid-lite-608 model is ready.");
        });
    }, { descriptors: [command] });

    api.registerSpeechProvider(createLanguageRouterProvider({
      // redirect: "error" is applied by the router; this binding only ties the
      // request to the host's native fetch implementation.
      detector,
      fetch: (input, init) => fetch(input, init),
      ...(api.logger.debug ? { debug: api.logger.debug } : {})
    }));

    const inboundLanguage = parseInboundLanguageConfig(api.pluginConfig);
    if (!inboundLanguage.enabled) return;

    api.on("before_prompt_build", (event, ctx) => {
      // agentId comes from OpenClaw's typed agent-hook context. Missing identity
      // fails closed instead of widening an explicitly selected-agent policy.
      if (!inboundLanguageApplies(inboundLanguage, ctx.agentId)) return;

      const detected = detector.detect(event.prompt, "inbound");
      const instruction = ({ language }: Awaited<typeof detected>) => language
        ? { appendSystemContext: responseLanguageInstruction(language) }
        : undefined;
      return detected instanceof Promise ? detected.then(instruction) : instruction(detected);
    });
  }
});

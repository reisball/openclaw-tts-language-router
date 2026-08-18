import type { SpeechProviderPlugin } from "openclaw/plugin-sdk/core";
import { describe, expect, it, vi } from "vitest";

import { ROUTER_PROVIDER_ID } from "../src/constants.js";
import { createLanguageRouterProvider } from "../src/router.js";

const routes = (provider = "target"): Record<string, unknown> => ({
  de: { provider },
  en: { provider },
  es: { provider },
  zh: { provider },
  "zh-CN": { provider: "china" },
  "zh-TW": { provider: "taiwan" }
});

function routerConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { routes: routes(), fallback: { provider: "fallback" }, ...overrides };
}

function request(text: string, config = routerConfig(), target: "audio-file" | "voice-note" = "audio-file") {
  return {
    text,
    cfg: { tts: { providers: { target: { apiKey: "existing-target-secret" } } } },
    providerConfig: config,
    target,
    timeoutMs: 1_000
  };
}

function targetProvider(overrides: Partial<SpeechProviderPlugin> = {}): SpeechProviderPlugin {
  return {
    id: "target",
    label: "Target",
    isConfigured: () => true,
    synthesize: async () => ({
      audioBuffer: Buffer.from("audio"),
      outputFormat: "ogg_opus",
      fileExtension: "ogg",
      voiceCompatible: true
    }),
    ...overrides
  };
}

function createTestRouter(providers: Record<string, SpeechProviderPlugin>, debug?: (message: string) => void) {
  return createLanguageRouterProvider({
    getProvider: (id) => providers[id],
    canonicalizeProviderId: (id) => id,
    ...(debug ? { debug } : {})
  });
}

describe("language router speech provider", () => {
  it("looks up the selected provider and delegates existing target settings", async () => {
    const synthesize = vi.fn(targetProvider().synthesize);
    const router = createTestRouter({ target: targetProvider({ synthesize }) });

    await router.synthesize(request("This is a clear English response and it will help you today."));

    expect(synthesize).toHaveBeenCalledWith(expect.objectContaining({
      target: "audio-file",
      providerConfig: { apiKey: "existing-target-secret" }
    }));
  });

  it("maps explicit traditional Chinese locale routes and emits only safe debug metadata", async () => {
    const debug = vi.fn();
    const taiwan = targetProvider({ id: "taiwan" });
    const router = createTestRouter({ taiwan, target: targetProvider(), fallback: targetProvider({ id: "fallback" }) }, debug);
    const config = routerConfig({ debug: true });

    await router.synthesize(request("這是一個清晰的中文回答，今天我們會繼續。", config));

    expect(debug).toHaveBeenCalledWith(expect.stringContaining("provider=taiwan"));
    expect(debug.mock.calls.join(" ")).not.toContain("這是一個");
    expect(debug.mock.calls.join(" ")).not.toContain("existing-target-secret");
  });

  it("uses the explicit fallback for short ambiguous replies", async () => {
    const fallbackSynthesize = vi.fn(targetProvider().synthesize);
    const router = createTestRouter({
      target: targetProvider(),
      fallback: targetProvider({ id: "fallback", synthesize: fallbackSynthesize })
    });

    await router.synthesize(request("OK"));

    expect(fallbackSynthesize).toHaveBeenCalledOnce();
  });

  it("rejects self-routing, unknown providers, and unconfigured selected providers", async () => {
    const selfRouter = createTestRouter({ [ROUTER_PROVIDER_ID]: targetProvider({ id: ROUTER_PROVIDER_ID }) });
    await expect(selfRouter.synthesize(request("This is a clear English response and it will help you today.", routerConfig({ routes: routes(ROUTER_PROVIDER_ID) })))).rejects.toThrow(/would recurse/);

    const unknownRouter = createTestRouter({});
    await expect(unknownRouter.synthesize(request("This is a clear English response and it will help you today."))).rejects.toThrow(/unknown speech provider/);

    const unconfiguredRouter = createTestRouter({ target: targetProvider({ isConfigured: () => false }) });
    await expect(unconfiguredRouter.synthesize(request("This is a clear English response and it will help you today."))).rejects.toThrow(/not configured/);
  });

  it("does not fail over when the selected provider fails and keeps the error safe", async () => {
    const fallback = vi.fn(targetProvider().synthesize);
    const router = createTestRouter({
      target: targetProvider({ synthesize: async () => { throw new Error("private endpoint https://secret.invalid"); } }),
      fallback: targetProvider({ id: "fallback", synthesize: fallback })
    });

    await expect(router.synthesize(request("This is a clear English response and it will help you today."))).rejects.toThrow('Synthesis delegated to speech provider "target" failed');
    expect(fallback).not.toHaveBeenCalled();
  });

  it("preserves voice-note metadata and target unchanged", async () => {
    const result = { audioBuffer: Buffer.from("opus"), outputFormat: "ogg_opus", fileExtension: "ogg", voiceCompatible: true };
    const synthesize = vi.fn(async () => result);
    const router = createTestRouter({ target: targetProvider({ synthesize }) });

    await expect(router.synthesize(request("This is a clear English response and it will help you today.", routerConfig(), "voice-note"))).resolves.toBe(result);
    expect(synthesize).toHaveBeenCalledWith(expect.objectContaining({ target: "voice-note" }));
  });

  it("delegates streaming when supported and clearly rejects it when unavailable", async () => {
    const streamResult = { audioStream: new ReadableStream<Uint8Array>(), outputFormat: "mp3", fileExtension: "mp3", voiceCompatible: false, release: async () => {} };
    const streamSynthesize = vi.fn(async () => streamResult);
    const supported = createTestRouter({ target: targetProvider({ streamSynthesize }) });
    await expect(supported.streamSynthesize!(request("This is a clear English response and it will help you today."))).resolves.toBe(streamResult);

    const unsupported = createTestRouter({ target: targetProvider() });
    await expect(unsupported.streamSynthesize!(request("This is a clear English response and it will help you today."))).rejects.toThrow(/does not support streaming/);
  });

  it("delegates telephony when supported and clearly rejects it when unavailable", async () => {
    const telephonyResult = { audioBuffer: Buffer.from("pcm"), outputFormat: "pcm", sampleRate: 8_000 };
    const synthesizeTelephony = vi.fn(async () => telephonyResult);
    const supported = createTestRouter({ target: targetProvider({ synthesizeTelephony }) });
    await expect(supported.synthesizeTelephony!(request("This is a clear English response and it will help you today."))).resolves.toBe(telephonyResult);

    const unsupported = createTestRouter({ target: targetProvider() });
    await expect(unsupported.synthesizeTelephony!(request("This is a clear English response and it will help you today."))).rejects.toThrow(/does not support telephony/);
  });
});

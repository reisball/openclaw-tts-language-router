import type { SpeechProviderPlugin } from "openclaw/plugin-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import entry from "../src/index.js";

afterEach(() => vi.unstubAllGlobals());

describe("plugin registration integration", () => {
  it("registers the real provider and routes a request through an in-process fetch transport", async () => {
    let provider: SpeechProviderPlugin | undefined;
    const registerSpeechProvider = vi.fn((candidate: SpeechProviderPlugin) => { provider = candidate; });
    entry.register({ registerSpeechProvider, logger: { info: () => {}, warn: () => {}, error: () => {} } } as never);
    const fetch = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "audio/opus" } }));
    vi.stubGlobal("fetch", fetch);

    const config = {
      profiles: {
        local: {
          kind: "openai-compatible",
          endpoint: "https://speech.example.test/v1/audio/speech",
          model: "integration-model",
          voice: "integration-voice",
          voiceNoteResponseFormat: "opus"
        }
      },
      routes: {
        de: { profile: "local" },
        en: { profile: "local" },
        es: { profile: "local" },
        zh: { profile: "local" }
      },
      fallback: { profile: "local" }
    };

    const result = await provider!.synthesize({ text: "This is a clear English response and it will help you today.", cfg: {}, providerConfig: config, target: "voice-note", timeoutMs: 1_000 });

    expect(registerSpeechProvider).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith("https://speech.example.test/v1/audio/speech", expect.objectContaining({ method: "POST" }));
    expect(result).toMatchObject({ outputFormat: "opus", fileExtension: ".opus", voiceCompatible: true, audioBuffer: Buffer.from([1, 2, 3]) });
    expect(`voice${result.fileExtension}`).toBe("voice.opus");
  });
});

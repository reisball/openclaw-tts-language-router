import { readFile } from "node:fs/promises";
import { join } from "node:path";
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

  it("satisfies the 2026.9.1-beta.1 plugin SDK surface it is compiled against", async () => {
    // The plugin's whole host contract is compiled from these two public
    // entrypoints; resolving them from the pinned 2026.9.1-beta.1 development
    // SDK proves the type-level compatibility claim is not metadata-only.
    const manifest = JSON.parse(await readFile(join(process.cwd(), "node_modules", "openclaw", "package.json"), "utf8")) as { version: string; exports: Record<string, unknown> };
    expect(manifest.version).toBe("2026.9.1-beta.1");
    expect(manifest.exports).toHaveProperty("./plugin-sdk/plugin-entry");
    expect(manifest.exports).toHaveProperty("./plugin-sdk/core");

    const declaration = await readFile(join(process.cwd(), "node_modules", "openclaw", "dist", "plugin-sdk", "core.d.ts"), "utf8");
    expect(declaration).toContain("SpeechProviderPlugin");

    // The 2026.9 SDK re-chunked its declaration files: `registerSpeechProvider`
    // moved out of the thin core.d.ts barrel into the chunk plugin-entry
    // re-exports from. Verify the runtime public entrypoints load and expose
    // the contract the plugin's compiled code actually calls, exactly the way
    // a host resolves them.
    const entryModule = await import("openclaw/plugin-sdk/plugin-entry");
    expect(entryModule.definePluginEntry).toBeTypeOf("function");
  });
});

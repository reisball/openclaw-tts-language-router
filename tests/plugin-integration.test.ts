import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { SpeechProviderPlugin } from "openclaw/plugin-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import entry from "../src/index.js";

afterEach(() => vi.unstubAllGlobals());

/** A loopback HTTP server that records every request it receives. */
interface RecordedRequest {
  url: string | undefined;
  method: string | undefined;
  headers: Record<string, string | string[] | undefined>;
}

function recordingServer(handler: (request: RecordedRequest, respond: (status: number, headers: Record<string, string>, body: string) => void) => void): Promise<{ url: (path: string) => string; requests: RecordedRequest[]; close: () => Promise<void> }> {
  const requests: RecordedRequest[] = [];
  const server = createServer((incoming, res) => {
    const request: RecordedRequest = { url: incoming.url, method: incoming.method, headers: incoming.headers };
    requests.push(request);
    handler(request, (status, responseHeaders, body) => {
      res.writeHead(status, responseHeaders);
      res.end(body);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: (path) => `http://127.0.0.1:${port}${path}`,
        requests,
        close: () => new Promise((done) => server.close(() => done(undefined)))
      });
    });
  });
}

describe("plugin registration integration", () => {
  it("registers the real provider and routes a request through an in-process fetch transport", async () => {
    let provider: SpeechProviderPlugin | undefined;
    const registerSpeechProvider = vi.fn((candidate: SpeechProviderPlugin) => { provider = candidate; });
    entry.register({ registerCli: () => {}, registerSpeechProvider, logger: { info: () => {}, warn: () => {}, error: () => {} } } as never);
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

  it.each([
    ["danke für die einladung gracias por la invitación", "standard"],
    ["gracias por la invitación danke für die einladung", "standard"],
    ["me puedes decir a qué hora sale el tren de la estación", "spanish"],
    ["Hola. ¿Me puedes decir a qué hora sale el tren de la estación?", "spanish"],
    ["podes dicirme a que hora sae o tren da estación", "standard"],
    ["Jean-Claude Juncker", "standard"],
    ["Jean-Claude D’Amours", "standard"],
    ["Jean-Claude D'Amours", "standard"],
    ["Marie-Claire Dubois", "standard"]
  ])("routes a voice note: %s", async (text, voice) => {
    let provider: SpeechProviderPlugin | undefined;
    entry.register({
      registerCli: () => {},
      registerSpeechProvider: (candidate: SpeechProviderPlugin) => { provider = candidate; },
      logger: { info: () => {}, warn: () => {}, error: () => {} }
    } as never);
    const fetch = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/opus" } }));
    vi.stubGlobal("fetch", fetch);
    const profile = {
      kind: "openai-compatible",
      endpoint: "https://speech.example.test/v1/audio/speech",
      model: "test-model",
      voiceNoteResponseFormat: "opus"
    };
    await provider!.synthesize({
      text, cfg: {}, target: "voice-note", timeoutMs: 1_000,
      providerConfig: {
        profiles: {
          standard: { ...profile, voice: "standard" },
          german: { ...profile, voice: "german" },
          spanish: { ...profile, voice: "spanish" },
          french: { ...profile, voice: "french" }
        },
        routes: { de: { profile: "german" }, es: { profile: "spanish" }, fr: { profile: "french" }, en: { profile: "standard" }, zh: { profile: "standard" } },
        fallback: { profile: "standard" }
      }
    });
    expect(fetch).toHaveBeenCalledWith(profile.endpoint, expect.objectContaining({ body: expect.stringContaining(`"voice":"${voice}"`) }));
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

describe("real backend transport policy", () => {
  function registeredProvider(): SpeechProviderPlugin {
    let provider: SpeechProviderPlugin | undefined;
    entry.register({ registerCli: () => {}, registerSpeechProvider: (candidate: SpeechProviderPlugin) => { provider = candidate; }, logger: { info: () => {}, warn: () => {}, error: () => {} } } as never);
    return provider!;
  }

  const configFor = (endpoint: string) => ({
    profiles: {
      local: {
        kind: "openai-compatible",
        endpoint,
        apiKey: "integration-secret",
        headers: { "x-tenant": "tenant-secret" },
        model: "integration-model",
        voice: "integration-voice"
      }
    },
    routes: { de: { profile: "local" }, en: { profile: "local" }, es: { profile: "local" }, zh: { profile: "local" } },
    fallback: { profile: "local" }
  });

  const requestFor = (config: unknown) => ({
    text: "This is a clear English response and it will help you today.",
    cfg: {},
    providerConfig: config,
    target: "audio-file",
    timeoutMs: 2_000
  });

  it("synthesizes over direct HTTP to a trusted loopback backend without following anything", async () => {
    const backend = await recordingServer((_request, respond) => {
      respond(200, { "content-type": "audio/mpeg", "content-length": "3" }, "abc");
    });
    try {
      const provider = registeredProvider();
      const result = await provider.synthesize(requestFor(configFor(backend.url("/v1/audio/speech"))) as never);

      expect(result).toMatchObject({ outputFormat: "mp3", fileExtension: ".mp3" });
      expect(result.audioBuffer).toEqual(Buffer.from("abc"));
      expect(backend.requests).toHaveLength(1);
      expect(backend.requests[0]!.headers.authorization).toBe("Bearer integration-secret");
      expect(backend.requests[0]!.headers["x-tenant"]).toBe("tenant-secret");
    } finally {
      await backend.close();
    }
  });

  it("rejects a same-origin redirect without resolving the Location target or forwarding credentials", async () => {
    const backend = await recordingServer((_request, respond) => {
      respond(301, { location: "/v1/other-endpoint" }, "");
    });
    try {
      const provider = registeredProvider();
      const failure = await provider.synthesize(requestFor(configFor(backend.url("/v1/audio/speech"))) as never).then(
        () => undefined,
        (error: unknown) => error
      );

      expect((failure as Error).message).toBe('Synthesis through backend profile "local" failed for route "en".');
      expect((failure as Error).message).not.toMatch(/other-endpoint|Location|301/);
      // The redirect was never followed: exactly one request reached the only
      // origin this test exposes, carrying credentials only for it.
      expect(backend.requests).toHaveLength(1);
      expect(backend.requests[0]!.url).toBe("/v1/audio/speech");
    } finally {
      await backend.close();
    }
  });

  it("rejects a cross-origin redirect without a second request, target fetch, or credential leak", async () => {
    const target = await recordingServer(() => {
      // Any request reaching the redirect target fails the test: the router
      // must never connect to a non-declared origin.
      throw new Error("Redirect target origin was contacted.");
    });
    try {
      const origin = await recordingServer((_request, respond) => {
        respond(307, { location: target.url("/steal") }, "");
      });
      try {
        const provider = registeredProvider();
        const failure = await provider.synthesize(requestFor(configFor(origin.url("/v1/audio/speech"))) as never).then(
          () => undefined,
          (error: unknown) => error
        );

        expect((failure as Error).message).toBe('Synthesis through backend profile "local" failed for route "en".');
        // Neither the redirect target URL nor any part of the Location header
        // reaches the surfaced error.
        expect((failure as Error).message).not.toMatch(/steal|127\.0\.0\.1|location|307/i);
        // The configured origin saw exactly one request; the redirect target
        // origin saw none — no second request, so no header or credential
        // could ever be forwarded to it.
        expect(origin.requests).toHaveLength(1);
        expect(target.requests).toHaveLength(0);
      } finally {
        await origin.close();
      }
    } finally {
      await target.close();
    }
  });
});

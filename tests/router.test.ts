import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { writeFile } from "node:fs/promises";
import { PassThrough } from "node:stream";

import type { FetchLike } from "../src/router.js";
import { createLanguageRouterProvider } from "../src/router.js";
import type { OpusencChild, SpawnOpusenc } from "../src/transcode.js";

const endpoint = "https://speech.example.test/v1/audio/speech";

function profiles(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    default: {
      kind: "openai-compatible",
      endpoint,
      apiKey: "test-profile-secret",
      model: "public-model",
      voice: "public-voice",
      ...overrides
    },
    china: { kind: "openai-compatible", endpoint, model: "cn-model", voice: "cn-voice" },
    taiwan: { kind: "openai-compatible", endpoint, model: "tw-model", voice: "tw-voice" },
    fallback: { kind: "openai-compatible", endpoint, model: "fallback-model", voice: "fallback-voice" }
  };
}

function routes(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    de: { profile: "default" },
    en: { profile: "default" },
    es: { profile: "default" },
    zh: { profile: "default" },
    "zh-CN": { profile: "china" },
    "zh-TW": { profile: "taiwan" },
    ...overrides
  };
}

function routerConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { profiles: profiles(), routes: routes(), fallback: { profile: "fallback" }, ...overrides };
}

function request(text: string, config = routerConfig(), target: "audio-file" | "voice-note" = "audio-file") {
  return { text, cfg: {}, providerConfig: config, target, timeoutMs: 1_000 };
}

function response(bytes = "audio", body: ReadableStream<Uint8Array> | null = new ReadableStream<Uint8Array>()): Awaited<ReturnType<FetchLike>> {
  return {
    ok: true,
    status: 200,
    body,
    arrayBuffer: async () => Buffer.from(bytes).buffer.slice(Buffer.from(bytes).byteOffset, Buffer.from(bytes).byteOffset + Buffer.from(bytes).byteLength)
  };
}

function createTestRouter(fetch: FetchLike, debug?: (message: string) => void) {
  return createLanguageRouterProvider({ fetch, ...(debug ? { debug } : {}) });
}

function bodyResponse(bytes: Buffer): Awaited<ReturnType<FetchLike>> {
  return response(bytes.toString("binary"), new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close(); } }));
}

function wav(): Buffer {
  const result = Buffer.alloc(44);
  result.write("RIFF", 0);
  result.writeUInt32LE(36, 4);
  result.write("WAVEfmt ", 8);
  result.writeUInt32LE(16, 16);
  result.writeUInt16LE(1, 20);
  result.writeUInt16LE(1, 22);
  result.writeUInt32LE(48_000, 24);
  result.writeUInt32LE(96_000, 28);
  result.writeUInt16LE(2, 32);
  result.writeUInt16LE(16, 34);
  result.write("data", 36);
  return result;
}

function successfulSpawn(): SpawnOpusenc {
  return vi.fn((_command: string, args: readonly string[]) => {
    const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), kill: vi.fn(() => true) });
    queueMicrotask(() => {
      void writeFile(args.at(-1)!, Buffer.concat([Buffer.from("OggS"), Buffer.alloc(24), Buffer.from("OpusHead")])).then(() => child.emit("close", 0));
    });
    return child as unknown as OpusencChild;
  }) as unknown as SpawnOpusenc;
}

describe("language router speech provider", () => {
  it("routes to a profile through an in-process OpenAI-compatible transport", async () => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response());
    const router = createTestRouter(fetch);

    await router.synthesize(request("This is a clear English response and it will help you today."));

    expect(fetch).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: "POST" }));
    const body = JSON.parse(fetch.mock.calls[0]![1].body as string) as Record<string, unknown>;
    expect(body).toMatchObject({ model: "public-model", voice: "public-voice", response_format: "mp3" });
    expect(fetch.mock.calls[0]![1].headers).toMatchObject({ authorization: "Bearer test-profile-secret" });
  });

  it("maps explicit traditional Chinese locale routes and emits only safe debug metadata", async () => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response());
    const debug = vi.fn();
    const router = createTestRouter(fetch, debug);
    const config = routerConfig({ debug: true });

    await router.synthesize(request("這是一個清晰的中文回答，今天我們會繼續。", config));

    const body = JSON.parse(fetch.mock.calls[0]![1].body as string) as Record<string, unknown>;
    expect(body.model).toBe("tw-model");
    expect(debug).toHaveBeenCalledWith(expect.stringContaining("profile=taiwan"));
    expect(debug.mock.calls.join(" ")).not.toContain("這是一個");
    expect(debug.mock.calls.join(" ")).not.toContain("test-profile-secret");
  });

  it("uses base zh instead of global fallback when locale-specific routes are absent", async () => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response());
    const router = createTestRouter(fetch);
    const config = routerConfig({ routes: routes({ "zh-CN": undefined, "zh-TW": undefined, zh: { profile: "default", model: "base-zh" } }) });

    await router.synthesize(request("这是一个清晰的中文回答，今天我们会继续。", config));
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string).model).toBe("base-zh");
    await router.synthesize(request("這是一個清晰的中文回答，今天我們會繼續。", config));
    expect(JSON.parse(fetch.mock.calls[1]![1].body as string).model).toBe("base-zh");
  });

  it("uses the explicit fallback for short ambiguous replies and unknown profiles fail clearly", async () => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response());
    const router = createTestRouter(fetch);

    await router.synthesize(request("OK"));
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string).model).toBe("fallback-model");
    await expect(router.synthesize(request("This is a clear English response and it will help you today.", routerConfig({ routes: routes({ en: { profile: "missing" } }) })))).rejects.toThrow(/unknown backend profile/);
  });

  it("does not retry another profile when the selected backend fails and keeps the error safe", async () => {
    const fetch = vi.fn<FetchLike>().mockRejectedValue(new Error("private endpoint https://secret.invalid"));
    const router = createTestRouter(fetch);

    await expect(router.synthesize(request("This is a clear English response and it will help you today."))).rejects.toThrow('Synthesis through backend profile "default" failed');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("preserves voice-note metadata and target semantics", async () => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response("opus"));
    const router = createTestRouter(fetch);
    const config = routerConfig({ profiles: profiles({ voiceNoteResponseFormat: "opus" }) });

    const result = await router.synthesize(request("This is a clear English response and it will help you today.", config, "voice-note"));
    expect(result).toMatchObject({ outputFormat: "opus", fileExtension: ".opus", voiceCompatible: true });
    expect(`voice${result.fileExtension}`).toBe("voice.opus");
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string).response_format).toBe("opus");
  });

  it("requests WAV then returns native Opus metadata when buffered transcoding is opted in", async () => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(bodyResponse(wav()));
    const spawnOpusenc = successfulSpawn();
    const router = createLanguageRouterProvider({ fetch, spawnOpusenc });
    const config = routerConfig({ profiles: profiles({ voiceNoteResponseFormat: "wav", voiceNoteTranscode: { outputFormat: "opus" } }) });

    const result = await router.synthesize(request("This is a clear English response and it will help you today.", config, "voice-note"));
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string).response_format).toBe("wav");
    expect(result).toMatchObject({ outputFormat: "opus", fileExtension: ".opus", voiceCompatible: true });
    expect(spawnOpusenc).toHaveBeenCalledOnce();
  });

  it("sanitizes buffered-transcode failures and rejects streaming voice-note transcodes", async () => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(bodyResponse(wav()));
    const spawnOpusenc = vi.fn(() => { throw new Error("/private/path https://secret.example test-key"); }) as unknown as SpawnOpusenc;
    const router = createLanguageRouterProvider({ fetch, spawnOpusenc });
    const config = routerConfig({ profiles: profiles({ voiceNoteResponseFormat: "wav", voiceNoteTranscode: { outputFormat: "opus" }, streaming: true }) });
    const input = request("This is a clear English response and it will help you today.", config, "voice-note");

    const failure = await router.synthesize(input).then(
      () => undefined,
      (error: unknown) => error
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('Synthesis through backend profile "default" failed');
    expect((failure as Error).message).not.toMatch(/private|secret|test-key/);
    await expect(router.streamSynthesize!(input)).rejects.toThrow(/buffered voice-note transcoding.*cannot stream/i);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    ["mp3", ".mp3"],
    ["opus", ".opus"],
    ["wav", ".wav"],
    ["aac", ".aac"],
    ["flac", ".flac"],
    ["pcm", ".pcm"],
    ["ulaw", ".ulaw"]
  ] as const)("uses a canonical dotted extension for %s output", async (responseFormat, extension) => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response());
    const router = createTestRouter(fetch);
    const config = routerConfig({ profiles: profiles({ responseFormat }) });

    const result = await router.synthesize(request("This is a clear English response and it will help you today.", config));
    expect(result).toMatchObject({ outputFormat: responseFormat, fileExtension: extension });
    expect(`speech${result.fileExtension}`).toBe(`speech${extension}`);
    expect(result.fileExtension.startsWith(".")).toBe(true);
  });

  it("streams only when the selected profile declares support", async () => {
    const stream = new ReadableStream<Uint8Array>();
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response("audio", stream));
    const router = createTestRouter(fetch);
    const supported = routerConfig({ profiles: profiles({ streaming: true }) });

    await expect(router.streamSynthesize!(request("This is a clear English response and it will help you today.", supported))).resolves.toMatchObject({ audioStream: stream, fileExtension: ".mp3" });
    await expect(router.streamSynthesize!(request("This is a clear English response and it will help you today."))).rejects.toThrow(/does not support streaming/);
  });

  it("delegates configured telephony and rejects it when absent", async () => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response("pcm"));
    const router = createTestRouter(fetch);
    const configured = routerConfig({ profiles: profiles({ telephony: { responseFormat: "pcm", sampleRate: 8000 } }) });

    await expect(router.synthesizeTelephony!(request("This is a clear English response and it will help you today.", configured))).resolves.toMatchObject({ outputFormat: "pcm", sampleRate: 8000 });
    await expect(router.synthesizeTelephony!(request("This is a clear English response and it will help you today."))).rejects.toThrow(/does not support telephony/);
  });
});

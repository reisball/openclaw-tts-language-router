import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { writeFile } from "node:fs/promises";
import { PassThrough } from "node:stream";

import { MAX_AUDIO_RESPONSE_BYTES } from "../src/audio.js";
import type { FetchLike, FetchResponse } from "../src/router.js";
import { createLanguageRouterProvider } from "../src/router.js";
import type { OpusencChild, SpawnOpusenc } from "../src/transcode.js";

const endpoint = "https://speech.example.test/v1/audio/speech";
const englishText = "This is a clear English response and it will help you today.";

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
    fallback: { kind: "openai-compatible", endpoint, model: "fallback-model", voice: "fallback-voice" }
  };
}

function routes(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    de: { profile: "default" },
    en: { profile: "default" },
    es: { profile: "default" },
    zh: { profile: "default" },
    ...overrides
  };
}

function routerConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { profiles: profiles(), routes: routes(), fallback: { profile: "fallback" }, ...overrides };
}

function request(text: string, config = routerConfig(), target: "audio-file" | "voice-note" | "telephony" = "audio-file", timeoutMs = 1_000) {
  return { text, cfg: {}, providerConfig: config, target, timeoutMs };
}

function fetchHeaders(record: Record<string, string> = { "content-type": "audio/mpeg" }): FetchResponse["headers"] {
  return { get: (name) => record[name.toLowerCase()] ?? null };
}

function streamBody(chunks: readonly Uint8Array[] = []): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({ start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); } });
}

/** A body that never enqueues or closes, so cancellation is observable and reads stall. */
function openBody(): { body: ReadableStream<Uint8Array>; cancelled: () => boolean } {
  return queuedOpenBody([]);
}

/** A body with queued chunks that never closes, so mid-stream failure cancellation is observable. */
function queuedOpenBody(chunks: readonly Uint8Array[]): { body: ReadableStream<Uint8Array>; cancelled: () => boolean } {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { for (const chunk of chunks) controller.enqueue(chunk); },
    cancel() { cancelled = true; }
  });
  return { body, cancelled: () => cancelled };
}

function response(bytes: Uint8Array | string = "audio", headers?: FetchResponse["headers"]): Awaited<ReturnType<FetchLike>> {
  return {
    ok: true,
    status: 200,
    headers: headers ?? fetchHeaders(),
    body: streamBody([Buffer.from(bytes)])
  };
}

function createTestRouter(fetch: FetchLike, debug?: (message: string) => void) {
  return createLanguageRouterProvider({ fetch, ...(debug ? { debug } : {}) });
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Buffer[] = [];
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    chunks.push(Buffer.from(next.value));
  }
  return Buffer.concat(chunks);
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

    const result = await router.synthesize(request(englishText));

    expect(fetch).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: "POST" }));
    const body = JSON.parse(fetch.mock.calls[0]![1].body as string) as Record<string, unknown>;
    expect(body).toMatchObject({ model: "public-model", voice: "public-voice", response_format: "mp3" });
    expect(fetch.mock.calls[0]![1].headers).toMatchObject({ authorization: "Bearer test-profile-secret" });
    expect(result.audioBuffer).toEqual(Buffer.from("audio"));
  });

  it("sends standard voice/model fields once and preserves explicit override precedence", async () => {
    const expected = { model: "route-model", voice: "route-voice", input: englishText, response_format: "mp3", speed: 1.2, instructions: "read calmly" };
    const fetch = vi.fn<FetchLike>(async (_url, init) => {
      expect(JSON.parse(init.body as string)).toEqual(expected);
      return response();
    });
    const router = createTestRouter(fetch);
    const config = routerConfig({
      profiles: profiles({ overrides: { speed: 0.8, model: "ignored-profile-model" } }),
      routes: routes({ en: { profile: "default", model: "route-model", voice: "route-voice", overrides: { speed: 1.2 } } })
    });
    await router.synthesize({ ...request(englishText, config), providerOverrides: { speed: 1, instructions: "read calmly", voice: "ignored-override-voice" } });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("uses the zh route for traditional Chinese and emits only safe debug metadata", async () => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response());
    const debug = vi.fn();
    const router = createTestRouter(fetch, debug);
    const config = routerConfig({ debug: true, routes: routes({ zh: { profile: "china" } }) });

    await router.synthesize(request("這是一個清晰的中文回答，今天我們會繼續。", config));

    const body = JSON.parse(fetch.mock.calls[0]![1].body as string) as Record<string, unknown>;
    expect(body.model).toBe("cn-model");
    expect(debug).toHaveBeenCalledWith(expect.stringContaining("profile=china"));
    expect(debug.mock.calls.join(" ")).not.toContain("這是一個");
    expect(debug.mock.calls.join(" ")).not.toContain("test-profile-secret");
  });

  it("uses the same zh route for both Chinese writing systems", async () => {
    const fetch = vi.fn<FetchLike>().mockImplementation(async () => response());
    const router = createTestRouter(fetch);
    const config = routerConfig({ routes: routes({ zh: { profile: "default", model: "base-zh" } }) });

    await router.synthesize(request("这是一个清晰的中文回答，今天我们会继续。", config));
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string).model).toBe("base-zh");
    await router.synthesize(request("這是一個清晰的中文回答，今天我們會繼續。", config));
    expect(JSON.parse(fetch.mock.calls[1]![1].body as string).model).toBe("base-zh");
  });

  it.each([
    ["the train will arrive at 北京 station in ten minutes", "public-model"],
    ["Danke für die Einladung. Gracias por la invitación.", "fallback-model"],
    ["max mustermann", "fallback-model"]
  ])("selects the voice-note backend for %s", async (text, expected) => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response("opus"));
    const router = createTestRouter(fetch);
    const config = routerConfig({
      profiles: profiles({ voiceNoteResponseFormat: "opus" }),
      routes: routes({ zh: { profile: "china" } })
    });

    await router.synthesize(request(text, config, "voice-note"));
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string)).toMatchObject({ model: expected, input: text });
  });

  it("uses the explicit fallback for short ambiguous replies and unknown profiles fail clearly", async () => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response());
    const router = createTestRouter(fetch);

    await router.synthesize(request("OK"));
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string).model).toBe("fallback-model");
    await expect(router.synthesize(request(englishText, routerConfig({ routes: routes({ en: { profile: "missing" } }) })))).rejects.toThrow(/unknown backend profile/);
  });

  it("does not retry another profile when the selected backend fails and keeps the error safe", async () => {
    const fetch = vi.fn<FetchLike>().mockRejectedValue(new Error("private endpoint https://secret.invalid"));
    const router = createTestRouter(fetch);

    await expect(router.synthesize(request(englishText))).rejects.toThrow('Synthesis through backend profile "default" failed');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("preserves voice-note metadata and target semantics", async () => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response("opus"));
    const router = createTestRouter(fetch);
    const config = routerConfig({ profiles: profiles({ voiceNoteResponseFormat: "opus" }) });

    const result = await router.synthesize(request(englishText, config, "voice-note"));
    expect(result).toMatchObject({ outputFormat: "opus", fileExtension: ".opus", voiceCompatible: true });
    expect(`voice${result.fileExtension}`).toBe("voice.opus");
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string).response_format).toBe("opus");
  });

  it("requests WAV then returns native Opus metadata when buffered transcoding is opted in", async () => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response(wav(), fetchHeaders({ "content-type": "audio/wav" })));
    const spawnOpusenc = successfulSpawn();
    const router = createLanguageRouterProvider({ fetch, spawnOpusenc });
    const config = routerConfig({ profiles: profiles({ voiceNoteResponseFormat: "wav", voiceNoteTranscode: { outputFormat: "opus" } }) });

    const result = await router.synthesize(request(englishText, config, "voice-note"));
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string).response_format).toBe("wav");
    expect(result).toMatchObject({ outputFormat: "opus", fileExtension: ".opus", voiceCompatible: true });
    expect(spawnOpusenc).toHaveBeenCalledOnce();
  });

  it("sanitizes buffered-transcode failures and rejects streaming voice-note transcodes", async () => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response(wav(), fetchHeaders({ "content-type": "audio/wav" })));
    const spawnOpusenc = vi.fn(() => { throw new Error("/private/path https://secret.example test-key"); }) as unknown as SpawnOpusenc;
    const router = createLanguageRouterProvider({ fetch, spawnOpusenc });
    const config = routerConfig({ profiles: profiles({ voiceNoteResponseFormat: "wav", voiceNoteTranscode: { outputFormat: "opus" }, streaming: true }) });
    const input = request(englishText, config, "voice-note");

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

    const result = await router.synthesize(request(englishText, config));
    expect(result).toMatchObject({ outputFormat: responseFormat, fileExtension: extension });
    expect(`speech${result.fileExtension}`).toBe(`speech${extension}`);
    expect(result.fileExtension.startsWith(".")).toBe(true);
  });

  it("streams only when the selected profile declares support", async () => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response("stream-audio"));
    const router = createTestRouter(fetch);
    const supported = routerConfig({ profiles: profiles({ streaming: true }) });

    const result = await router.streamSynthesize!(request(englishText, supported));
    expect(await readAll(result.audioStream)).toEqual(Buffer.from("stream-audio"));
    expect(result).toMatchObject({ fileExtension: ".mp3" });
    await expect(router.streamSynthesize!(request(englishText))).rejects.toThrow(/does not support streaming/);
  });

  it("delegates configured telephony and rejects it when absent", async () => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response("pcm"));
    const router = createTestRouter(fetch);
    const configured = routerConfig({ profiles: profiles({ telephony: { responseFormat: "pcm", sampleRate: 8000 } }) });

    await expect(router.synthesizeTelephony!(request(englishText, configured, "telephony"))).resolves.toMatchObject({ outputFormat: "pcm", sampleRate: 8000, audioBuffer: Buffer.from("pcm") });
    await expect(router.synthesizeTelephony!(request(englishText))).rejects.toThrow(/does not support telephony/);
  });

  it.each([
    "text/plain",
    "text/html; charset=utf-8",
    "application/json",
    "application/problem+json",
    "text/plain, audio/mpeg",
    "audio/mpeg, application/json"
  ])("rejects a %s response behind an ok status, cancels its body, and never echoes it", async (contentType) => {
    const tracked = openBody();
    const fetch = vi.fn<FetchLike>().mockResolvedValue({
      ok: true,
      status: 200,
      headers: fetchHeaders({ "content-type": contentType }),
      body: tracked.body
    });
    const router = createTestRouter(fetch);

    const failure = await router.synthesize(request(englishText)).then(
      () => undefined,
      (error: unknown) => error
    );
    expect((failure as Error).message).toBe('Synthesis through backend profile "default" failed for route "en".');
    expect((failure as Error).message).not.toContain(contentType);
    expect(fetch).toHaveBeenCalledOnce();
    expect(tracked.cancelled()).toBe(true);
  });

  it("rejects empty audio bodies, actually empty or declared empty, without retrying", async () => {
    const empty = vi.fn<FetchLike>().mockResolvedValue(response(Buffer.alloc(0)));
    const emptyRouter = createTestRouter(empty);
    await expect(emptyRouter.synthesize(request(englishText))).rejects.toThrow('Synthesis through backend profile "default" failed for route "en".');
    expect(empty).toHaveBeenCalledOnce();

    const tracked = openBody();
    const declared = vi.fn<FetchLike>().mockResolvedValue({
      ok: true,
      status: 200,
      headers: fetchHeaders({ "content-type": "audio/mpeg", "content-length": "0" }),
      body: tracked.body
    });
    const declaredRouter = createTestRouter(declared);
    await expect(declaredRouter.synthesize(request(englishText))).rejects.toThrow('Synthesis through backend profile "default" failed for route "en".');
    expect(declared).toHaveBeenCalledOnce();
    expect(tracked.cancelled()).toBe(true);
  });

  it("rejects a response that declares more than the maximum size before reading it", async () => {
    const tracked = openBody();
    const fetch = vi.fn<FetchLike>().mockResolvedValue({
      ok: true,
      status: 200,
      headers: fetchHeaders({ "content-type": "audio/mpeg", "content-length": String(MAX_AUDIO_RESPONSE_BYTES + 1) }),
      body: tracked.body
    });
    const router = createTestRouter(fetch);

    await expect(router.synthesize(request(englishText))).rejects.toThrow('Synthesis through backend profile "default" failed for route "en".');
    expect(fetch).toHaveBeenCalledOnce();
    expect(tracked.cancelled()).toBe(true);
  });

  it("keeps the request deadline while reading a stalled buffered body", async () => {
    const tracked = openBody();
    const fetch = vi.fn<FetchLike>().mockResolvedValue({
      ok: true,
      status: 200,
      headers: fetchHeaders(),
      body: tracked.body
    });
    const router = createTestRouter(fetch);

    await expect(router.synthesize(request(englishText, routerConfig(), "audio-file", 40))).rejects.toThrow('Synthesis through backend profile "default" failed for route "en".');
    expect(fetch).toHaveBeenCalledOnce();
    expect(tracked.cancelled()).toBe(true);
  });

  it("bounds streamed output: an oversize stream fails, cancels the backend body, and never retries", async () => {
    const tracked = queuedOpenBody([Buffer.alloc(1024), Buffer.alloc(MAX_AUDIO_RESPONSE_BYTES)]);
    const fetch = vi.fn<FetchLike>().mockResolvedValue({
      ok: true,
      status: 200,
      headers: fetchHeaders(),
      body: tracked.body
    });
    const router = createTestRouter(fetch);
    const config = routerConfig({ profiles: profiles({ streaming: true }) });

    const result = await router.streamSynthesize!(request(englishText, config));
    const reader = result.audioStream.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(first.value?.byteLength).toBe(1024);
    await expect(reader.read()).rejects.toThrow("Synthesized audio stream exceeded the maximum size.");
    expect(fetch).toHaveBeenCalledOnce();
    expect(tracked.cancelled()).toBe(true);
  });

  it("keeps the request deadline for streamed output and cancels the backend body", async () => {
    const tracked = openBody();
    const fetch = vi.fn<FetchLike>().mockResolvedValue({
      ok: true,
      status: 200,
      headers: fetchHeaders(),
      body: tracked.body
    });
    const router = createTestRouter(fetch);
    const config = routerConfig({ profiles: profiles({ streaming: true }) });

    const result = await router.streamSynthesize!(request(englishText, config, "audio-file", 40));
    await expect(result.audioStream.getReader().read()).rejects.toThrow("Synthesized audio stream exceeded the request deadline.");
    expect(tracked.cancelled()).toBe(true);
  });

  it("cancels the backend body when the host cancels or releases a stream", async () => {
    const config = routerConfig({ profiles: profiles({ streaming: true }) });

    const cancelTracked = openBody();
    const cancelRouter = createTestRouter(vi.fn<FetchLike>().mockResolvedValue({ ok: true, status: 200, headers: fetchHeaders(), body: cancelTracked.body }));
    const cancelled = await cancelRouter.streamSynthesize!(request(englishText, config));
    await cancelled.audioStream.cancel();
    expect(cancelTracked.cancelled()).toBe(true);

    const releaseTracked = openBody();
    const releaseRouter = createTestRouter(vi.fn<FetchLike>().mockResolvedValue({ ok: true, status: 200, headers: fetchHeaders(), body: releaseTracked.body }));
    const released = await releaseRouter.streamSynthesize!(request(englishText, config));
    await released.release!();
    expect(releaseTracked.cancelled()).toBe(true);
  });

  it("applies the same bounded validation to telephony output", async () => {
    const tracked = openBody();
    const fetch = vi.fn<FetchLike>().mockResolvedValue({
      ok: true,
      status: 200,
      headers: fetchHeaders({ "content-type": "application/json" }),
      body: tracked.body
    });
    const router = createTestRouter(fetch);
    const configured = routerConfig({ profiles: profiles({ telephony: { responseFormat: "pcm", sampleRate: 8000 } }) });

    await expect(router.synthesizeTelephony!(request(englishText, configured, "telephony"))).rejects.toThrow('Synthesis through backend profile "default" failed for route "en".');
    expect(fetch).toHaveBeenCalledOnce();
    expect(tracked.cancelled()).toBe(true);
  });

  it("initiates bounded body cancellation on a non-2xx response before the sanitized failure", async () => {
    const tracked = openBody();
    const fetch = vi.fn<FetchLike>().mockResolvedValue({
      ok: false,
      status: 500,
      headers: fetchHeaders(),
      body: tracked.body
    });
    const router = createTestRouter(fetch);

    await expect(router.synthesize(request(englishText))).rejects.toThrow('Synthesis through backend profile "default" failed for route "en".');
    expect(fetch).toHaveBeenCalledOnce();
    expect(tracked.cancelled()).toBe(true);
  });

  it("stays bounded when a non-2xx body never settles its cancellation", async () => {
    let cancelStarted = false;
    const fetch = vi.fn<FetchLike>().mockResolvedValue({
      ok: false,
      status: 503,
      headers: fetchHeaders(),
      body: new ReadableStream<Uint8Array>({ cancel() { cancelStarted = true; return new Promise<void>(() => {}); } })
    });
    const router = createTestRouter(fetch);

    const startedAt = Date.now();
    await expect(router.synthesize(request(englishText, routerConfig(), "audio-file", 60))).rejects.toThrow('Synthesis through backend profile "default" failed for route "en".');
    expect(cancelStarted).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("release during a pending locked stream read cancels the backend body through the internal reader", async () => {
    const tracked = openBody();
    const fetch = vi.fn<FetchLike>().mockResolvedValue({
      ok: true,
      status: 200,
      headers: fetchHeaders(),
      body: tracked.body
    });
    const router = createTestRouter(fetch);
    const config = routerConfig({ profiles: profiles({ streaming: true }) });

    const result = await router.streamSynthesize!(request(englishText, config));
    const reader = result.audioStream.getReader();
    const pending = reader.read();
    await result.release!();
    await result.release!();
    await expect(pending).rejects.toThrow("Synthesized audio stream failed.");
    expect(tracked.cancelled()).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("synthesizes through a configured direct HTTP loopback endpoint", async () => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response());
    const router = createTestRouter(fetch);
    const config = routerConfig({ profiles: profiles({ endpoint: "http://127.0.0.1:8000/v1/audio/speech" }) });

    const result = await router.synthesize(request(englishText, config));

    expect(fetch).toHaveBeenCalledWith("http://127.0.0.1:8000/v1/audio/speech", expect.objectContaining({ method: "POST" }));
    expect(result.audioBuffer).toEqual(Buffer.from("audio"));
  });

  it("synthesizes through a configured direct HTTPS endpoint", async () => {
    const fetch = vi.fn<FetchLike>().mockResolvedValue(response());
    const router = createTestRouter(fetch);
    const config = routerConfig({ profiles: profiles({ endpoint: "https://speech.example.test:8443/v1/audio/speech" }) });

    const result = await router.synthesize(request(englishText, config));

    expect(fetch).toHaveBeenCalledWith("https://speech.example.test:8443/v1/audio/speech", expect.objectContaining({ method: "POST" }));
    expect(result.audioBuffer).toEqual(Buffer.from("audio"));
  });

  it.each([301, 302, 303, 307, 308])("rejects an HTTP %d redirect response without following it or leaking the target", async (status) => {
    const tracked = openBody();
    const fetch = vi.fn<FetchLike>().mockResolvedValue({
      ok: false,
      status,
      headers: fetchHeaders(),
      body: tracked.body
    });
    const router = createTestRouter(fetch);

    const failure = await router.synthesize(request(englishText)).then(
      () => undefined,
      (error: unknown) => error
    );
    expect((failure as Error).message).toBe('Synthesis through backend profile "default" failed for route "en".');
    expect((failure as Error).message).not.toMatch(/http|secret|target|location/i);
    expect(fetch).toHaveBeenCalledOnce();
    expect(tracked.cancelled()).toBe(true);
  });

  it.each([300, 304, 305, 306, 310, 321, 350, 381, 399])("rejects the non-enumerated 3xx status %d even when the transport reports ok", async (status) => {
    // A contract-valid injected transport can surface a non-canonical 3xx
    // with ok: true; every 3xx must be rejected before the response is
    // consumed as audio, with body cancellation and a sanitized error.
    const tracked = openBody();
    const fetch = vi.fn<FetchLike>().mockResolvedValue({
      ok: true,
      status,
      headers: fetchHeaders({ "content-type": "audio/mpeg", "content-length": "3" }),
      body: tracked.body
    });
    const router = createTestRouter(fetch);

    const failure = await router.synthesize(request(englishText)).then(
      () => undefined,
      (error: unknown) => error
    );
    expect((failure as Error).message).toBe('Synthesis through backend profile "default" failed for route "en".');
    expect((failure as Error).message).not.toMatch(/redirect|location|target|3\d\d/i);
    expect(fetch).toHaveBeenCalledOnce();
    expect(tracked.cancelled()).toBe(true);
  });

  it("a non-enumerated 3xx with ok: true never yields audio bytes", async () => {
    const tracked = queuedOpenBody([Buffer.from("stolen-audio")]);
    const fetch = vi.fn<FetchLike>().mockResolvedValue({
      ok: true,
      status: 399,
      headers: fetchHeaders({ "content-type": "audio/mpeg" }),
      body: tracked.body
    });
    const router = createTestRouter(fetch);

    const failure = await router.synthesize(request(englishText)).then(
      () => undefined,
      (error: unknown) => error
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('Synthesis through backend profile "default" failed for route "en".');
    expect(tracked.cancelled()).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("rejects a redirect seen at the transport boundary without a second request", async () => {
    const fetch = vi.fn<FetchLike>().mockImplementation((input, init) => {
      expect(init.redirect).toBe("error");
      return Promise.reject(new Error(`Redirect target would be https://evil.example.test/steal?key=1 (from ${input})`));
    });
    const router = createTestRouter(fetch);

    const failure = await router.synthesize(request(englishText)).then(
      () => undefined,
      (error: unknown) => error
    );
    expect((failure as Error).message).toBe('Synthesis through backend profile "default" failed for route "en".');
    expect((failure as Error).message).not.toMatch(/evil\.example\.test|steal|key|Redirect/);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("never forwards credentials or custom headers to a redirected origin: only one request is ever attempted", async () => {
    const seen: Array<{ input: string; authorization?: unknown; "x-tenant"?: unknown }> = [];
    const fetch = vi.fn<FetchLike>().mockImplementation((input, init) => {
      seen.push({
        input,
        authorization: (init.headers as Record<string, unknown>)["authorization"],
        "x-tenant": (init.headers as Record<string, unknown>)["x-tenant"]
      });
      // Simulate a transport that resolved a redirect by re-invoking fetch
      // for the target: the router contract treats this as the same call.
      return Promise.resolve({
        ok: false,
        status: 302,
        headers: fetchHeaders(),
        body: streamBody([])
      });
    });
    const router = createTestRouter(fetch);
    const config = routerConfig({ profiles: profiles({ headers: { "x-tenant": "tenant-secret" } }) });

    const failure = await router.synthesize(request(englishText, config)).then(
      () => undefined,
      (error: unknown) => error
    );
    expect((failure as Error).message).toBe('Synthesis through backend profile "default" failed for route "en".');
    expect(fetch).toHaveBeenCalledOnce();
    expect(seen).toEqual([
      {
        input: endpoint,
        authorization: "Bearer test-profile-secret",
        "x-tenant": "tenant-secret"
      }
    ]);
  });

  it("applies runtime endpoint validation to every synthesis surface and fails before any request", async () => {
    for (const endpointValue of ["/v1/audio/speech", "ftp://speech.example.test/v1", "https://user:secret@speech.example.test/v1"]) {
      const fetch = vi.fn<FetchLike>().mockResolvedValue(response());
      const router = createTestRouter(fetch);

      await expect(router.synthesize(request(englishText, routerConfig({ profiles: profiles({ endpoint: endpointValue }) })))).rejects.toThrow(/must be an absolute http\(s\) URL\.|must not embed credentials/);
      await expect(router.synthesizeTelephony!(request(englishText, routerConfig({ profiles: profiles({ endpoint: endpointValue, telephony: { responseFormat: "pcm", sampleRate: 8000 } }) }), "telephony"))).rejects.toThrow(/must be an absolute http\(s\) URL\.|must not embed credentials/);
      await expect(router.streamSynthesize!(request(englishText, routerConfig({ profiles: profiles({ endpoint: endpointValue, streaming: true }) })))).rejects.toThrow(/must be an absolute http\(s\) URL\.|must not embed credentials/);
      expect(fetch).not.toHaveBeenCalled();
      expect(providerConfigured(router, endpointValue)).toBe(false);
    }

    const fetch = vi.fn<FetchLike>().mockResolvedValue(response());
    const router = createTestRouter(fetch);
    expect(providerConfigured(router, "http://127.0.0.1:8000/v1/audio/speech")).toBe(true);
    expect(providerConfigured(router, "https://speech.example.test/v1/audio/speech")).toBe(true);
  });
});

function providerConfigured(router: ReturnType<typeof createLanguageRouterProvider>, endpointValue: string): boolean {
  return router.isConfigured({
    cfg: {},
    providerConfig: routerConfig({ profiles: profiles({ endpoint: endpointValue }) })
  } as never);
}

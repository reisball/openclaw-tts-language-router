import { describe, expect, it, vi } from "vitest";

import { audioResponseStream, isNonAudioResponse, MAX_AUDIO_RESPONSE_BYTES, readAudioResponse, readBoundedAudio } from "../src/audio.js";
import type { FetchResponse } from "../src/audio.js";

function fetchResponse(options: { contentType?: string | null; contentLength?: string | null; body: ReadableStream<Uint8Array> | null }): FetchResponse {
  const headers: Record<string, string> = {};
  if (options.contentType) headers["content-type"] = options.contentType;
  if (options.contentLength) headers["content-length"] = options.contentLength;
  return {
    ok: true,
    status: 200,
    headers: { get: (name) => (name.toLowerCase() in headers ? headers[name.toLowerCase()]! : null) },
    body: options.body
  };
}

function trackedBody(chunks: readonly Uint8Array[], close: boolean): { body: ReadableStream<Uint8Array>; cancelled: () => boolean } {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      if (close) controller.close();
    },
    cancel() { cancelled = true; }
  });
  return { body, cancelled: () => cancelled };
}

describe("bounded backend audio responses", () => {
  it("reads a valid multi-chunk audio response in order within the cap", async () => {
    const response = fetchResponse({
      contentType: "audio/mpeg; charset=binary",
      body: trackedBody([Buffer.from("au"), Buffer.from("dio")], true).body
    });

    await expect(readAudioResponse(response, { maxBytes: 16, timeoutMs: 1_000 })).resolves.toEqual(Buffer.from("audio"));
  });

  it("accepts an undeclared content type because audio media types cannot be enumerated", async () => {
    const response = fetchResponse({ contentType: null, body: trackedBody([Buffer.from("audio")], true).body });

    await expect(readAudioResponse(response, { maxBytes: 16, timeoutMs: 1_000 })).resolves.toEqual(Buffer.from("audio"));
  });

  it("classifies only text and JSON media types as non-audio, including comma-combined values", () => {
    const nonAudio = [
      "text/plain",
      "text/html; charset=utf-8",
      "TEXT/HTML",
      "application/json",
      "application/problem+json",
      "application/vnd.api+json",
      "text/plain, audio/mpeg",
      "audio/mpeg, application/json",
      "audio/mpeg; charset=binary, application/problem+json",
      "audio/mpeg, text/html, audio/ogg"
    ];
    const audio = ["audio/mpeg", "audio/ogg", "application/octet-stream", "", null, "audio/mpeg, audio/wav", "audio/mpeg,audio/mpeg"];
    for (const contentType of nonAudio) {
      expect(isNonAudioResponse(fetchResponse({ contentType, body: null }))).toBe(true);
    }
    for (const contentType of audio) {
      expect(isNonAudioResponse(fetchResponse({ contentType, body: null }))).toBe(false);
    }
  });

  it("rejects and cancels a text or JSON response, single or comma-combined, before reading its payload", async () => {
    for (const contentType of ["text/plain", "application/json", "application/problem+json", "text/plain, audio/mpeg", "audio/mpeg, application/json"]) {
      const tracked = trackedBody([Buffer.from("private non-audio payload")], false);
      const response = fetchResponse({ contentType, body: tracked.body });

      await expect(readAudioResponse(response, { maxBytes: 64, timeoutMs: 1_000 })).rejects.toThrow("Backend response did not declare audio content.");
      expect(tracked.cancelled()).toBe(true);
    }
  });

  it("rejects an empty body, declared or actually streamed", async () => {
    const declared = trackedBody([Buffer.from("never read")], false);
    await expect(readAudioResponse(fetchResponse({ contentType: "audio/mpeg", contentLength: "0", body: declared.body }), { maxBytes: 64, timeoutMs: 1_000 })).rejects.toThrow("Backend audio response was empty.");
    expect(declared.cancelled()).toBe(true);

    const empty = trackedBody([], true);
    await expect(readAudioResponse(fetchResponse({ contentType: "audio/mpeg", body: empty.body }), { maxBytes: 64, timeoutMs: 1_000 })).rejects.toThrow("Backend audio response was empty.");

    await expect(readAudioResponse(fetchResponse({ contentType: "audio/mpeg", body: null }), { maxBytes: 64, timeoutMs: 1_000 })).rejects.toThrow("Backend audio response was empty.");
  });

  it("rejects a declared oversize response before reading it and ignores an unparseable length", async () => {
    const tracked = trackedBody([Buffer.from("never read")], false);
    await expect(readAudioResponse(fetchResponse({ contentType: "audio/mpeg", contentLength: String(MAX_AUDIO_RESPONSE_BYTES + 1), body: tracked.body }), { maxBytes: 16, timeoutMs: 1_000 })).rejects.toThrow("Backend audio response exceeded the maximum size.");
    expect(tracked.cancelled()).toBe(true);

    const unparseable = trackedBody([Buffer.from("audio")], true);
    await expect(readAudioResponse(fetchResponse({ contentType: "audio/mpeg", contentLength: "not-a-number", body: unparseable.body }), { maxBytes: 16, timeoutMs: 1_000 })).resolves.toEqual(Buffer.from("audio"));
  });

  it("rejects an oversize body while streaming it in and cancels the reader", async () => {
    const tracked = trackedBody([Buffer.from("four"), Buffer.from("bytes")], false);

    await expect(readBoundedAudio(tracked.body, 8, 1_000)).rejects.toThrow("Backend audio response could not be read.");
    expect(tracked.cancelled()).toBe(true);
  });

  it("rejects a stalled body at the deadline and an exhausted budget immediately", async () => {
    const stalled = trackedBody([], false);
    await expect(readBoundedAudio(stalled.body, 16, 40)).rejects.toThrow("Backend audio response could not be read.");
    expect(stalled.cancelled()).toBe(true);

    const exhausted = trackedBody([Buffer.from("audio")], false);
    await expect(readBoundedAudio(exhausted.body, 16, 0)).rejects.toThrow("Backend audio response could not be read.");
    expect(exhausted.cancelled()).toBe(true);
  });

  it("sanitizes a raw body failure into a content-free error", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.error(new Error("private transport failure detail")); }
    });

    await expect(readBoundedAudio(body, 16, 1_000)).rejects.toThrow("Backend audio response could not be read.");
  });

  it("streams a valid response through unchanged and closes it", async () => {
    const tracked = trackedBody([Buffer.from("au"), Buffer.from("dio")], true);
    const { stream } = await audioResponseStream(fetchResponse({ contentType: "audio/mpeg", body: tracked.body }), { maxBytes: 16, deadline: Date.now() + 1_000 });

    const reader = stream.getReader();
    const chunks: Buffer[] = [];
    for (let next = await reader.read(); !next.done; next = await reader.read()) chunks.push(Buffer.from(next.value));
    expect(Buffer.concat(chunks)).toEqual(Buffer.from("audio"));
  });

  it("rejects the stream promise for non-audio or declared oversize heads and cancels the body", async () => {
    const json = trackedBody([Buffer.from("private non-audio payload")], false);
    await expect(audioResponseStream(fetchResponse({ contentType: "application/json", body: json.body }), { maxBytes: 64, deadline: Date.now() + 1_000 })).rejects.toThrow("Backend response did not declare audio content.");
    expect(json.cancelled()).toBe(true);

    const oversize = trackedBody([Buffer.from("never read")], false);
    await expect(audioResponseStream(fetchResponse({ contentType: "audio/mpeg", contentLength: "65", body: oversize.body }), { maxBytes: 64, deadline: Date.now() + 1_000 })).rejects.toThrow("Backend audio response exceeded the maximum size.");
    expect(oversize.cancelled()).toBe(true);

    await expect(audioResponseStream(fetchResponse({ contentType: "audio/mpeg", body: null }), { maxBytes: 64, deadline: Date.now() + 1_000 })).rejects.toThrow("Backend audio response was empty.");
  });

  it("fails an oversize stream mid-flight with a sanitized error and cancels the source", async () => {
    const tracked = trackedBody([Buffer.alloc(4), Buffer.alloc(64)], false);
    const { stream } = await audioResponseStream(fetchResponse({ contentType: "audio/mpeg", body: tracked.body }), { maxBytes: 8, deadline: Date.now() + 1_000 });

    const reader = stream.getReader();
    expect((await reader.read()).value?.byteLength).toBe(4);
    await expect(reader.read()).rejects.toThrow("Synthesized audio stream exceeded the maximum size.");
    expect(tracked.cancelled()).toBe(true);
  });

  it("fails an empty stream at its end with a sanitized error", async () => {
    const tracked = trackedBody([], true);
    const { stream } = await audioResponseStream(fetchResponse({ contentType: "audio/mpeg", body: tracked.body }), { maxBytes: 8, deadline: Date.now() + 1_000 });

    await expect(stream.getReader().read()).rejects.toThrow("Synthesized audio stream ended without audio.");
  });

  it("fails a stalled stream at the deadline and cancels the source", async () => {
    const tracked = trackedBody([], false);
    const { stream } = await audioResponseStream(fetchResponse({ contentType: "audio/mpeg", body: tracked.body }), { maxBytes: 8, deadline: Date.now() + 40 });

    await expect(stream.getReader().read()).rejects.toThrow("Synthesized audio stream exceeded the request deadline.");
    expect(tracked.cancelled()).toBe(true);
  });

  it("sanitizes a raw source failure while streaming", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.error(new Error("private transport failure detail")); }
    });
    const { stream } = await audioResponseStream(fetchResponse({ contentType: "audio/mpeg", body }), { maxBytes: 8, deadline: Date.now() + 1_000 });

    await expect(stream.getReader().read()).rejects.toThrow("Synthesized audio stream failed.");
  });

  it("cancels the backend body when the host cancels the bounded stream", async () => {
    const tracked = trackedBody([Buffer.from("audio")], false);
    const { stream } = await audioResponseStream(fetchResponse({ contentType: "audio/mpeg", body: tracked.body }), { maxBytes: 8, deadline: Date.now() + 1_000 });

    await stream.cancel();
    expect(tracked.cancelled()).toBe(true);
  });

  it("rejects a buffered chunk that settles only after the deadline, even when it wins the read race", async () => {
    let mockedNow = 1_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => mockedNow);
    try {
      let cancelled = false;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Buffer.from("first"));
          setTimeout(() => controller.enqueue(Buffer.from("late")), 10);
        },
        cancel() { cancelled = true; }
      });

      const reading = readBoundedAudio(body, 64, 100);
      await new Promise((resolve) => setTimeout(resolve, 0));
      mockedNow = 1_200;
      await expect(reading).rejects.toThrow("Backend audio response could not be read.");
      expect(cancelled).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("rejects a buffered body that closes only after the deadline instead of accepting it", async () => {
    let mockedNow = 1_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => mockedNow);
    try {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Buffer.from("audio"));
          setTimeout(() => controller.close(), 10);
        }
      });

      const reading = readBoundedAudio(body, 64, 100);
      await new Promise((resolve) => setTimeout(resolve, 0));
      mockedNow = 1_200;
      await expect(reading).rejects.toThrow("Backend audio response could not be read.");
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("rejects a streamed chunk that settles only after the deadline, even when it wins the read race", async () => {
    let mockedNow = 1_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => mockedNow);
    try {
      let cancelled = false;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Buffer.from("first"));
          setTimeout(() => controller.enqueue(Buffer.from("late")), 10);
        },
        cancel() { cancelled = true; }
      });

      const { stream } = await audioResponseStream(fetchResponse({ contentType: "audio/mpeg", body }), { maxBytes: 64, deadline: 1_100 });
      const reader = stream.getReader();
      expect(Buffer.from((await reader.read()).value!).toString()).toBe("first");
      const second = reader.read();
      await new Promise((resolve) => setTimeout(resolve, 0));
      mockedNow = 1_200;
      await expect(second).rejects.toThrow("Synthesized audio stream exceeded the request deadline.");
      expect(cancelled).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("rejects a streamed body that closes only after the deadline instead of closing cleanly", async () => {
    let mockedNow = 1_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => mockedNow);
    try {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(Buffer.from("first"));
          setTimeout(() => controller.close(), 10);
        }
      });

      const { stream } = await audioResponseStream(fetchResponse({ contentType: "audio/mpeg", body }), { maxBytes: 64, deadline: 1_100 });
      const reader = stream.getReader();
      expect(Buffer.from((await reader.read()).value!).toString()).toBe("first");
      const second = reader.read();
      await new Promise((resolve) => setTimeout(resolve, 0));
      mockedNow = 1_200;
      await expect(second).rejects.toThrow("Synthesized audio stream exceeded the request deadline.");
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("stays bounded when a rejected content-type body never settles its cancellation", async () => {
    let cancelStarted = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() { cancelStarted = true; return new Promise<void>(() => {}); }
    });

    const startedAt = Date.now();
    await expect(readAudioResponse(fetchResponse({ contentType: "text/html", body }), { maxBytes: 64, timeoutMs: 60 })).rejects.toThrow("Backend response did not declare audio content.");
    expect(cancelStarted).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("stays bounded when a timed-out buffered body never settles its cancellation", async () => {
    let cancelStarted = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() { cancelStarted = true; return new Promise<void>(() => {}); }
    });

    await expect(readBoundedAudio(body, 64, 40)).rejects.toThrow("Backend audio response could not be read.");
    expect(cancelStarted).toBe(true);
  });

  it("stays bounded when a timed-out stream never settles its cancellation", async () => {
    let cancelStarted = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() { cancelStarted = true; return new Promise<void>(() => {}); }
    });

    const { stream } = await audioResponseStream(fetchResponse({ contentType: "audio/mpeg", body }), { maxBytes: 64, deadline: Date.now() + 40 });
    await expect(stream.getReader().read()).rejects.toThrow("Synthesized audio stream exceeded the request deadline.");
    expect(cancelStarted).toBe(true);
  });

  it("release stays bounded and idempotent when the source never settles its cancellation, and later reads fail", async () => {
    let cancelStarted = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() { cancelStarted = true; return new Promise<void>(() => {}); }
    });

    const { stream, release } = await audioResponseStream(fetchResponse({ contentType: "audio/mpeg", body }), { maxBytes: 64, deadline: Date.now() + 60 });
    const startedAt = Date.now();
    await release();
    await release();
    expect(cancelStarted).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    await expect(stream.getReader().read()).rejects.toThrow("Synthesized audio stream failed.");
  });

  it("release during a pending locked read cancels the source reader and fails the pending read", async () => {
    let cancelStarted = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() { cancelStarted = true; return Promise.resolve(); }
    });

    const { stream, release } = await audioResponseStream(fetchResponse({ contentType: "audio/mpeg", body }), { maxBytes: 64, deadline: Date.now() + 5_000 });
    const reader = stream.getReader();
    const pending = reader.read();
    await release();
    await release();
    await expect(pending).rejects.toThrow("Synthesized audio stream failed.");
    expect(cancelStarted).toBe(true);
  });

  it("fails a malformed streamed chunk with the fixed failure, cancels the source, and never echoes it", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue("private malformed chunk payload" as unknown as Uint8Array); },
      cancel() { cancelled = true; }
    });

    const { stream } = await audioResponseStream(fetchResponse({ contentType: "audio/mpeg", body }), { maxBytes: 256, deadline: Date.now() + 1_000 });
    const failure = await stream.getReader().read().then(
      () => undefined,
      (error: unknown) => error
    );
    expect((failure as Error).message).toBe("Synthesized audio stream failed.");
    expect((failure as Error).message).not.toContain("private malformed chunk payload");
    expect(cancelled).toBe(true);
  });

  it("fails a throwing streamed chunk with the fixed failure, cancels the source, and never echoes it", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(Object.create(Uint8Array.prototype) as unknown as Uint8Array); },
      cancel() { cancelled = true; }
    });

    const { stream } = await audioResponseStream(fetchResponse({ contentType: "audio/mpeg", body }), { maxBytes: 256, deadline: Date.now() + 1_000 });
    const failure = await stream.getReader().read().then(
      () => undefined,
      (error: unknown) => error
    );
    expect((failure as Error).message).toBe("Synthesized audio stream failed.");
    expect(cancelled).toBe(true);
  });

  it("rejects a single buffered chunk larger than the remaining capacity before copying it", async () => {
    let cancelled = false;
    const single = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(Buffer.alloc(17)); },
      cancel() { cancelled = true; }
    });
    await expect(readBoundedAudio(single, 16, 1_000)).rejects.toThrow("Backend audio response could not be read.");
    expect(cancelled).toBe(true);

    let secondCancelled = false;
    const growing = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.alloc(8));
        controller.enqueue(Buffer.alloc(9));
      },
      cancel() { secondCancelled = true; }
    });
    await expect(readBoundedAudio(growing, 16, 1_000)).rejects.toThrow("Backend audio response could not be read.");
    expect(secondCancelled).toBe(true);
  });

  it("rejects a malformed buffered chunk without copying it", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue("private malformed chunk payload" as unknown as Uint8Array); },
      cancel() { cancelled = true; }
    });

    await expect(readBoundedAudio(body, 16, 1_000)).rejects.toThrow("Backend audio response could not be read.");
    expect(cancelled).toBe(true);
  });
});

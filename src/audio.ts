/**
 * Shared bounds and validation for backend audio responses. Buffered,
 * telephony, and streamed synthesis all read backend bytes through this one
 * path: a documented maximum size, a non-audio content-type rejection, an
 * empty-body rule, the request's end-to-end deadline, and safe cancellation
 * of the backend body on every failure.
 */

/** Documented maximum size of one backend audio response, buffered or streamed. */
export const MAX_AUDIO_RESPONSE_BYTES = 16 * 1024 * 1024;

export interface FetchResponse {
  ok: boolean;
  status: number;
  headers: { get: (name: string) => string | null };
  body: ReadableStream<Uint8Array> | null;
}

export type FetchLike = (input: string, init: RequestInit) => Promise<FetchResponse>;

export interface BoundedReadOptions {
  maxBytes: number;
  timeoutMs: number;
}

export interface BoundedStreamOptions {
  maxBytes: number;
  deadline: number;
}

/**
 * Fixed, content-free failure messages. The router converts buffered failures
 * to its existing sanitized backend error; stream failures surface directly
 * to the host, so they never echo endpoints, headers, or payload bytes.
 */
function notAudioFailure(): Error {
  return new Error("Backend response did not declare audio content.");
}

function emptyAudioFailure(): Error {
  return new Error("Backend audio response was empty.");
}

function oversizeAudioFailure(): Error {
  return new Error("Backend audio response exceeded the maximum size.");
}

function readAudioFailure(): Error {
  return new Error("Backend audio response could not be read.");
}

function streamFailure(): Error {
  return new Error("Synthesized audio stream failed.");
}

function streamDeadlineFailure(): Error {
  return new Error("Synthesized audio stream exceeded the request deadline.");
}

function streamOversizeFailure(): Error {
  return new Error("Synthesized audio stream exceeded the maximum size.");
}

function streamEmptyFailure(): Error {
  return new Error("Synthesized audio stream ended without audio.");
}

/**
 * Text and JSON media types indicate a non-audio payload — for example a
 * proxy error page or a backend error object — even behind an ok status.
 * Audio, binary, and undeclared content types stay acceptable; the plugin
 * cannot enumerate every audio media type a backend may use.
 */
export function isNonAudioResponse(response: FetchResponse): boolean {
  const type = (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return type.startsWith("text/") || type === "application/json" || type.endsWith("+json");
}

function declaredLength(response: FetchResponse): number | undefined {
  const raw = response.headers.get("content-length");
  if (raw === null) return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** Rejects a response before reading it: non-audio content type, declared empty, declared oversize. */
function validateResponseHead(response: FetchResponse, maxBytes: number): void {
  if (isNonAudioResponse(response)) throw notAudioFailure();
  const declared = declaredLength(response);
  if (declared === 0) throw emptyAudioFailure();
  if (declared !== undefined && declared > maxBytes) throw oversizeAudioFailure();
}

async function discardBody(response: FetchResponse): Promise<void> {
  await response.body?.cancel().catch(() => {});
}

/**
 * Reads a fetch body incrementally, bounding source buffering and deadline
 * use. Any failure — oversize, deadline, or a raw body error — cancels the
 * body and surfaces the same sanitized error.
 */
export async function readBoundedAudio(body: ReadableStream<Uint8Array>, maxBytes: number, timeoutMs: number): Promise<Buffer> {
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  const deadline = Date.now() + timeoutMs;
  try {
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw readAudioFailure();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const next = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(readAudioFailure()), remaining); })
      ]).finally(() => { if (timer) clearTimeout(timer); });
      if (next.done) break;
      const chunk = Buffer.from(next.value);
      total += chunk.length;
      if (total > maxBytes) throw readAudioFailure();
      chunks.push(chunk);
    }
  } catch {
    await reader.cancel().catch(() => {});
    throw readAudioFailure();
  }
  return Buffer.concat(chunks, total);
}

/** Shared bounded read for buffered audio responses: validated, capped, deadline-bound. */
export async function readAudioResponse(response: FetchResponse, options: BoundedReadOptions): Promise<Buffer> {
  if (!response.body) throw emptyAudioFailure();
  try {
    validateResponseHead(response, options.maxBytes);
  } catch (error) {
    await discardBody(response);
    throw error;
  }
  const audio = await readBoundedAudio(response.body, options.maxBytes, options.timeoutMs);
  if (audio.length === 0) throw emptyAudioFailure();
  return audio;
}

function boundedAudioStream(source: ReadableStream<Uint8Array>, options: BoundedStreamOptions): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let total = 0;

  async function discardSource(): Promise<void> {
    await reader.cancel().catch(() => {});
  }

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const remaining = options.deadline - Date.now();
      if (remaining <= 0) {
        await discardSource();
        throw streamDeadlineFailure();
      }
      const deadlineError = streamDeadlineFailure();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let next: Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>;
      try {
        next = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(deadlineError), remaining); })
        ]).finally(() => { if (timer) clearTimeout(timer); });
      } catch (error) {
        await discardSource();
        throw error === deadlineError ? deadlineError : streamFailure();
      }
      if (next.done) {
        if (total === 0) {
          await discardSource();
          throw streamEmptyFailure();
        }
        controller.close();
        return;
      }
      total += next.value.byteLength;
      if (total > options.maxBytes) {
        await discardSource();
        throw streamOversizeFailure();
      }
      controller.enqueue(next.value);
    },
    async cancel() {
      await reader.cancel().catch(() => {});
    }
  });
}

/**
 * Shared bounded stream for streamed synthesis: the same response-head
 * validation as the buffered path, then cap, deadline, and empty-body
 * enforcement while the stream flows, cancelling the backend body whenever
 * the stream fails, is cancelled, or is released by the host.
 */
export async function audioResponseStream(response: FetchResponse, options: BoundedStreamOptions): Promise<ReadableStream<Uint8Array>> {
  if (!response.body) throw emptyAudioFailure();
  try {
    validateResponseHead(response, options.maxBytes);
  } catch (error) {
    await discardBody(response);
    throw error;
  }
  return boundedAudioStream(response.body, options);
}

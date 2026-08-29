/**
 * Shared bounds and validation for backend audio responses. Buffered,
 * telephony, and streamed synthesis all read backend bytes through this one
 * path: a documented maximum size, a non-audio content-type rejection, an
 * empty-body rule, the request's end-to-end deadline — re-checked after every
 * read settles — and cancellation of the backend body on every failure that
 * can never itself outlive the deadline.
 */

/** Documented maximum size of one backend audio response, buffered or streamed. */
export const MAX_AUDIO_RESPONSE_BYTES = 16 * 1024 * 1024;

export interface FetchResponse {
  ok: boolean;
  status: number;
  headers: { get: (name: string) => string | null };
  body: ReadableStream<Uint8Array> | null;
}

/**
 * Transport contract for one backend synthesis request. `redirect: "error"` is
 * the fixed redirect policy — a redirect must fail the request rather than be
 * followed to any origin — so every fetch implementation, including the
 * plugin's own native-fetch binding, is forced to state it.
 */
export type FetchLike = (input: string, init: RequestInit & { redirect: "error" }) => Promise<FetchResponse>;

export interface BoundedReadOptions {
  maxBytes: number;
  timeoutMs: number;
}

export interface BoundedStreamOptions {
  maxBytes: number;
  deadline: number;
}

export interface BoundedAudioStream {
  stream: ReadableStream<Uint8Array>;
  release: () => Promise<void>;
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
 * Duplicate or comma-combined Content-Type values fail closed whenever any
 * member is text or JSON. Audio, binary, and undeclared content types stay
 * acceptable; the plugin cannot enumerate every audio media type.
 */
export function isNonAudioResponse(response: FetchResponse): boolean {
  const mediaTypes = (response.headers.get("content-type") ?? "").split(",").map((value) => value.split(";")[0]?.trim().toLowerCase() ?? "");
  return mediaTypes.some((type) => type !== "" && (type.startsWith("text/") || type === "application/json" || type.endsWith("+json")));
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

function invokeCancel(cancel: () => Promise<void>): Promise<void> {
  try {
    return cancel().catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

/**
 * Cancels an untrusted body without ever awaiting it past the deadline:
 * rejection and synchronous throws are absorbed, an exhausted budget only
 * initiates the cancellation, and repeated calls stay idempotent because
 * the underlying stream cancel is itself idempotent.
 */
async function cancelWithinDeadline(cancel: () => Promise<void>, deadline: number): Promise<void> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    void invokeCancel(cancel);
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    invokeCancel(cancel),
    new Promise<void>((resolve) => { timer = setTimeout(resolve, remaining); })
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

/** Safely initiates deadline-bounded cancellation of a backend response body. */
export async function discardBody(response: FetchResponse, deadline: number): Promise<void> {
  const body = response.body;
  if (!body) return;
  await cancelWithinDeadline(() => body.cancel(), deadline);
}

/**
 * Reads a fetch body incrementally, bounding source buffering and deadline
 * use. The absolute deadline is re-checked after every read settles, before
 * a close is accepted or data is copied, each chunk is validated and checked
 * against the remaining capacity before any copy, and any failure cancels
 * the body within the remaining budget with one sanitized error.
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
      if (deadline - Date.now() <= 0) throw readAudioFailure();
      if (next.done) break;
      const chunk = next.value;
      if (!(chunk instanceof Uint8Array) || chunk.byteLength > maxBytes - total) throw readAudioFailure();
      total += chunk.byteLength;
      chunks.push(Buffer.from(chunk));
    }
  } catch {
    await cancelWithinDeadline(() => reader.cancel(), deadline);
    throw readAudioFailure();
  }
  return Buffer.concat(chunks, total);
}

/** Shared bounded read for buffered audio responses: validated, capped, deadline-bound. */
export async function readAudioResponse(response: FetchResponse, options: BoundedReadOptions): Promise<Buffer> {
  if (!response.body) throw emptyAudioFailure();
  const deadline = Date.now() + options.timeoutMs;
  try {
    validateResponseHead(response, options.maxBytes);
  } catch (error) {
    await discardBody(response, deadline);
    throw error;
  }
  const audio = await readBoundedAudio(response.body, options.maxBytes, options.timeoutMs);
  if (audio.length === 0) throw emptyAudioFailure();
  return audio;
}

function boundedAudioStream(source: ReadableStream<Uint8Array>, options: BoundedStreamOptions): BoundedAudioStream {
  const reader = source.getReader();
  let total = 0;
  let discarded = false;

  /** Idempotent: the first call deadline-bounds one cancellation of the internal source reader. */
  async function discardSource(): Promise<void> {
    if (discarded) return;
    discarded = true;
    await cancelWithinDeadline(() => reader.cancel(), options.deadline);
  }

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (discarded) throw streamFailure();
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
      if (options.deadline - Date.now() <= 0) {
        await discardSource();
        throw streamDeadlineFailure();
      }
      if (discarded) {
        await discardSource();
        throw streamFailure();
      }
      if (next.done) {
        if (total === 0) {
          await discardSource();
          throw streamEmptyFailure();
        }
        controller.close();
        return;
      }
      let chunk: Uint8Array;
      let chunkBytes: number;
      try {
        const candidate = next.value;
        if (!(candidate instanceof Uint8Array)) throw streamFailure();
        chunk = candidate;
        chunkBytes = candidate.byteLength;
      } catch {
        await discardSource();
        throw streamFailure();
      }
      total += chunkBytes;
      if (total > options.maxBytes) {
        await discardSource();
        throw streamOversizeFailure();
      }
      try {
        controller.enqueue(chunk);
      } catch {
        await discardSource();
        throw streamFailure();
      }
    },
    async cancel() {
      await discardSource();
    }
  });

  return { stream, release: discardSource };
}

/**
 * Shared bounded stream for streamed synthesis: the same response-head
 * validation as the buffered path, then cap, deadline, and empty-body
 * enforcement while the stream flows. Every failure, a host cancel, or
 * release cancels the internal source reader — even while the public
 * wrapper stream is locked — without ever awaiting the untrusted body past
 * the deadline.
 */
export async function audioResponseStream(response: FetchResponse, options: BoundedStreamOptions): Promise<BoundedAudioStream> {
  if (!response.body) throw emptyAudioFailure();
  try {
    validateResponseHead(response, options.maxBytes);
  } catch (error) {
    await discardBody(response, options.deadline);
    throw error;
  }
  return boundedAudioStream(response.body, options);
}

/**
 * web-stream — small Web-Streams helpers for the streaming HTTP path (P14a).
 * ===========================================================================
 *
 * Stage 3.5 made the in-runtime HTTP response body a `ReadableStream<Uint8Array>`
 * (so SSE / `Transfer-Encoding: chunked` stream incrementally instead of being
 * buffered + `Buffer.concat`'d on `end()`). These three helpers are the only
 * places that bridge between a `Uint8Array` and that stream, shared by `http`,
 * the request-proxy, and tests so there is exactly one implementation:
 *
 *   - `streamFromBytes` — wrap a finished byte buffer as a single-chunk stream
 *     (error responses, the HTML-injection re-emit — content that isn't itself
 *     streamed);
 *   - `emptyStream` — a body that is immediately closed (HEAD / 204 / no body);
 *   - `collectStream` — drain a stream fully into one `Uint8Array` (the only
 *     consumers that still need the whole body: HTML script injection, and a
 *     caller of `fp.request()` that wants the buffered bytes).
 */

/** Wrap a finished byte buffer as a single-chunk, already-complete stream. */
export function streamFromBytes(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (bytes.length) controller.enqueue(bytes);
      controller.close();
    },
  });
}

/** A body that carries no bytes (immediately closed). */
export function emptyStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close();
    },
  });
}

/** Drain a stream fully into one `Uint8Array` (gives up streaming — only use
 *  when the whole body is genuinely needed, e.g. HTML injection). */
export async function collectStream(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

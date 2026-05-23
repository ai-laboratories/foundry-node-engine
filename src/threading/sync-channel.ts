/**
 * sync-channel — make an async worker operation appear synchronous.
 * =================================================================
 *
 * The engine runs CommonJS, so `require('./x.ts')` must transpile TS→JS
 * *synchronously*. esbuild is async, so we offload the transform to a worker
 * and block the calling thread on a SharedArrayBuffer until the worker
 * answers. This is the standard browser-Node trick (WebContainer-class).
 *
 * PLATFORM CONSTRAINT (documented, not a bug): `Atomics.wait` is illegal on a
 * browser's main thread, so the *controller* side only works inside a worker
 * (the production process worker — P5) or in Node (where it's allowed on any
 * thread, which is how P2's tests exercise it). The async `transform()` path
 * (transformer.ts) covers the main-thread case.
 *
 * Protocol (monotonic sequence counters avoid ABA races):
 *   control: Int32Array[4] over a fixed SAB
 *     [0] REQ_SEQ  — bumped by controller to signal a new request
 *     [1] RES_SEQ  — bumped by worker to signal the response is ready
 *     [2] LEN      — payload byte length in the data buffer
 *     [3] STATUS   — 0 = ok, 1 = error (payload is a UTF-8 error message)
 *   data: a growable SharedArrayBuffer holding the request/response bytes.
 */

const REQ_SEQ = 0;
const RES_SEQ = 1;
const LEN = 2;
const STATUS = 3;
const STATUS_OK = 0;
const STATUS_ERR = 1;

const DEFAULT_INITIAL = 1 << 20; // 1 MiB
const DEFAULT_MAX = 256 << 20; // 256 MiB

/** The transferable handle (pass via `workerData` / `postMessage`). Both sides
 *  rebuild their views from these two shared buffers. */
export interface SyncChannelHandle {
  control: SharedArrayBuffer;
  data: SharedArrayBuffer;
}

/** Allocate a new channel. `data` is growable so large source files fit. */
export function createSyncChannel(initial = DEFAULT_INITIAL, max = DEFAULT_MAX): SyncChannelHandle {
  // Growable SAB requires a modern engine (Node 20+, Chrome 111+). We require
  // it (single way, CR7) rather than branch on a fixed fallback buffer.
  const data = new SharedArrayBuffer(initial, { maxByteLength: max });
  return { control: new SharedArrayBuffer(16), data };
}

const enc = new TextEncoder();
const dec = new TextDecoder();

// Write `bytes` into the (possibly grown) data buffer and return its current
// Uint8Array view. Grows the shared buffer in place when the payload is bigger
// than the current capacity (visible to the other agent — same buffer).
function writePayload(handle: SyncChannelHandle, bytes: Uint8Array): void {
  if (bytes.length > handle.data.byteLength) {
    handle.data.grow(Math.min(handle.data.maxByteLength, Math.max(bytes.length, handle.data.byteLength * 2)));
  }
  new Uint8Array(handle.data).set(bytes);
}
function readPayload(handle: SyncChannelHandle, len: number): Uint8Array {
  // Copy out (the shared bytes may be overwritten by the next turn).
  return new Uint8Array(handle.data).slice(0, len);
}

/**
 * Controller side. Lives on the thread that needs a synchronous answer. Call
 * `request(bytes)`; it blocks (via `Atomics.wait`) until the worker responds.
 */
export class SyncChannelController {
  private ctrl: Int32Array;
  private lastRes = 0;
  constructor(private handle: SyncChannelHandle) {
    this.ctrl = new Int32Array(handle.control);
  }

  /** Send a request and synchronously return the worker's response bytes.
   *  Throws if the worker reported an error. */
  request(bytes: Uint8Array): Uint8Array {
    writePayload(this.handle, bytes);
    Atomics.store(this.ctrl, LEN, bytes.length);
    Atomics.store(this.ctrl, STATUS, STATUS_OK);
    const seq = Atomics.add(this.ctrl, REQ_SEQ, 1) + 1;
    Atomics.notify(this.ctrl, REQ_SEQ);
    // Block until the worker bumps RES_SEQ past what we last saw.
    while (Atomics.load(this.ctrl, RES_SEQ) === this.lastRes) {
      Atomics.wait(this.ctrl, RES_SEQ, this.lastRes);
    }
    this.lastRes = Atomics.load(this.ctrl, RES_SEQ);
    void seq;
    const len = Atomics.load(this.ctrl, LEN);
    const payload = readPayload(this.handle, len);
    if (Atomics.load(this.ctrl, STATUS) === STATUS_ERR) {
      throw new Error(dec.decode(payload));
    }
    return payload;
  }
}

/**
 * Worker side. Runs an endless loop: block until a request arrives, run the
 * (possibly async) `handler`, write the response, repeat. `handler` returns
 * bytes; throwing sends an error back to the controller.
 */
export async function serveSyncChannel(
  handle: SyncChannelHandle,
  handler: (request: Uint8Array) => Uint8Array | Promise<Uint8Array>,
): Promise<never> {
  const ctrl = new Int32Array(handle.control);
  let lastReq = 0;
  for (;;) {
    while (Atomics.load(ctrl, REQ_SEQ) === lastReq) {
      Atomics.wait(ctrl, REQ_SEQ, lastReq);
    }
    lastReq = Atomics.load(ctrl, REQ_SEQ);
    const req = readPayload(handle, Atomics.load(ctrl, LEN));
    try {
      const res = await handler(req);
      writePayload(handle, res);
      Atomics.store(ctrl, LEN, res.length);
      Atomics.store(ctrl, STATUS, STATUS_OK);
    } catch (e) {
      const msg = enc.encode(e instanceof Error ? e.message : String(e));
      writePayload(handle, msg);
      Atomics.store(ctrl, LEN, msg.length);
      Atomics.store(ctrl, STATUS, STATUS_ERR);
    }
    Atomics.add(ctrl, RES_SEQ, 1);
    Atomics.notify(ctrl, RES_SEQ);
  }
}

/**
 * Async server side. Same protocol as `serveSyncChannel`, but uses
 * `Atomics.waitAsync` instead of the blocking `Atomics.wait` — so it can run on
 * a thread where blocking is illegal (the **browser main thread**). This is how
 * the VFS bridge serves a worker-controller's synchronous file ops: the worker
 * blocks, the main thread awaits each request without freezing the UI.
 *
 * Returns a stop function. (Node allows blocking wait anywhere, but we use the
 * async server everywhere for one consistent path — CR7.)
 */
export function serveSyncChannelAsync(
  handle: SyncChannelHandle,
  handler: (request: Uint8Array) => Uint8Array | Promise<Uint8Array>,
): () => void {
  const ctrl = new Int32Array(handle.control);
  let lastReq = 0;
  let stopped = false;

  const loop = async (): Promise<void> => {
    while (!stopped) {
      // Wait (non-blocking) until the controller bumps REQ_SEQ.
      if (Atomics.load(ctrl, REQ_SEQ) === lastReq) {
        const res = Atomics.waitAsync(ctrl, REQ_SEQ, lastReq);
        if (res.async) await res.value;
        else continue; // value already changed; re-check
        if (stopped) return;
      }
      lastReq = Atomics.load(ctrl, REQ_SEQ);
      const req = readPayload(handle, Atomics.load(ctrl, LEN));
      try {
        const out = await handler(req);
        writePayload(handle, out);
        Atomics.store(ctrl, LEN, out.length);
        Atomics.store(ctrl, STATUS, STATUS_OK);
      } catch (e) {
        const msg = enc.encode(e instanceof Error ? e.message : String(e));
        writePayload(handle, msg);
        Atomics.store(ctrl, LEN, msg.length);
        Atomics.store(ctrl, STATUS, STATUS_ERR);
      }
      Atomics.add(ctrl, RES_SEQ, 1);
      Atomics.notify(ctrl, RES_SEQ);
    }
  };
  void loop();
  return () => {
    stopped = true;
  };
}

/** Encode/decode helpers so callers exchange strings without re-importing
 *  TextEncoder everywhere. */
export const encodeText = (s: string): Uint8Array => enc.encode(s);
export const decodeText = (b: Uint8Array): string => dec.decode(b);

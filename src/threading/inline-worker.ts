/**
 * inline-worker — create a Worker from a source string, cross-environment.
 * ========================================================================
 *
 * FoundryNodeEngine ships some workers as inline source (the transform worker, the
 * engine process worker in Node tests) so they need no separate build artifact.
 * Node uses `worker_threads` (eval); the browser uses a Blob module worker.
 *
 * Init data (e.g. a SharedArrayBuffer sync-channel handle) is delivered the
 * SAME way in both environments — as the first message `{ __fpInit: data }` —
 * so a single worker bootstrap works everywhere. `WORKER_BOOTSTRAP` is the
 * source prefix every inline worker prepends to get `__onInit`/`__onMessage`/
 * `__post` regardless of environment.
 */

const IS_NODE =
  typeof (globalThis as { window?: unknown }).window === "undefined" &&
  typeof (globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node === "string";

export interface InlineWorkerHandle {
  postMessage(msg: unknown): void;
  /** Set the message handler. REPLACES any previous one (single handler), so a
   *  pooled realm can be safely re-wired for each new task without listeners
   *  accumulating across reuses (worker-pool.ts). */
  onMessage(cb: (msg: unknown) => void): void;
  /** Set the error handler (replaces the previous one). */
  onError(cb: (err: Error) => void): void;
  /** Fires when the worker exits with a code (Node `worker.on('exit')`). The
   *  browser Worker has no exit event, so this never fires there. */
  onExit(cb: (code: number) => void): void;
  terminate(): Promise<void>;
}

/** Prefix for inline worker source. Sets up environment-neutral messaging:
 *  `__onInit(cb)` (fires once with the init data), `__onMessage(cb)` (every
 *  subsequent message), and `__post(msg)` (send to the main thread). */
export const WORKER_BOOTSTRAP = `
const __isNode = typeof self === "undefined";
const __port = __isNode ? require("node:worker_threads").parentPort : null;
const __post = (m) => (__isNode ? __port.postMessage(m) : self.postMessage(m));
let __initCb = null, __msgCb = null;
const __recv = (m) => {
  if (m && Object.prototype.hasOwnProperty.call(m, "__fpInit")) { if (__initCb) __initCb(m.__fpInit); }
  else if (__msgCb) __msgCb(m);
};
if (__isNode) __port.on("message", __recv);
else self.onmessage = (e) => __recv(e.data);
const __onInit = (cb) => { __initCb = cb; };
const __onMessage = (cb) => { __msgCb = cb; };
`;

/** Spawn an inline worker from `source` (which should begin with
 *  `WORKER_BOOTSTRAP`). `initData` is posted as the first message. */
export function createInlineWorker(source: string, initData?: unknown): InlineWorkerHandle {
  // A single underlying listener dispatches to the CURRENT handler, so
  // `onMessage`/`onError` replace (not stack) — safe across pool reuse.
  if (IS_NODE) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Worker } = require("node:worker_threads") as typeof import("node:worker_threads");
    const w = new Worker(source, { eval: true });
    let onMsg: ((m: unknown) => void) | null = null;
    let onErr: ((e: Error) => void) | null = null;
    let onExt: ((code: number) => void) | null = null;
    w.on("message", (m) => onMsg?.(m));
    w.on("error", (e: unknown) => onErr?.(e as Error)); // node 25 types the error event payload as unknown
    w.on("exit", (c) => onExt?.(c));
    if (initData !== undefined) w.postMessage({ __fpInit: initData });
    return {
      postMessage: (m) => w.postMessage(m),
      onMessage: (cb) => void (onMsg = cb),
      onError: (cb) => void (onErr = cb),
      onExit: (cb) => void (onExt = cb),
      terminate: () => w.terminate().then(() => undefined),
    };
  }
  const url = URL.createObjectURL(new Blob([source], { type: "application/javascript" }));
  const w = new Worker(url, { type: "module" });
  let onMsg: ((m: unknown) => void) | null = null;
  let onErr: ((e: Error) => void) | null = null;
  w.addEventListener("message", (e) => onMsg?.((e as MessageEvent).data));
  w.addEventListener("error", (e) => onErr?.(new Error((e as ErrorEvent).message)));
  if (initData !== undefined) w.postMessage({ __fpInit: initData });
  return {
    postMessage: (m) => w.postMessage(m),
    onMessage: (cb) => void (onMsg = cb),
    onError: (cb) => void (onErr = cb),
    onExit: () => {}, // browser Worker has no exit event
    terminate: () => {
      w.terminate();
      URL.revokeObjectURL(url);
      return Promise.resolve();
    },
  };
}

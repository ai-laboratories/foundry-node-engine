/**
 * transformer — TS/TSX/JSX → JS via esbuild-wasm, sync and async.
 * ===============================================================
 *
 * The engine runs CommonJS, so any non-JS source (`.ts`, `.tsx`, `.jsx`,
 * `.mts`, `.cts`) is transpiled first. We reuse esbuild-wasm (the same
 * transpiler the reference uses — §1.5) rather than hand-writing a TS
 * stripper.
 *
 * Two entry points:
 *   - `transform()`  async; works on any thread (main or worker). Used by the
 *                    SDK's async eval paths.
 *   - `transformSync()` synchronous; required by CommonJS `require('./x.ts')`.
 *                    It offloads to a transform worker and blocks on a SAB
 *                    sync-channel. `Atomics.wait` is illegal on a browser main
 *                    thread, so this only runs inside a worker (P5's process
 *                    worker) or in Node — exactly where `require` runs in
 *                    production. The reference has the same constraint.
 *
 * Single-way decision (CR7): we use bundled esbuild-wasm (offline, no runtime
 * CDN dependency). In Node, `initialize({})` loads the wasm itself; in the
 * browser it needs a `wasmUrl` (wired at P13 via `configureBrowserTransform`).
 */

import {
  createSyncChannel,
  SyncChannelController,
  encodeText,
  decodeText,
  type SyncChannelHandle,
} from "./threading/sync-channel";
import { createInlineWorker, WORKER_BOOTSTRAP, type InlineWorkerHandle } from "./threading/inline-worker";

export type Loader = "js" | "jsx" | "ts" | "tsx";
export interface TransformOptions {
  loader?: Loader;
  /** Source filename (drives the loader if `loader` is omitted, and sourcemaps). */
  sourcefile?: string;
  /** "transform" = classic React.createElement; "automatic" = jsx-runtime. */
  jsx?: "transform" | "automatic";
  /** Output module format. The engine wants CJS. */
  format?: "cjs" | "esm";
}
export interface TransformResult {
  code: string;
}

/** Pick the esbuild loader from a filename extension. */
export function loaderForFile(filename: string): Loader {
  if (filename.endsWith(".tsx")) return "tsx";
  if (filename.endsWith(".ts") || filename.endsWith(".mts") || filename.endsWith(".cts")) return "ts";
  if (filename.endsWith(".jsx")) return "jsx";
  return "js";
}

// True for files the engine must transpile before running.
export function needsTransform(filename: string): boolean {
  return /\.(ts|tsx|jsx|mts|cts)$/.test(filename);
}

// ---- esbuild singleton (async path) ------------------------------------

// Browser asset URLs, injected at P13. In Node these stay null and esbuild
// loads its own wasm.
let browserWasmUrl: string | null = null;
/** P13 hook: tell the transformer where the bundled esbuild wasm lives in the
 *  browser build. No effect in Node. */
export function configureBrowserTransform(cfg: { wasmUrl: string }): void {
  browserWasmUrl = cfg.wasmUrl;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let esbuildMod: any = null;
let initPromise: Promise<void> | null = null;

async function ensureEsbuild(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      esbuildMod = await import("esbuild-wasm");
      try {
        await esbuildMod.initialize(browserWasmUrl ? { wasmURL: browserWasmUrl } : {});
      } catch (err) {
        // initialize() is once-per-agent; tolerate "called more than once"
        // (HMR / repeated test imports) — that's idempotency, not a fallback.
        if (!(err instanceof Error) || !/more than once/.test(err.message)) throw err;
      }
    })();
  }
  await initPromise;
}

/** The initialised esbuild-wasm module (the `esbuild` polyfill adapter reuses
 *  this so there's a single esbuild instance + one `initialize` call). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getEsbuild(): Promise<any> {
  await ensureEsbuild();
  return esbuildMod;
}

/** Transpile `code` to JS (async). Works on any thread. */
export async function transform(code: string, opts: TransformOptions = {}): Promise<TransformResult> {
  await ensureEsbuild();
  const result = await esbuildMod.transform(code, {
    loader: opts.loader ?? "ts",
    format: opts.format ?? "cjs",
    sourcefile: opts.sourcefile,
    jsx: opts.jsx ?? "transform",
    target: "es2022",
  });
  return { code: result.code };
}

// ---- synchronous path (worker + sync-channel) --------------------------

// The transform worker, authored as inline source (no separate build
// artifact). It receives the sync-channel handle via the inline-worker init
// message, then serves esbuild transforms over the SAB. The serve loop mirrors
// serveSyncChannel's protocol inline (a blob/eval worker can't import our TS
// modules) — cross-checked against sync-channel.ts's constants.
function transformWorkerSource(): string {
  return (
    WORKER_BOOTSTRAP +
    `
const esbuild = (typeof self === "undefined") ? require("esbuild-wasm") : null;
const dec = new TextDecoder(); const enc = new TextEncoder();
const REQ=0,RES=1,LEN=2,STATUS=3;
__onInit(async (handle) => {
  const ctrl = new Int32Array(handle.control);
  const view = () => new Uint8Array(handle.data);
  const grow = (n) => { const d = handle.data; if (n > d.byteLength) d.grow(Math.min(d.maxByteLength, Math.max(n, d.byteLength*2))); };
  const eb = esbuild || (await import("esbuild-wasm"));
  await eb.initialize({ worker: false });
  __post("ready");
  let lastReq = 0;
  for (;;) {
    while (Atomics.load(ctrl, REQ) === lastReq) Atomics.wait(ctrl, REQ, lastReq);
    lastReq = Atomics.load(ctrl, REQ);
    const req = JSON.parse(dec.decode(view().slice(0, Atomics.load(ctrl, LEN))));
    let out, status = 0;
    try { const r = await eb.transform(req.code, req.opts); out = enc.encode(r.code); }
    catch (e) { out = enc.encode(e && e.message ? e.message : String(e)); status = 1; }
    grow(out.length); view().set(out);
    Atomics.store(ctrl, LEN, out.length); Atomics.store(ctrl, STATUS, status);
    Atomics.add(ctrl, RES, 1); Atomics.notify(ctrl, RES);
  }
});
`
  );
}

let workerHandle: SyncChannelHandle | null = null;
let workerController: SyncChannelController | null = null;
let workerInstance: InlineWorkerHandle | null = null;

// Lazily spawn the transform worker (via the cross-env inline-worker helper).
function ensureWorker(): SyncChannelController {
  if (workerController) return workerController;
  workerHandle = createSyncChannel();
  workerInstance = createInlineWorker(transformWorkerSource(), workerHandle);
  workerController = new SyncChannelController(workerHandle);
  return workerController;
}

/** Transpile `code` to JS synchronously (blocks via the sync-channel). Only
 *  valid where `Atomics.wait` is allowed (worker thread / Node). */
export function transformSync(code: string, opts: TransformOptions = {}): TransformResult {
  const controller = ensureWorker();
  const req = JSON.stringify({
    code,
    opts: {
      loader: opts.loader ?? "ts",
      format: opts.format ?? "cjs",
      sourcefile: opts.sourcefile,
      jsx: opts.jsx ?? "transform",
      target: "es2022",
    },
  });
  return { code: decodeText(controller.request(encodeText(req))) };
}

/** Tear down the transform worker. Test-only / SDK dispose. */
export async function _disposeTransformWorker(): Promise<void> {
  if (workerInstance) await workerInstance.terminate();
  workerInstance = null;
  workerController = null;
  workerHandle = null;
}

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
// The esbuild-wasm JS MODULE url (P14d). On the page, `esbuild-wasm` is a bare
// specifier resolved by the import map. A spawned worker realm has NO import map,
// so when the engine runs in a worker (a dev server off the main thread) it must
// import esbuild-wasm from an explicit absolute URL instead. Null → bare import.
let browserModuleUrl: string | null = null;
/** P13/P14d hook: tell the transformer where the esbuild wasm lives (`wasmUrl`),
 *  and — for worker realms with no import map — the esbuild-wasm JS module URL
 *  (`moduleUrl`) to dynamically import. No effect in Node. */
export function configureBrowserTransform(cfg: { wasmUrl: string; moduleUrl?: string }): void {
  browserWasmUrl = cfg.wasmUrl;
  if (cfg.moduleUrl) browserModuleUrl = cfg.moduleUrl;
}

/** Worker-realm-only esbuild lifecycle breadcrumb (bring-up diagnostics). On the
 *  page (no moduleUrl) it's a no-op so it never adds noise to normal runs. */
export function dbgEsbuild(m: string): void {
  if (browserModuleUrl != null) {
    try {
      // eslint-disable-next-line no-console
      console.log("[esbuild] " + m);
    } catch {
      /* no console here */
    }
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let esbuildMod: any = null;
let initPromise: Promise<void> | null = null;

async function ensureEsbuild(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      // Worker realm → import the module from its absolute URL (no import map);
      // page → the bare specifier the import map resolves.
      const inWorkerRealm = browserModuleUrl != null;
      // Lifecycle breadcrumbs (worker realm only) — esbuild init in a worker is a
      // bring-up edge; surface where it gets to via the engine's stdout.
      const dbg = dbgEsbuild;
      dbg("import module " + browserModuleUrl);
      // `esbuild-wasm` is an OPTIONAL, lazily-loaded peer — no bundler should try
      // to resolve/inline it at build time. Each bundler reads only its own magic
      // comment and ignores the rest, so we stack all three (Vite / webpack /
      // Turbopack). The worker-realm branch additionally imports a *variable* URL,
      // which webpack/Turbopack would otherwise flag as a "critical dependency".
      esbuildMod = inWorkerRealm
        ? await import(/* @vite-ignore */ /* webpackIgnore: true */ /* turbopackIgnore: true */ browserModuleUrl!)
        : await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ "esbuild-wasm");
      try {
        // Use esbuild's native `worker: true` even in a worker realm. esbuild's
        // plugin protocol needs TWO threads: one running the bundle, one servicing
        // plugin callbacks. Our VFS plugin's onLoad does a SYNCHRONOUS SAB read, so
        // running esbuild in-thread (`worker: false`) deadlocks — the single thread
        // blocks on the read and the bundle can't progress. With its own (nested)
        // worker, esbuild bundles there while plugin callbacks + sync VFS reads run
        // on THIS (engine-worker) thread, which is free and awaiting the build.
        dbg("initialize (wasmURL=" + browserWasmUrl + ")");
        await esbuildMod.initialize(browserWasmUrl ? { wasmURL: browserWasmUrl } : {});
        dbg("initialized ✓");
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
  // The nested transform worker is a Blob *module* worker (browser) or an eval
  // worker (Node). A Blob worker has NO import map, so a bare `esbuild-wasm`
  // specifier can't resolve there — when the engine runs in a browser worker the
  // host has already pointed us at same-origin asset URLs (configureBrowserTransform,
  // fed from the spawn env), so thread them into the worker source: import the
  // esbuild module from its absolute URL and initialize with an explicit `wasmURL`.
  // In Node both stay null → bare `require`/`import` + self-loaded wasm (unchanged).
  const moduleSpecifier = browserModuleUrl ? JSON.stringify(browserModuleUrl) : '"esbuild-wasm"';
  const initArg = browserWasmUrl ? `{ worker: false, wasmURL: ${JSON.stringify(browserWasmUrl)} }` : "{ worker: false }";
  return (
    WORKER_BOOTSTRAP +
    `
const esbuild = (typeof self === "undefined") ? require("esbuild-wasm") : null;
const dec = new TextDecoder(); const enc = new TextEncoder();
const REQ=0,RES=1,LEN=2,STATUS=3,HASH=4,ECHO=5;
const fnv1a = (b) => { let h = 0x811c9dc5; for (let i = 0; i < b.length; i++) { h ^= b[i]; h = Math.imul(h, 0x01000193); } return h | 0; };
__onInit(async (handle) => {
  const ctrl = new Int32Array(handle.control);
  const view = () => new Uint8Array(handle.data);
  const grow = (n) => { const d = handle.data; if (n > d.byteLength) d.grow(Math.min(d.maxByteLength, Math.max(n, d.byteLength*2))); };
  const eb = esbuild || (await import(${moduleSpecifier}));
  await eb.initialize(${initArg});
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
    Atomics.store(ctrl, LEN, out.length); Atomics.store(ctrl, HASH, fnv1a(out)); Atomics.store(ctrl, STATUS, status); Atomics.store(ctrl, ECHO, lastReq);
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

/**
 * engine-worker — the entry that runs a spawned process inside a Worker.
 * ======================================================================
 *
 * Each `spawn('node', ['file.js'])` boots this module in a Web Worker (browser)
 * / worker_thread (Node). It:
 *   1. receives the VFS sync-channel handle (init message),
 *   2. builds a `VfsClient` over it so the engine reads the MAIN thread's files
 *      synchronously,
 *   3. on `start`, runs the entry file through a `ScriptEngine` with stdout/
 *      stderr piped back as messages,
 *   4. reports the exit code when the entry finishes or `process.exit()` runs.
 *
 * Environment-neutral: it talks to the parent via `worker_threads.parentPort`
 * (Node) or `self` (browser). In production the bundler turns this into a
 * worker chunk (`new Worker(new URL('./engine-worker', import.meta.url))`); in
 * Node tests it's esbuild-bundled and run as an inline worker.
 */

import { ScriptEngine } from "../script-engine";
import { configureBrowserTransform } from "../transformer";
import { VfsClient } from "./vfs-bridge";
import type { MemoryVolume } from "../memory-volume";
import type { SyncChannelHandle } from "./sync-channel";
import type { MainToWorker, WorkerToMain, SpawnConfig, WorkerInit } from "./worker-protocol";
import type { VirtualRequest } from "../polyfills/net/server-registry";
import * as posixPath from "../polyfills/path";

// --- environment-neutral messaging --------------------------------------
const isNode = typeof (globalThis as { self?: unknown }).self === "undefined";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const port = isNode ? (require("node:worker_threads") as typeof import("node:worker_threads")).parentPort : null;
const post = (m: WorkerToMain): void => (isNode ? port!.postMessage(m) : (globalThis as unknown as Worker).postMessage(m));

// FULL VISIBILITY: forward EVERY worker-level failure to the parent's stderr so a
// spawned process never fails silently. The engine only pipes *caught* stdout/
// stderr; an uncaught error or unhandled promise rejection (e.g. something esbuild
// or Vite throws off the awaited path) would otherwise vanish, leaving the host to
// time out with no clue. This mirrors a real process writing crashes to stderr —
// we report but DON'T force-exit, so a recoverable rejection won't kill a dev server.
{
  const reportErr = (label: string, detail: unknown): void => post({ type: "stderr", data: `[worker:${label}] ${detail}` });
  const g = globalThis as unknown as {
    addEventListener?: (t: string, cb: (e: { message?: string; error?: { stack?: string }; reason?: unknown }) => void) => void;
    process?: { on?: (e: string, cb: (v: unknown) => void) => void };
  };
  if (typeof g.addEventListener === "function") {
    // Browser worker realm.
    g.addEventListener("error", (e) => reportErr("error", (e.error && e.error.stack) || e.message || e));
    g.addEventListener("unhandledrejection", (e) => reportErr("unhandledrejection", (e.reason && (e.reason as { stack?: string }).stack) || e.reason));
  } else if (isNode && g.process && g.process.on) {
    // Node worker_thread.
    g.process.on("uncaughtException", (err) => reportErr("uncaughtException", (err as { stack?: string })?.stack ?? err));
    g.process.on("unhandledRejection", (reason) => reportErr("unhandledRejection", (reason as { stack?: string })?.stack ?? reason));
  }
}

// The WORKER realm's native setTimeout, captured before any engine exists — used
// by the idle watcher so its polling never counts as an engine active handle (the
// engine injects its own keep-alive timers into USER code, not this module).
const nativeSetTimeout: (cb: () => void, ms: number) => unknown = globalThis.setTimeout.bind(globalThis);

let vfsHandle: SyncChannelHandle | null = null;
let execHandle: SyncChannelHandle | undefined;
let exited = false;
// The engine running the current task — held so cross-thread `http-request`
// messages (P14d) can dispatch into the server(s) it's hosting. Re-pointed each
// `start()` (warm-pool reuse builds a fresh engine per task).
let currentEngine: ScriptEngine | null = null;
// The current task's VfsClient — held so forwarded `vfs-change` messages (P14e)
// can be delivered into its change feed (fs.watch / chokidar → dev-server HMR).
let currentVfs: VfsClient | null = null;

// Serve one cross-thread preview request: dispatch into the worker engine's own
// ServerRegistry and stream the reply back (head → chunk* → end), or report a
// dispatch failure (e.g. nothing listening) as http-error.
async function serveHttpRequest(reqId: number, port: number, req: VirtualRequest): Promise<void> {
  const engine = currentEngine;
  if (!engine) return post({ type: "http-error", reqId, message: "engine-worker: no engine running" });
  let res;
  try {
    res = await engine.getServerRegistry().dispatch(port, req);
  } catch (e) {
    return post({ type: "http-error", reqId, message: String((e as Error)?.message ?? e) });
  }
  post({ type: "http-head", reqId, res: { statusCode: res.statusCode, statusMessage: res.statusMessage, headers: res.headers } });
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      post({ type: "http-chunk", reqId, chunk: value });
    }
  } catch {
    // Body errored after headers — stop; `end` below closes the main-side stream.
  } finally {
    post({ type: "http-end", reqId });
  }
}

// CROSS-THREAD WEBSOCKET (P14e): per-connection in-worker ws CLIENTS to the
// worker's own ws server, keyed by the main-side connId. This mirrors the page
// `createWsBridge` — the worker opens a loopback ws client (reusing the in-engine
// ws polyfill), and relays its frames to/from the main thread over the protocol.
interface WkWsSocket {
  on(event: string, cb: (...args: unknown[]) => void): unknown;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
}
const wsClients = new Map<number, WkWsSocket>();
function openWsConnection(connId: number, port: number, url: string, protocol: string): void {
  const engine = currentEngine;
  if (!engine) return post({ type: "ws-conn-error", connId, message: "engine-worker: no engine running" });
  const WsCtor = engine.getWsModule().WebSocket as unknown as { new (url: string, protocols?: string): WkWsSocket };
  // Use the replayed URL (Vite HMR token + path) + subprotocol so the worker's
  // local upgrade handshake against its own http server validates identically.
  const client = new WsCtor(url || `ws://localhost:${port}`, protocol || undefined);
  wsClients.set(connId, client);
  client.on("open", () => post({ type: "ws-open-ack", connId }));
  client.on("message", (frame) => post({ type: "ws-msg", connId, data: frame as string | Uint8Array }));
  client.on("close", (code, reason) => {
    wsClients.delete(connId);
    post({ type: "ws-conn-close", connId, code: (code as number) ?? 1000, reason: (reason as string) ?? "" });
  });
  client.on("error", (err) => {
    wsClients.delete(connId);
    post({ type: "ws-conn-error", connId, message: (err as Error)?.message ?? "ws error" });
  });
}

// Pristine `globalThis` keys captured BEFORE any task runs. When the warm pool
// reuses this realm for a new process, user code from the previous task may have
// added globals (`globalThis.foo = …`); a real OS process has its own globals,
// so we prune back to this baseline between tasks to preserve process isolation.
// (A fresh ScriptEngine per task already isolates module cache / server registry
// / process — globalThis is the one piece of realm state shared across reuse.)
const BASELINE_GLOBALS = new Set(Object.getOwnPropertyNames(globalThis));
function resetGlobals(): void {
  for (const key of Object.getOwnPropertyNames(globalThis)) {
    if (!BASELINE_GLOBALS.has(key)) {
      try {
        delete (globalThis as Record<string, unknown>)[key];
      } catch {
        /* non-configurable (engine-owned) — leave it */
      }
    }
  }
}

function exit(code: number): void {
  if (exited) return;
  exited = true;
  trace("exit " + code);
  post({ type: "exit", code });
}

// FULL-VISIBILITY worker trace (enabled by the `FP_WORKER_TRACE` spawn env). When
// on, the worker narrates its lifecycle + every VFS op to the parent's stderr, so
// a hang shows the exact last step taken (the file read / phase it stalled on).
let traceOn = false;
// One message per op — FULL fidelity (the page renders each as its own line). The
// page side coalesces the DOM writes per animation frame so this volume of lines
// doesn't thrash layout (see the example harness's batched `makeLog`).
const trace = (m: string): void => {
  if (traceOn) post({ type: "stderr", data: "[worker] " + m });
};

// Decide when a spawned process should exit, in two phases (polled on the native
// timer so the watcher itself never counts as an engine handle):
//   Phase 1 (boot grace): the entry has done NO async work yet (activeHandles===0
//     and it was never active). A pure sync script that just finished looks like
//     this → exit after BOOT_GRACE_MS. An async boot (Vite) refs a handle (esbuild,
//     or a listening server) within this window → cross into phase 2.
//   Phase 2 (sustained idle): the process WAS active. Exit only after it has stayed
//     idle for IDLE_AFTER_ACTIVE_MS — an async boot dips to 0 between esbuild ops,
//     so exiting on the first transient 0 (as `_onIdle` did) would kill the boot.
// `process.exit()` is unaffected — it exits immediately via the process 'exit' event.
const BOOT_GRACE_MS = 250;
const IDLE_AFTER_ACTIVE_MS = 1000;
function watchLifetime(proc: { _activeHandles(): number; exitCode: number }): void {
  const startedAt = Date.now();
  let everActive = proc._activeHandles() > 0;
  let idleSince: number | null = null;
  const tick = (): void => {
    if (exited) return;
    if (proc._activeHandles() > 0) {
      everActive = true;
      idleSince = null;
    } else if (!everActive) {
      if (Date.now() - startedAt >= BOOT_GRACE_MS) {
        trace("sync entry finished → exit " + proc.exitCode);
        return exit(proc.exitCode);
      }
    } else {
      if (idleSince === null) idleSince = Date.now();
      if (Date.now() - idleSince >= IDLE_AFTER_ACTIVE_MS) {
        trace("sustained-idle → exit " + proc.exitCode);
        return exit(proc.exitCode);
      }
    }
    nativeSetTimeout(tick, 50);
  };
  nativeSetTimeout(tick, 50);
}

function start(config: SpawnConfig): void {
  if (!vfsHandle) {
    post({ type: "error", message: "engine-worker started before VFS init" });
    return;
  }
  traceOn = !!config.env.FP_WORKER_TRACE;
  trace(`start: node ${config.args.join(" ")} (cwd=${config.cwd})`);
  // Restore a pristine global scope (drops any globals the PREVIOUS pooled task
  // leaked) so each process sees its own clean `globalThis`.
  resetGlobals();
  // This realm has no import map, so esbuild-wasm can't be loaded by bare
  // specifier. If the host passed asset URLs in the spawn env (P14d — a dev
  // server running off the main thread), point the transformer at them so the
  // worker's esbuild (Vite config bundling / dep optimize / JSX transform) works.
  if (config.env.FP_ESBUILD_WASM_URL) {
    configureBrowserTransform({ wasmUrl: config.env.FP_ESBUILD_WASM_URL, moduleUrl: config.env.FP_ESBUILD_MODULE_URL });
  }
  // VfsClient proxies sync file ops to the main thread's volume. In trace mode it
  // narrates every op (→ before the blocking read, ← after) so a channel stall is
  // visible as the last unmatched `→`.
  const vfsClient = new VfsClient(vfsHandle, traceOn ? (m) => trace(m) : undefined);
  currentVfs = vfsClient;
  const vol = vfsClient as unknown as MemoryVolume;
  const engine = new ScriptEngine(vol, {
    cwd: config.cwd,
    env: config.env,
    onStdout: (text) => post({ type: "stdout", data: text }),
    onStderr: (text) => post({ type: "stderr", data: text }),
    // Tier-2 execSync: blocking is legal here (worker), so an async command
    // (npm install / git-remote) blocks on this channel while the main thread
    // runs it. Absent when the host wired no exec channel.
    execHostChannel: execHandle,
  });
  // process.exit() inside the program ends the worker with that code.
  engine.getProcess().on("exit", (code) => exit(code as number));

  // CROSS-THREAD SERVER (P14d): announce any HTTP server this process starts so
  // the main thread registers a remote proxy (→ preview reaches it). Wrap the
  // engine's existing listen/close hooks (process keep-alive) — don't replace.
  currentEngine = engine;
  const reg = engine.getServerRegistry();
  const prevOnListen = reg.hooks.onListen;
  const prevOnClose = reg.hooks.onClose;
  reg.hooks.onListen = (p) => {
    prevOnListen?.(p);
    if (reg.hasHttp(p)) {
      trace("server-listening :" + p);
      post({ type: "server-listening", port: p });
    } else if (reg.getWsServer(p)) {
      // A ws server (Vite HMR) — announce it so main mirrors a remote ws proxy (P14e).
      trace("ws-listening :" + p);
      post({ type: "ws-listening", port: p });
    }
  };
  reg.hooks.onClose = (p) => {
    prevOnClose?.(p);
    trace("server/ws-closed :" + p);
    post({ type: "server-closed", port: p });
    post({ type: "ws-closed", port: p });
  };

  // `node file.js` → run the entry file. argv[0]/[1] are node + script.
  const file = posixPath.resolve(config.cwd, config.args[0]);
  const proc = engine.getProcess();
  try {
    trace("runFile " + file);
    const result = engine.runFile(file);
    Promise.resolve(result).then(
      () => {
        trace(`entry resolved (activeHandles=${proc._activeHandles()})`);
        // Exit when the event loop has been SUSTAINEDLY idle, not the instant
        // activeHandles first hits 0. An async server boot (Vite) is a chain of
        // promises whose handle count dips to 0 between steps (e.g. between esbuild
        // ops); exiting on the first transient 0 — as `_onIdle` does — kills the
        // boot before the server ever listens. We poll on the WORKER's native timer
        // (not the engine's, so it doesn't itself count as a handle) and exit only
        // after the process stays idle for a debounce window. A real script idles
        // immediately and exits after that window; `process.exit()` is still instant.
        watchLifetime(proc);
      },
      (err: Error) => {
        post({ type: "stderr", data: String(err?.stack ?? err) });
        exit(1);
      },
    );
  } catch (err) {
    post({ type: "stderr", data: String((err as Error)?.stack ?? err) });
    exit(1);
  }
}

function onMessage(raw: unknown): void {
  const m = raw as { __fpInit?: WorkerInit } & MainToWorker;
  if (m && m.__fpInit) {
    // A fresh __fpInit (re)initialises this realm for a NEW task — this is what
    // lets the warm worker pool reuse a realm. Reset the per-task state
    // (`exited`) + take the new channels; `start` then builds a brand-new
    // ScriptEngine, so no engine state crosses tasks.
    exited = false;
    vfsHandle = m.__fpInit.vfsChannel;
    execHandle = m.__fpInit.execChannel;
    post({ type: "ready" });
    return;
  }
  if (m.type === "start") start(m.config);
  else if (m.type === "http-request") void serveHttpRequest(m.reqId, m.port, m.req);
  else if (m.type === "ws-open") openWsConnection(m.connId, m.port, m.url, m.protocol);
  else if (m.type === "ws-send") wsClients.get(m.connId)?.send(m.data);
  else if (m.type === "ws-close") wsClients.get(m.connId)?.close(m.code, m.reason);
  else if (m.type === "vfs-change") currentVfs?._deliverChange(m.path, m.event);
  // stdin/signal are handled by the engine's process.stdin (wired in P6+); the
  // worker is terminated by ProcessManager.kill(), so no signal logic here.
}

if (isNode) port!.on("message", onMessage);
else (globalThis as unknown as Worker).addEventListener("message", (e) => onMessage((e as MessageEvent).data));

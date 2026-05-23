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
import { VfsClient } from "./vfs-bridge";
import type { MemoryVolume } from "../memory-volume";
import type { SyncChannelHandle } from "./sync-channel";
import type { MainToWorker, WorkerToMain, SpawnConfig, WorkerInit } from "./worker-protocol";
import * as posixPath from "../polyfills/path";

// --- environment-neutral messaging --------------------------------------
const isNode = typeof (globalThis as { self?: unknown }).self === "undefined";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const port = isNode ? (require("node:worker_threads") as typeof import("node:worker_threads")).parentPort : null;
const post = (m: WorkerToMain): void => (isNode ? port!.postMessage(m) : (globalThis as unknown as Worker).postMessage(m));

let vfsHandle: SyncChannelHandle | null = null;
let execHandle: SyncChannelHandle | undefined;
let exited = false;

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
  post({ type: "exit", code });
}

function start(config: SpawnConfig): void {
  if (!vfsHandle) {
    post({ type: "error", message: "engine-worker started before VFS init" });
    return;
  }
  // Restore a pristine global scope (drops any globals the PREVIOUS pooled task
  // leaked) so each process sees its own clean `globalThis`.
  resetGlobals();
  // VfsClient proxies sync file ops to the main thread's volume.
  const vol = new VfsClient(vfsHandle) as unknown as MemoryVolume;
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

  // `node file.js` → run the entry file. argv[0]/[1] are node + script.
  const file = posixPath.resolve(config.cwd, config.args[0]);
  const proc = engine.getProcess();
  try {
    const result = engine.runFile(file);
    Promise.resolve(result).then(
      () => {
        // If the entry left active handles open (a listening server, a timer),
        // keep the process alive and exit only once they all close (or
        // process.exit fires). Otherwise it was a script — exit now.
        if (proc._activeHandles() > 0) proc._onIdle(() => exit(proc.exitCode));
        else exit(proc.exitCode);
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
  // stdin/signal are handled by the engine's process.stdin (wired in P6+); the
  // worker is terminated by ProcessManager.kill(), so no signal logic here.
}

if (isNode) port!.on("message", onMessage);
else (globalThis as unknown as Worker).addEventListener("message", (e) => onMessage((e as MessageEvent).data));

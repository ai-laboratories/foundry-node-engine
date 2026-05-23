/**
 * worker-thread-entry — the entry that runs a `worker_threads.Worker`.
 * ====================================================================
 *
 * `new (require('worker_threads').Worker)('mod.js', { workerData })` boots this
 * in a Worker. Like engine-worker it builds a `VfsClient` → `ScriptEngine` over
 * the MAIN thread's volume (sync VFS bridge). UNLIKE engine-worker it then
 * exposes a real `worker_threads` *inside* that engine — `isMainThread=false`,
 * `threadId`, `workerData`, and a `parentPort` bridged to the host `Worker`
 * object — and runs the module, staying alive to service messages.
 *
 * Messages are multiplexed over the single worker channel:
 *   host → worker:  `{ type: "wt-host-message", data }`  → parentPort 'message'
 *   worker → host:  `{ type: "wt-message", data }`        ← parentPort.postMessage
 *                   `{ type: "wt-online" | "wt-error" | "wt-exit" }`
 * `data` is structured-cloned, so a shared `WebAssembly.Memory` (the napi-rs
 * runtime sends it through parentPort) crosses intact.
 */

import { ScriptEngine } from "../script-engine";
import { VfsClient } from "./vfs-bridge";
import type { MemoryVolume } from "../memory-volume";
import type { SyncChannelHandle } from "./sync-channel";
import * as posixPath from "../polyfills/path";

interface WorkerThreadInit {
  vfsChannel: SyncChannelHandle;
  modulePath: string;
  workerData: unknown;
  cwd: string;
  env: Record<string, string>;
  threadId: number;
}

// Environment-neutral messaging (Node worker_threads / browser Worker).
const isNode = typeof (globalThis as { self?: unknown }).self === "undefined";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const port = isNode ? (require("node:worker_threads") as typeof import("node:worker_threads")).parentPort : null;
const post = (m: unknown): void => (isNode ? port!.postMessage(m) : (globalThis as unknown as Worker).postMessage(m));

let started = false;
// The worker-side parentPort fans incoming host messages out to these.
let parentListeners: Array<(data: unknown) => void> = [];

function start(init: WorkerThreadInit): void {
  if (started) return;
  started = true;

  const vol = new VfsClient(init.vfsChannel) as unknown as MemoryVolume;
  const engine = new ScriptEngine(vol, {
    cwd: init.cwd,
    env: init.env,
    onStdout: (s) => post({ type: "wt-stdout", data: s }),
    onStderr: (s) => post({ type: "wt-stderr", data: s }),
  });

  // The worker-side parentPort — postMessage relays to the host Worker object;
  // listeners receive host→worker messages.
  // Node's parentPort returns `this` for chaining; our consumers
  // (@napi-rs/wasm-runtime's wasi-worker) don't chain, so methods return void
  // (avoids a self-referential type in the bundled entry).
  const on = (event: string, fn: (data: unknown) => void): void => {
    if (event === "message") parentListeners.push(fn);
  };
  const off = (event: string, fn: (data: unknown) => void): void => {
    if (event === "message") parentListeners = parentListeners.filter((f) => f !== fn);
  };
  const parentPort = {
    postMessage: (data: unknown): void => post({ type: "wt-message", data }),
    on,
    once: (event: string, fn: (data: unknown) => void): void => {
      const wrap = (d: unknown) => {
        off("message", wrap);
        fn(d);
      };
      on(event, wrap);
    },
    off,
    addListener: on,
    removeListener: off,
    removeAllListeners: (): void => {
      parentListeners = [];
    },
    start: (): void => {},
    ref: (): void => {},
    unref: (): void => {},
    close: (): void => post({ type: "wt-exit", code: 0 }),
  };

  // Expose a real worker_threads to the module running in this worker.
  engine.setEngineModule("worker_threads", {
    isMainThread: false,
    threadId: init.threadId,
    parentPort,
    workerData: init.workerData,
    // Nested workers from inside a worker aren't supported (one level — loud).
    Worker: class {
      constructor() {
        throw new Error("worker_threads: nested Worker creation is not supported inside a worker");
      }
    },
    MessageChannel: (globalThis as { MessageChannel?: unknown }).MessageChannel,
    MessagePort: (globalThis as { MessagePort?: unknown }).MessagePort,
    receiveMessageOnPort: () => undefined,
    markAsUntransferable: () => {},
    setEnvironmentData: () => {},
    getEnvironmentData: () => undefined,
  });

  try {
    engine.runFile(posixPath.resolve(init.cwd, init.modulePath));
    post({ type: "wt-online" });
  } catch (err) {
    post({ type: "wt-error", message: String((err as Error)?.stack ?? err) });
    post({ type: "wt-exit", code: 1 });
  }
}

function onMessage(raw: unknown): void {
  const m = raw as { __fpInit?: WorkerThreadInit; type?: string; data?: unknown };
  if (m && m.__fpInit) {
    start(m.__fpInit);
    return;
  }
  if (m && m.type === "wt-host-message") {
    for (const fn of [...parentListeners]) fn(m.data);
  }
}

// Surface an uncaught error as a wt-error instead of silently dying (so a
// crashing worker reports a diagnosable message to the host).
function reportFatal(err: unknown): void {
  post({ type: "wt-error", message: String((err as Error)?.stack ?? err) });
}
if (isNode) {
  process.on("uncaughtException", reportFatal);
  process.on("unhandledRejection", reportFatal);
} else {
  (globalThis as unknown as Worker).addEventListener("error", (e) => reportFatal((e as ErrorEvent).error ?? (e as ErrorEvent).message));
  (globalThis as { addEventListener(t: string, cb: (e: unknown) => void): void }).addEventListener("unhandledrejection", (e) => reportFatal((e as { reason?: unknown }).reason));
}

if (isNode) port!.on("message", onMessage);
else (globalThis as unknown as Worker).addEventListener("message", (e) => onMessage((e as MessageEvent).data));

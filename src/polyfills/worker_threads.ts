/**
 * worker_threads — Node's `worker_threads` for FoundryNodeEngine (engine-specific).
 * ==========================================================================
 *
 * This is the MODULE user code requires. The main-thread side reports
 * `isMainThread = true`, `parentPort = null`, `threadId = 0`, and a REAL
 * `Worker` that runs a VFS module in a worker over the shared volume — the
 * primitive a napi-rs v3 addon's loader needs (`new Worker('wasi-worker.mjs')`
 * + a shared `WebAssembly.Memory` over `postMessage`). The worker SIDE
 * (isMainThread=false + a bridged `parentPort` + `workerData`) is installed by
 * `worker-thread-entry.ts` inside the spawned worker's engine.
 *
 * Built per-engine (`createWorkerThreads`) because `Worker` needs the engine's
 * volume + worker factory. Without a factory, `Worker` throws loudly (CR7) —
 * the SDK/tests provide the bundled `worker-thread-entry` factory.
 */

import { EventEmitter } from "./events";
import { createSyncChannel } from "../threading/sync-channel";
import { startVfsServer } from "../threading/vfs-bridge";
import type { MemoryVolume } from "../memory-volume";
import type { EngineWorkerFactory } from "../threading/process-manager";

export interface WorkerThreadsDeps {
  vol: MemoryVolume;
  getCwd: () => string;
  getEnv: () => Record<string, string>;
  /** Creates the bundled `worker-thread-entry` worker (prod: `new Worker(new
   *  URL(...))`; tests: an esbuild-bundled inline worker). */
  workerThreadFactory?: EngineWorkerFactory;
}

export function createWorkerThreads(deps: WorkerThreadsDeps) {
  let nextThreadId = 1;

  /** Node's `worker_threads.Worker` — runs `filename` (a VFS module) in a
   *  worker sharing this engine's volume. */
  class Worker extends EventEmitter {
    readonly threadId: number;
    /** Web-Worker-style handler some runtimes set (`@napi-rs/wasm-runtime`). */
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    worker: ReturnType<EngineWorkerFactory> | null = null;
    stopVfs: (() => void) | null = null;
    exited = false;

    constructor(filename: string, options: { workerData?: unknown; env?: Record<string, string> } = {}) {
      super();
      if (!deps.workerThreadFactory) {
        throw Object.assign(
          new Error("worker_threads.Worker: no worker factory configured (the runtime wires this)"),
          { code: "ERR_WORKER_NOT_SUPPORTED" },
        );
      }
      this.threadId = nextThreadId++;
      // Per-worker VFS sync-channel so the worker reads this volume synchronously.
      const vfsChannel = createSyncChannel();
      this.stopVfs = startVfsServer(deps.vol, vfsChannel);
      this.worker = deps.workerThreadFactory();
      this.worker.onMessage((m) => this.handle(m as { type?: string; data?: unknown; code?: number; message?: string }));
      this.worker.onError((err) => {
        this.emit("error", err);
        this.finish(1);
      });
      this.worker.postMessage({
        __fpInit: {
          vfsChannel,
          modulePath: filename,
          workerData: options.workerData ?? null,
          cwd: deps.getCwd(),
          env: options.env ?? deps.getEnv(),
          threadId: this.threadId,
        },
      });
    }

    handle(m: { type?: string; data?: unknown; code?: number; message?: string }): void {
      switch (m.type) {
        case "wt-message":
          this.emit("message", m.data);
          this.onmessage?.({ data: m.data });
          break;
        case "wt-online":
          this.emit("online");
          break;
        case "wt-error":
          this.emit("error", new Error(String(m.message)));
          break;
        case "wt-exit":
          this.finish(m.code ?? 0);
          break;
        // wt-stdout / wt-stderr are the worker's console; ignored here.
      }
    }

    finish(code: number): void {
      if (this.exited) return;
      this.exited = true;
      this.stopVfs?.();
      void this.worker?.terminate();
      this.emit("exit", code);
    }

    /** Send a message to the worker's `parentPort`. */
    postMessage(data: unknown): void {
      this.worker?.postMessage({ type: "wt-host-message", data });
    }

    // Web-Worker-style listeners — `@emnapi/wasi-threads`' ThreadManager wires
    // workers with addEventListener/removeEventListener (+ a `{ data }` event),
    // not Node's `.on`. We bridge both onto the same EventEmitter.
    evWrappers = new Map<(ev: { data: unknown }) => void, (d: unknown) => void>();
    addEventListener(event: string, fn: (ev: { data: unknown }) => void): void {
      const wrap = (d: unknown) => fn({ data: d });
      this.evWrappers.set(fn, wrap);
      this.on(event === "message" ? "message" : event, wrap);
    }
    removeEventListener(event: string, fn: (ev: { data: unknown }) => void): void {
      const wrap = this.evWrappers.get(fn);
      if (wrap) {
        this.off(event, wrap);
        this.evWrappers.delete(fn);
      }
    }

    terminate(): Promise<number> {
      this.finish(1);
      return Promise.resolve(1);
    }
    ref(): void {}
    unref(): void {}
  }

  return {
    isMainThread: true,
    threadId: 0,
    parentPort: null,
    workerData: null,
    Worker,
    MessageChannel: (globalThis as { MessageChannel?: unknown }).MessageChannel,
    MessagePort: (globalThis as { MessagePort?: unknown }).MessagePort,
    BroadcastChannel: (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel,
    receiveMessageOnPort: () => undefined,
    markAsUntransferable: () => {},
    setEnvironmentData: () => {},
    getEnvironmentData: () => undefined,
  };
}

export type FoundryWorkerThreads = ReturnType<typeof createWorkerThreads>;

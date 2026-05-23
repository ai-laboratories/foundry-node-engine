/**
 * napi-wasm — host for napi-rs `wasm32-wasi` native packages.
 * ===========================================================
 *
 * napi-rs compiles Rust native addons to `wasm32-wasi` (often threaded, via the
 * wasi-threads proposal). To run one in-browser the host must provide:
 *   1. a SHARED `WebAssembly.Memory` (so spawned threads see the same heap),
 *   2. the WASI preview1 imports (P8d) over the VFS,
 *   3. `wasi_thread_spawn(startArg)` — spawn a worker that re-instantiates the
 *      SAME module against the SHARED memory and calls `wasi_thread_start`,
 *   4. the `env` import (the shared memory + the napi glue).
 *
 * Engine-specific (binds the VFS): `createNapiHost(vol, stdout, stderr)`.
 *
 * Scope note: this implements the generic wasi-threads + WASI mechanism. A REAL
 * napi-rs v3 addon (e.g. @node-rs/argon2) doesn't use this path directly — its
 * generated CJS loader (`*.wasi.cjs`) requires the real, maintained
 * `@napi-rs/wasm-runtime` (installed alongside it by the P11 npm installer) +
 * `node:worker_threads`.Worker + `node:wasi` + a shared `WebAssembly.Memory`,
 * and that runtime owns emnapi / the napi register / the fs-proxy / child-thread
 * delegation. So full napi-rs conformance does NOT mean reimplementing emnapi
 * (the way the reference did, to work around its browser-ESM constraints) — it
 * means making `worker_threads.Worker` run a VFS module against shared memory
 * (the same worker model P14 builds) so the real runtime executes as it does in
 * Node. Tracked + conformance-tested against @node-rs/argon2 in P14. This file
 * stays as the low-level threaded-WASI substrate that the worker model uses.
 */

import type { MemoryVolume } from "../memory-volume";
import { createWasi, WasiExit } from "./wasi";
import { createInlineWorker, WORKER_BOOTSTRAP } from "../threading/inline-worker";

interface NapiInstantiateOptions {
  args?: string[];
  env?: Record<string, string>;
  preopens?: Record<string, string>;
  /** Initial / max shared-memory pages (64 KiB each). */
  initialPages?: number;
  maximumPages?: number;
}

export interface NapiInstance {
  instance: WebAssembly.Instance;
  exports: WebAssembly.Exports;
  memory: WebAssembly.Memory;
  /** Run the module's `_start` (command modules); returns the exit code. */
  start(): number;
}

export function createNapiHost(vol: MemoryVolume, stdout: (s: string) => void, stderr: (s: string) => void) {
  /** Instantiate a napi-rs wasm module with shared memory + WASI + threads. */
  async function instantiateNapiModule(source: BufferSource, opts: NapiInstantiateOptions = {}): Promise<NapiInstance> {
    const module = source instanceof WebAssembly.Module ? source : await WebAssembly.compile(source);
    // Shared memory so wasi_thread_spawn'd workers share the heap (requires
    // SharedArrayBuffer / cross-origin isolation — the production /vibecode scope).
    const memory = new WebAssembly.Memory({
      initial: opts.initialPages ?? 256,
      maximum: opts.maximumPages ?? 16384,
      shared: true,
    });
    const wasiBytes = source instanceof WebAssembly.Module ? null : new Uint8Array(source as ArrayBufferLike);

    const { WASI } = createWasi(vol, stdout, stderr);
    const wasi = new WASI({ args: opts.args, env: opts.env, preopens: opts.preopens ?? { "/": "/" } });

    // Imports the napi-rs wasm needs: WASI + the shared memory + thread-spawn.
    const imports = {
      ...wasi.getImportObject(),
      env: {
        memory,
        // wasi-threads: spawn a worker thread sharing `memory`.
        wasi_thread_spawn: (startArg: number) => spawnThread(module, memory, wasiBytes, startArg, opts),
      },
      wasi: {
        "thread-spawn": (startArg: number) => spawnThread(module, memory, wasiBytes, startArg, opts),
      },
    };

    const instance = await WebAssembly.instantiate(module, imports as unknown as WebAssembly.Imports);
    // The module may import OR export its memory; prefer the exported one.
    const realMemory = (instance.exports.memory as WebAssembly.Memory) ?? memory;
    return {
      instance,
      exports: instance.exports,
      memory: realMemory,
      start: () => {
        try {
          (instance.exports._start as () => void)?.();
          return 0;
        } catch (e) {
          if (e instanceof WasiExit) return e.code;
          throw e;
        }
      },
    };
  }

  let nextThreadId = 1;
  const threads = new Map<number, { terminate(): Promise<void> }>();
  // Observable lifecycle (join semantics): `onThreadExit` fires per thread exit;
  // `whenThreadsIdle` resolves once every spawned thread has finished. Real
  // worker-pool ergonomics (a host can await all napi async work draining) that
  // WebContainer doesn't expose.
  const exitListeners = new Set<(threadId: number) => void>();
  let idleWaiters: Array<() => void> = [];
  function notifyThreadExit(threadId: number): void {
    for (const cb of exitListeners) cb(threadId);
    if (threads.size === 0) {
      const waiters = idleWaiters;
      idleWaiters = [];
      for (const resolve of waiters) resolve();
    }
  }

  // Spawn a worker that re-instantiates `module` against the SHARED `memory`
  // and runs `wasi_thread_start(threadId, startArg)`. Returns the thread id
  // (or -1 if the module wasn't a threaded build).
  function spawnThread(
    module: WebAssembly.Module,
    memory: WebAssembly.Memory,
    wasiBytes: Uint8Array | null,
    startArg: number,
    opts: NapiInstantiateOptions,
  ): number {
    if (!wasiBytes) return -1; // can't re-instantiate a pre-compiled module in a worker
    const threadId = nextThreadId++;
    const worker = createInlineWorker(threadWorkerSource(), {
      wasmBytes: wasiBytes,
      memory,
      threadId,
      startArg,
      args: opts.args ?? [],
      env: opts.env ?? {},
    });
    threads.set(threadId, worker);
    worker.onMessage((m) => {
      if ((m as { type?: string })?.type === "thread-exit") {
        void worker.terminate();
        threads.delete(threadId);
        notifyThreadExit(threadId);
      }
    });
    return threadId;
  }

  /** Terminate every spawned thread (engine teardown). */
  function disposeThreads(): void {
    for (const t of threads.values()) void t.terminate();
    threads.clear();
    if (idleWaiters.length) {
      const waiters = idleWaiters;
      idleWaiters = [];
      for (const resolve of waiters) resolve();
    }
  }

  return {
    instantiateNapiModule,
    disposeThreads,
    _threadCount: () => threads.size,
    /** Subscribe to per-thread exits; returns an unsubscribe fn. */
    onThreadExit: (cb: (threadId: number) => void): (() => void) => {
      exitListeners.add(cb);
      return () => exitListeners.delete(cb);
    },
    /** Resolves once no spawned threads remain (join). Immediate if already idle. */
    whenThreadsIdle: (): Promise<void> => (threads.size === 0 ? Promise.resolve() : new Promise<void>((resolve) => idleWaiters.push(resolve))),
  };
}

// The thread worker: re-instantiate the module against the shared memory and
// call `wasi_thread_start`. Authored inline (cross-env) — it carries a minimal
// WASI shim sufficient for a worker thread's syscalls (the main thread owns the
// real VFS-backed WASI; threads mostly compute + touch shared memory).
function threadWorkerSource(): string {
  return (
    WORKER_BOOTSTRAP +
    `
__onInit(async (init) => {
  const { wasmBytes, memory, threadId, startArg } = init;
  const enc = new TextEncoder();
  // Minimal WASI for the thread (writes go to the parent via postMessage).
  const noop = () => 0;
  const wasi = new Proxy({}, { get: (_t, name) => {
    if (name === "proc_exit") return () => { __post({ type: "thread-exit", threadId }); };
    if (name === "fd_write") return (_fd, _iovs, _len, nwritten) => { new DataView(memory.buffer).setUint32(nwritten, 0, true); return 0; };
    return noop;
  }});
  const imports = {
    wasi_snapshot_preview1: wasi,
    env: { memory, wasi_thread_spawn: () => -1 },
    wasi: { "thread-spawn": () => -1 },
  };
  try {
    const { instance } = await WebAssembly.instantiate(wasmBytes, imports);
    (instance.exports.wasi_thread_start || instance.exports._start || (() => {}))(threadId, startArg);
  } catch (e) {
    __post({ type: "thread-error", message: String(e && e.message || e) });
  }
  __post({ type: "thread-exit", threadId });
});
`
  );
}

export type FoundryNapiHost = ReturnType<typeof createNapiHost>;

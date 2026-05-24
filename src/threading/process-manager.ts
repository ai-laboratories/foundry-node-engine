/**
 * process-manager — spawn + track Node "processes" (engine workers).
 * ==================================================================
 *
 * `spawn(command, args, opts)` boots an engine worker that runs the entry file
 * against the main thread's VFS (via the sync-channel bridge), returning a
 * ProcessHandle. The manager owns: the per-process VFS sync-channel + server,
 * the worker's message wiring, the concurrency pool, and the process table.
 *
 * The worker itself is created by an injected `EngineWorkerFactory` — in
 * production that's the bundler's `new Worker(new URL('./engine-worker', …))`;
 * in Node tests it's an esbuild-bundled inline worker. Keeping it injected
 * means ProcessManager carries no build-time concerns.
 */

import type { MemoryVolume } from "../memory-volume";
import { createSyncChannel } from "./sync-channel";
import { startVfsServer } from "./vfs-bridge";
import { startExecHost, type AsyncExecShell } from "./exec-host";
import { ProcessHandle } from "./process-handle";
import { WorkerPool } from "./worker-pool";
import type { InlineWorkerHandle } from "./inline-worker";
import type { SpawnConfig, WorkerToMain } from "./worker-protocol";
import type { ServerRegistry, VirtualRequest, VirtualResponse } from "../polyfills/net/server-registry";

/** Creates a fresh (uninitialised) engine worker. ProcessManager posts the
 *  VFS-init + start messages itself. */
export type EngineWorkerFactory = () => InlineWorkerHandle;

export interface SpawnOptions {
  cwd?: string;
  env?: Record<string, string>;
}

export class ProcessManager {
  private pool: WorkerPool;
  private processes = new Map<number, ProcessHandle>();
  private nextPid = 1000;
  // The async shell that serves tier-2 `execSync` for spawned workers (the main
  // engine sets this to its own shell after construction). Without it, a worker's
  // `execSync` of an async command throws ERR_SYNC_ASYNC (loud) — no change.
  private execHost: AsyncExecShell | null = null;
  // Observable lifecycle (join semantics): `onProcessExit` fires per process
  // exit; `whenIdle` resolves once no process is running. Real worker-pool
  // ergonomics WebContainer doesn't expose (await all spawned work draining).
  private exitListeners = new Set<(pid: number, code: number) => void>();
  private idleWaiters: Array<() => void> = [];
  // CROSS-THREAD SERVER (P14d): the MAIN engine's registry, so a server a worker
  // hosts can be registered here (→ onServerReady → reachable by the SW preview).
  private serverRegistry: ServerRegistry | null = null;
  // In-flight cross-thread dispatches, keyed by reqId, reassembled from the
  // worker's http-head/http-chunk/http-end stream messages.
  private httpPending = new Map<number, { onHead: (res: Omit<VirtualResponse, "body">) => void; onChunk: (c: Uint8Array) => void; onEnd: () => void; onError: (m: string) => void }>();
  private nextReqId = 1;

  constructor(
    private vol: MemoryVolume,
    createEngineWorker: EngineWorkerFactory,
    opts: { maxConcurrent?: number; prewarm?: number; serverRegistry?: ServerRegistry } = {},
  ) {
    // The pool reuses booted worker realms (warm spawn skips the ~30 ms realm
    // boot) and caps concurrency at `maxConcurrent`.
    this.pool = new WorkerPool(createEngineWorker, opts.maxConcurrent ?? 8);
    this.serverRegistry = opts.serverRegistry ?? null;
    if (opts.prewarm) this.pool.prewarm(opts.prewarm);
  }

  /** Pre-boot `n` idle worker realms so the first `n` spawns are instant. */
  prewarm(n: number): void {
    this.pool.prewarm(n);
  }

  /** Pool stats (idle/busy realms) — for diagnostics + tests. */
  get poolStats(): { size: number; idle: number; busy: number } {
    return { size: this.pool.size, idle: this.pool.idleCount, busy: this.pool.busyCount };
  }

  /** Subscribe to process exits (pid + code); returns an unsubscribe fn. */
  onProcessExit(cb: (pid: number, code: number) => void): () => void {
    this.exitListeners.add(cb);
    return () => this.exitListeners.delete(cb);
  }

  /** Resolves once no process is running (join). Immediate if already idle. */
  whenIdle(): Promise<void> {
    if (this.processes.size === 0) return Promise.resolve();
    return new Promise<void>((resolve) => this.idleWaiters.push(resolve));
  }

  // Fire exit listeners + drain idle-waiters when the table empties.
  private notifyExit(pid: number, code: number): void {
    for (const cb of this.exitListeners) cb(pid, code);
    if (this.processes.size === 0) {
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      for (const resolve of waiters) resolve();
    }
  }

  /** Wire the async shell that serves spawned workers' tier-2 `execSync`. Set
   *  by the engine once its shell exists (the shell is built after the manager). */
  setExecHost(shell: AsyncExecShell): void {
    this.execHost = shell;
  }

  /** Spawn `command args` as a process. Returns the handle synchronously; a
   *  (warm or fresh) worker realm is acquired asynchronously and events fire
   *  once it's up. */
  spawn(command: string, args: string[] = [], opts: SpawnOptions = {}): ProcessHandle {
    const pid = this.nextPid++;
    const handle = new ProcessHandle(pid);
    this.processes.set(pid, handle);

    const config: SpawnConfig = {
      command,
      args,
      cwd: opts.cwd ?? "/",
      env: opts.env ?? {},
    };

    // Acquire a realm (reuses an idle one if available), then boot.
    void this.pool.acquire().then((worker) => {
      if (handle.state === "exited") {
        // Killed before it got a realm — the realm is clean + unused, so return
        // it to the pool (not discard), and finish the process bookkeeping.
        this.pool.release(worker);
        this.finishProcess(pid, handle.exitCode ?? 137);
        return;
      }
      this.boot(handle, config, worker);
    });

    return handle;
  }

  private boot(handle: ProcessHandle, config: SpawnConfig, worker: InlineWorkerHandle): void {
    // Per-process VFS sync-channel: worker is the controller, this thread the
    // (async) server against the real volume.
    const vfsChannel = createSyncChannel();
    const stopVfs = startVfsServer(this.vol, vfsChannel);
    // Per-process exec sync-channel (tier-2 execSync): only when an exec host is
    // wired. The worker blocks on it; this thread runs the async shell command.
    const execChannel = this.execHost ? createSyncChannel() : undefined;
    const stopExec = this.execHost && execChannel ? startExecHost(this.execHost, execChannel) : null;
    const stopServers = () => {
      stopVfs();
      stopExec?.();
    };

    // A worker that errors is in an unknown state → discard it (don't reuse).
    let broken = false;
    // Ports this worker registered in the MAIN registry (P14d) — torn down on exit.
    const registeredPorts = new Set<number>();
    // onMessage/onError REPLACE the previous task's handlers (single-handler
    // inline worker), so reusing a pooled realm never stacks listeners.
    worker.onMessage((raw) => {
      const msg = raw as WorkerToMain;
      switch (msg.type) {
        case "ready":
          worker.postMessage({ type: "start", config });
          return;
        // CROSS-THREAD SERVER (P14d): mirror the worker's server into the main
        // registry / tear it down; stream replies back into pending dispatches.
        case "server-listening":
          this.registerRemoteServer(worker, msg.port, registeredPorts);
          return;
        case "server-closed":
          this.unregisterRemoteServer(msg.port, registeredPorts);
          return;
        case "http-head":
        case "http-chunk":
        case "http-end":
        case "http-error":
          this.handleHttpReply(msg);
          return;
        default:
          handle.handleMessage(msg as Parameters<ProcessHandle["handleMessage"]>[0]);
      }
    });
    worker.onError((err) => {
      broken = true;
      handle.handleMessage({ type: "stderr", data: String(err.stack ?? err.message) });
      handle.handleMessage({ type: "exit", code: 1 });
    });

    handle.attach(worker, stopServers);
    // On exit, return the realm to the pool for reuse — unless it was killed or
    // errored (then discard + terminate, since its state is unknown).
    handle.once("exit", () => {
      // Tear down any servers this worker exposed (the worker may exit without a
      // clean close), so the main registry doesn't keep dead remote proxies.
      for (const p of registeredPorts) this.serverRegistry?.close(p);
      registeredPorts.clear();
      if (broken || handle.killed) this.pool.discard(worker);
      else this.pool.release(worker);
      this.finishProcess(handle.pid, handle.exitCode ?? 0);
    });

    // Hand the worker its channels; it replies "ready", then we send "start".
    worker.postMessage({ __fpInit: { vfsChannel, execChannel } });
  }

  // --- cross-thread server bridge (P14d) ---------------------------------

  // A worker announced a listening HTTP server: register a proxy in the MAIN
  // registry whose dispatch forwards across the worker boundary. Registering
  // fires the main registry's onListen hook → onServerReady → the SW preview can
  // reach it, identically to an in-process server.
  private registerRemoteServer(worker: InlineWorkerHandle, port: number, registeredPorts: Set<number>): void {
    if (!this.serverRegistry) return; // no main registry wired → nothing to expose into
    try {
      this.serverRegistry.listenHttp(port, { dispatch: (req) => this.dispatchToWorker(worker, port, req) });
      registeredPorts.add(port);
    } catch {
      // EADDRINUSE on the main registry (port already taken) — leave the existing
      // owner in place; this worker's server just isn't previewable on that port.
    }
  }

  private unregisterRemoteServer(port: number, registeredPorts: Set<number>): void {
    if (registeredPorts.delete(port)) this.serverRegistry?.close(port);
  }

  // Forward one request into the worker's server and rebuild its streamed reply
  // (head → chunk* → end) as a VirtualResponse whose body streams as chunks land.
  private dispatchToWorker(worker: InlineWorkerHandle, port: number, req: VirtualRequest): Promise<VirtualResponse> {
    return new Promise<VirtualResponse>((resolve, reject) => {
      const reqId = this.nextReqId++;
      let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
      let headed = false;
      const stream = new ReadableStream<Uint8Array>({ start: (c) => (controller = c) });
      this.httpPending.set(reqId, {
        onHead: (res) => {
          headed = true;
          resolve({ ...res, body: stream });
        },
        onChunk: (chunk) => controller?.enqueue(chunk),
        onEnd: () => controller?.close(),
        onError: (message) => {
          // Before head → reject the dispatch (ECONNREFUSED-style); after head →
          // error the in-flight body stream.
          if (headed) controller?.error(new Error(message));
          else reject(new Error(message));
        },
      });
      worker.postMessage({ type: "http-request", reqId, port, req });
    });
  }

  private handleHttpReply(msg: Extract<WorkerToMain, { type: "http-head" | "http-chunk" | "http-end" | "http-error" }>): void {
    const entry = this.httpPending.get(msg.reqId);
    if (!entry) return;
    if (msg.type === "http-head") entry.onHead(msg.res);
    else if (msg.type === "http-chunk") entry.onChunk(msg.chunk);
    else if (msg.type === "http-end") {
      this.httpPending.delete(msg.reqId);
      entry.onEnd();
    } else {
      this.httpPending.delete(msg.reqId);
      entry.onError(msg.message);
    }
  }

  // Remove from the table + fire lifecycle once (idempotent per pid).
  private finishProcess(pid: number, code: number): void {
    if (!this.processes.has(pid)) return;
    this.processes.delete(pid);
    this.notifyExit(pid, code);
  }

  /** Currently-running process handles. */
  list(): ProcessHandle[] {
    return [...this.processes.values()];
  }

  /** Kill every running process AND terminate the warm pool's idle realms (used
   *  on teardown / org suspend). Killing a process discards its realm; this then
   *  drops the parked-idle realms so no worker leaks past teardown. */
  killAll(): void {
    for (const handle of this.processes.values()) handle.kill();
    this.pool.destroy();
  }
}

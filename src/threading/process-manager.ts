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
import type { SpawnConfig } from "./worker-protocol";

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

  constructor(
    private vol: MemoryVolume,
    private createEngineWorker: EngineWorkerFactory,
    opts: { maxConcurrent?: number } = {},
  ) {
    this.pool = new WorkerPool(opts.maxConcurrent ?? 8);
  }

  /** Wire the async shell that serves spawned workers' tier-2 `execSync`. Set
   *  by the engine once its shell exists (the shell is built after the manager). */
  setExecHost(shell: AsyncExecShell): void {
    this.execHost = shell;
  }

  /** Spawn `command args` as a process. Returns the handle synchronously; the
   *  worker boots asynchronously (pool-gated) and events fire once it's up. */
  spawn(command: string, args: string[] = [], opts: SpawnOptions = {}): ProcessHandle {
    const pid = this.nextPid++;
    const handle = new ProcessHandle(pid);
    this.processes.set(pid, handle);
    handle.once("exit", () => {
      this.processes.delete(pid);
      this.pool.release();
    });

    const config: SpawnConfig = {
      command,
      args,
      cwd: opts.cwd ?? "/",
      env: opts.env ?? {},
    };

    // Gate on the pool, then boot the worker + VFS bridge.
    void this.pool.acquire().then(() => {
      if (handle.state === "exited") {
        // Killed before it got a slot — give the slot back.
        this.pool.release();
        return;
      }
      this.boot(handle, config);
    });

    return handle;
  }

  private boot(handle: ProcessHandle, config: SpawnConfig): void {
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

    const worker = this.createEngineWorker();
    worker.onMessage((raw) => {
      const msg = raw as { type: string };
      if (msg.type === "ready") {
        worker.postMessage({ type: "start", config });
        return;
      }
      handle.handleMessage(msg as Parameters<ProcessHandle["handleMessage"]>[0]);
    });
    worker.onError((err) => {
      handle.handleMessage({ type: "stderr", data: String(err.stack ?? err.message) });
      handle.handleMessage({ type: "exit", code: 1 });
    });

    handle.attach(worker, stopServers);
    // Hand the worker its channels; it replies "ready", then we send "start".
    worker.postMessage({ __fpInit: { vfsChannel, execChannel } });
  }

  /** Currently-running process handles. */
  list(): ProcessHandle[] {
    return [...this.processes.values()];
  }

  /** Kill every running process (used on teardown / org suspend). */
  killAll(): void {
    for (const handle of this.processes.values()) handle.kill();
  }
}

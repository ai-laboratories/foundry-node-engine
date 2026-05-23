/**
 * worker-pool — a WARM, reusing pool of process-worker realms.
 * ============================================================
 *
 * Booting a Web Worker / `worker_threads.Worker` is the dominant cost of
 * spawning a process: creating the realm and evaluating the bundled engine
 * source measures ~30 ms. Spawn-per-call paid that every time. This pool keeps
 * **booted-but-idle worker realms** and hands them out, so a warm spawn skips
 * the realm boot entirely. It also caps concurrency (the old gate's job) — at
 * most `max` realms exist at once.
 *
 * Reuse is safe because each task re-inits the worker from scratch: every
 * `spawn` posts a fresh `__fpInit` (new VFS/exec channels) and the engine worker
 * builds a brand-new `ScriptEngine` per `start` — so no engine state (module
 * cache, server registry, process, globals) crosses tasks. A worker is returned
 * to the pool ONLY after its process exits cleanly; a killed or errored worker
 * is **discarded** (terminated), never reused, because its realm may be in an
 * unknown state.
 *
 * Scope note: this pools the `spawn()` PROCESS path. napi-rs async threads are
 * deliberately NOT pooled — emnapi spawns a fixed batch of LONG-LIVED threads
 * (they loop in WASM and never exit), so they don't re-pay boot per task, and
 * capping them in a bounded pool would deadlock that batch.
 */

import type { InlineWorkerHandle } from "./inline-worker";

export class WorkerPool {
  // Booted realms not currently running a task (ready to re-init + reuse).
  private idle: InlineWorkerHandle[] = [];
  // Realms currently running a task.
  private busy = new Set<InlineWorkerHandle>();
  // Callers waiting for a realm because we're at `max`.
  private waiters: Array<(worker: InlineWorkerHandle) => void> = [];

  constructor(
    private readonly factory: () => InlineWorkerHandle,
    private readonly max = 8,
  ) {}

  /** Get a worker realm: reuse an idle one, boot a new one (under `max`), or
   *  queue until a slot frees. The returned realm is marked busy. */
  async acquire(): Promise<InlineWorkerHandle> {
    const reused = this.idle.pop();
    if (reused) {
      this.busy.add(reused);
      return reused;
    }
    if (this.busy.size < this.max) {
      const fresh = this.factory();
      this.busy.add(fresh);
      return fresh;
    }
    return new Promise<InlineWorkerHandle>((resolve) => {
      this.waiters.push((worker) => {
        this.busy.add(worker);
        resolve(worker);
      });
    });
  }

  /** Return a CLEAN (exited, re-init-ready) worker to the pool. If someone is
   *  waiting, hand it straight over; else park it idle. */
  release(worker: InlineWorkerHandle): void {
    this.busy.delete(worker);
    const waiter = this.waiters.shift();
    if (waiter) waiter(worker);
    else this.idle.push(worker);
  }

  /** Drop a killed/errored worker (terminate it). A waiter gets a fresh realm
   *  so the slot isn't lost. */
  discard(worker: InlineWorkerHandle): void {
    this.busy.delete(worker);
    void worker.terminate();
    const waiter = this.waiters.shift();
    if (waiter) waiter(this.factory());
  }

  /** Pre-boot up to `n` idle realms (bounded by `max`), so the first spawns are
   *  instant. Returns once they're constructed. */
  prewarm(n: number): void {
    const target = Math.min(n, this.max);
    while (this.idle.length + this.busy.size < target) this.idle.push(this.factory());
  }

  /** Terminate every realm (idle + busy). Used on engine teardown. */
  destroy(): void {
    for (const worker of [...this.idle, ...this.busy]) void worker.terminate();
    this.idle = [];
    this.busy.clear();
    this.waiters = [];
  }

  /** Total realms (idle + busy). */
  get size(): number {
    return this.idle.length + this.busy.size;
  }
  /** Realms parked idle (warm, reusable). */
  get idleCount(): number {
    return this.idle.length;
  }
  /** Realms currently running a task. */
  get busyCount(): number {
    return this.busy.size;
  }
  /** Callers queued for a slot. */
  get queued(): number {
    return this.waiters.length;
  }
}

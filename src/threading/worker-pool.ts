/**
 * worker-pool — bound the number of concurrent process workers.
 * =============================================================
 *
 * Spinning up an unbounded number of Web Workers exhausts memory on weak
 * devices. The pool caps concurrency: `acquire()` resolves when a slot is free
 * (queuing if all are busy), `release()` frees one and admits the next waiter.
 * It does NOT pool/reuse worker instances (that would leak engine state between
 * processes) — it only gates how many run at once.
 */

export class WorkerPool {
  private active = 0;
  private waiters: Array<() => void> = [];

  constructor(private readonly max = 8) {}

  /** Wait for a free slot, then mark it taken. */
  async acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
    this.active++;
  }

  /** Free a slot and admit the next queued waiter. */
  release(): void {
    this.active--;
    const next = this.waiters.shift();
    if (next) next();
  }

  /** Number of slots currently in use. */
  get size(): number {
    return this.active;
  }
  /** Number of callers waiting for a slot. */
  get queued(): number {
    return this.waiters.length;
  }
}

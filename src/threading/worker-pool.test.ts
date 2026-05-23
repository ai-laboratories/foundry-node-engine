/**
 * WorkerPool tests — the WARM, reusing pool (threading enhancement #1).
 * ====================================================================
 *
 * Asserts: concurrency cap + FIFO queueing (the old gate's contract), PLUS the
 * new reuse behaviour — an idle realm is handed back out instead of booting a
 * fresh one (the latency win), killed realms are discarded + terminated, and
 * prewarm/destroy manage the realm set.
 */
import { describe, it, expect } from "vitest";
import { WorkerPool } from "@/threading/worker-pool";
import type { InlineWorkerHandle } from "@/threading/inline-worker";

// A fake worker realm: tracks how many were created + which were terminated, so
// we can prove reuse (no new realm) vs discard (terminated + replaced).
function fakeFactory() {
  let created = 0;
  const terminated = new Set<number>();
  const factory = (): InlineWorkerHandle => {
    const id = created++;
    return {
      id,
      postMessage: () => {},
      onMessage: () => {},
      onError: () => {},
      onExit: () => {},
      terminate: () => {
        terminated.add(id);
        return Promise.resolve();
      },
    } as InlineWorkerHandle & { id: number };
  };
  return { factory, get created() { return created; }, terminated };
}
const idOf = (w: InlineWorkerHandle) => (w as InlineWorkerHandle & { id: number }).id;

describe("WorkerPool (warm, reusing)", () => {
  it("grants up to max immediately, queues the rest, release admits the waiter", async () => {
    const f = fakeFactory();
    const pool = new WorkerPool(f.factory, 2);
    const a = await pool.acquire();
    await pool.acquire();
    expect(pool.busyCount).toBe(2);
    let third: InlineWorkerHandle | null = null;
    const p = pool.acquire().then((w) => (third = w));
    await Promise.resolve();
    expect(third).toBeNull(); // queued, not granted
    expect(pool.queued).toBe(1);
    pool.release(a); // frees a slot → admits the waiter (hands it `a`'s realm)
    await p;
    expect(third).not.toBeNull();
  });

  it("REUSES an idle realm instead of booting a new one (the latency win)", async () => {
    const f = fakeFactory();
    const pool = new WorkerPool(f.factory, 4);
    const w1 = await pool.acquire();
    expect(f.created).toBe(1);
    pool.release(w1); // clean exit → parked idle
    expect(pool.idleCount).toBe(1);
    const w2 = await pool.acquire();
    expect(idOf(w2)).toBe(idOf(w1)); // SAME realm reused
    expect(f.created).toBe(1); // no new realm booted
  });

  it("discard terminates the realm and replaces it for a waiter", async () => {
    const f = fakeFactory();
    const pool = new WorkerPool(f.factory, 1);
    const w1 = await pool.acquire(); // realm #0, at max
    const p = pool.acquire(); // queued
    pool.discard(w1); // killed → terminate #0, waiter gets a fresh realm
    const w2 = await p;
    expect(f.terminated.has(idOf(w1))).toBe(true); // #0 terminated
    expect(idOf(w2)).not.toBe(idOf(w1)); // a fresh realm, not the killed one
  });

  it("preserves FIFO order of waiters", async () => {
    const f = fakeFactory();
    const pool = new WorkerPool(f.factory, 1);
    const w = await pool.acquire();
    const order: number[] = [];
    const a = pool.acquire().then(() => order.push(1));
    const b = pool.acquire().then(() => order.push(2));
    pool.release(w);
    await a;
    pool.release(w);
    await b;
    expect(order).toEqual([1, 2]);
  });

  it("prewarm pre-boots idle realms (bounded by max); destroy terminates all", async () => {
    const f = fakeFactory();
    const pool = new WorkerPool(f.factory, 3);
    pool.prewarm(5); // capped at max=3
    expect(pool.idleCount).toBe(3);
    expect(f.created).toBe(3);
    pool.destroy();
    expect(pool.size).toBe(0);
    expect(f.terminated.size).toBe(3); // all idle realms terminated
  });
});

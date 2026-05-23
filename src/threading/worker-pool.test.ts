/**
 * WorkerPool tests (P5). Asserts the concurrency cap: slots granted up to max,
 * further acquires queue, and release admits the next waiter in order.
 */
import { describe, it, expect } from "vitest";
import { WorkerPool } from "@/threading/worker-pool";

describe("WorkerPool", () => {
  it("grants up to max immediately, queues the rest", async () => {
    const pool = new WorkerPool(2);
    await pool.acquire();
    await pool.acquire();
    expect(pool.size).toBe(2);
    let third = false;
    const p = pool.acquire().then(() => (third = true));
    await Promise.resolve();
    expect(third).toBe(false); // queued, not granted
    expect(pool.queued).toBe(1);
    pool.release(); // frees a slot → admits the waiter
    await p;
    expect(third).toBe(true);
  });

  it("preserves FIFO order of waiters", async () => {
    const pool = new WorkerPool(1);
    await pool.acquire();
    const order: number[] = [];
    const a = pool.acquire().then(() => order.push(1));
    const b = pool.acquire().then(() => order.push(2));
    pool.release();
    await a;
    pool.release();
    await b;
    expect(order).toEqual([1, 2]);
  });
});

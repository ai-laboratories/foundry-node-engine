/**
 * timers — keep-alive accounting.
 * ===============================
 *
 * Regression test for the bug where a spawned `node` process whose work is
 * timer-driven exited before its first timer fired: the browser's ambient
 * timers don't ref the process, so `process._activeHandles()` stayed 0 and the
 * engine-worker exited immediately. `createTimers(process)` fixes it by reffing
 * the process while a timer is pending. These tests assert that accounting
 * directly against the real `process` keep-alive (`_ref`/`_unref`/`_onIdle`).
 */
import { describe, it, expect, vi } from "vitest";
import { createProcess } from "@/polyfills/process";
import { createTimers } from "@/polyfills/timers";
import { waitFor } from "@/testing/wait-for";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe("timers keep-alive", () => {
  it("a pending setTimeout keeps the process alive, then releases when it fires", async () => {
    const proc = createProcess({ cwd: "/", env: {} });
    const timers = createTimers(proc);
    const fn = vi.fn();

    timers.setTimeout(fn, 5);
    expect(proc._activeHandles()).toBe(1); // pending → process held alive

    // Wait for the timer to actually fire (deterministic) rather than guessing a
    // fixed delay — a starved event loop under load can take far longer than 20ms.
    await waitFor(() => fn.mock.calls.length === 1);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(proc._activeHandles()).toBe(0); // fired → released
  });

  it("setInterval stays refed until cleared", async () => {
    const proc = createProcess({ cwd: "/", env: {} });
    const timers = createTimers(proc);
    const fn = vi.fn();

    const h = timers.setInterval(fn, 5);
    expect(proc._activeHandles()).toBe(1);
    await waitFor(() => fn.mock.calls.length > 1); // fired repeatedly (deterministic)
    expect(proc._activeHandles()).toBe(1); // STILL held (no end without clear)

    timers.clearInterval(h);
    expect(proc._activeHandles()).toBe(0); // cleared → released
  });

  it("clearTimeout releases the hold and cancels the callback", async () => {
    const proc = createProcess({ cwd: "/", env: {} });
    const timers = createTimers(proc);
    const fn = vi.fn();

    const h = timers.setTimeout(fn, 5);
    timers.clearTimeout(h);
    expect(proc._activeHandles()).toBe(0);
    await tick(20);
    expect(fn).not.toHaveBeenCalled();
  });

  it("`.unref()` releases the hold WITHOUT cancelling the timer; `.ref()` re-acquires", async () => {
    const proc = createProcess({ cwd: "/", env: {} });
    const timers = createTimers(proc);
    const fn = vi.fn();

    const h = timers.setInterval(fn, 5);
    h.unref();
    expect(proc._activeHandles()).toBe(0); // not keeping the process alive…
    await waitFor(() => fn.mock.calls.length > 0); // …but still firing

    h.ref();
    expect(proc._activeHandles()).toBe(1); // re-acquired
    timers.clearInterval(h);
    expect(proc._activeHandles()).toBe(0);
  });

  it("a recursive setTimeout chain never momentarily drops to 0 (no premature idle/exit)", async () => {
    const proc = createProcess({ cwd: "/", env: {} });
    const timers = createTimers(proc);

    // `_onIdle` fires when the count returns to 0 after being positive — the
    // signal the engine-worker uses to exit. It must NOT fire mid-chain.
    let idleFiredEarly = false;
    let n = 0;
    const loop = () => {
      n += 1;
      if (n < 4) timers.setTimeout(loop, 3); // schedule the next BEFORE this returns
    };
    timers.setTimeout(loop, 3);
    // Register the idle watcher the way the worker does (count is currently 1).
    proc._onIdle(() => (idleFiredEarly = n < 4));

    // Wait for the chain to complete + settle to 0 (deterministic), not a fixed
    // 40ms that a loaded event loop could overrun.
    await waitFor(() => n === 4 && proc._activeHandles() === 0);
    expect(n).toBe(4);
    expect(idleFiredEarly).toBe(false); // count stayed ≥1 across every hand-off
    expect(proc._activeHandles()).toBe(0); // …and settled to 0 only at the end
  });

  it("awaited promises.setTimeout holds the process for its duration", async () => {
    const proc = createProcess({ cwd: "/", env: {} });
    const timers = createTimers(proc);

    const p = timers.promises.setTimeout(10, "done");
    expect(proc._activeHandles()).toBe(1); // held while awaiting
    expect(await p).toBe("done");
    expect(proc._activeHandles()).toBe(0); // released on resolve
  });
});

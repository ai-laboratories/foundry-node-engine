/**
 * P7c tests — perf_hooks / async_hooks / vm / worker_threads.
 */
import { describe, it, expect } from "vitest";
import perf_hooks from "@/polyfills/perf_hooks";
import { AsyncLocalStorage } from "@/polyfills/async_hooks";
import vm from "@/polyfills/vm";
import { createWorkerThreads } from "@/polyfills/worker_threads";
import { MemoryVolume } from "@/memory-volume";

describe("perf_hooks", () => {
  it("performance.now is monotonic-ish + monitorEventLoopDelay shape", () => {
    expect(typeof perf_hooks.performance.now()).toBe("number");
    const h = perf_hooks.monitorEventLoopDelay();
    h.enable();
    expect(h.percentile(99)).toBe(0);
  });
});

describe("AsyncLocalStorage", () => {
  it("getStore returns the active store within run()", () => {
    const als = new AsyncLocalStorage<{ reqId: string }>();
    expect(als.getStore()).toBeUndefined();
    const seen = als.run({ reqId: "abc" }, () => {
      return als.getStore()?.reqId;
    });
    expect(seen).toBe("abc");
    expect(als.getStore()).toBeUndefined(); // restored after run
  });
  it("nested run() restores the parent store", () => {
    const als = new AsyncLocalStorage<number>();
    const order: (number | undefined)[] = [];
    als.run(1, () => {
      order.push(als.getStore());
      als.run(2, () => order.push(als.getStore()));
      order.push(als.getStore());
    });
    expect(order).toEqual([1, 2, 1]);
  });
  it("enterWith + exit", () => {
    const als = new AsyncLocalStorage<string>();
    als.enterWith("x");
    expect(als.getStore()).toBe("x");
    const inExit = als.exit(() => als.getStore());
    expect(inExit).toBeUndefined();
  });
});

describe("vm", () => {
  it("runInNewContext evaluates with a sandbox + returns completion value", () => {
    expect(vm.runInNewContext("a + b", { a: 2, b: 3 })).toBe(5);
  });
  it("runInThisContext (global scope)", () => {
    expect(vm.runInThisContext("1 + 2")).toBe(3);
  });
  it("compileFunction binds params", () => {
    const fn = vm.compileFunction("return x * 2", ["x"]);
    expect(fn(21)).toBe(42);
  });
  it("Script is reusable across contexts", () => {
    const s = new vm.Script("n * n");
    expect(s.runInNewContext({ n: 4 })).toBe(16);
    expect(s.runInNewContext({ n: 5 })).toBe(25);
  });
  it("createContext + isContext", () => {
    const ctx = vm.createContext({ y: 10 });
    expect(vm.isContext(ctx)).toBe(true);
    expect(vm.runInContext("y + 1", ctx)).toBe(11);
  });
});

describe("worker_threads (engine-specific)", () => {
  it("main-thread side reports isMainThread/threadId; Worker without a factory throws loud (CR7)", () => {
    const wt = createWorkerThreads({ vol: new MemoryVolume(), getCwd: () => "/", getEnv: () => ({}) });
    expect(wt.isMainThread).toBe(true);
    expect(wt.threadId).toBe(0);
    expect(wt.parentPort).toBeNull();
    // No workerThreadFactory wired ⇒ Worker construction fails loudly.
    expect(() => new wt.Worker("mod.js")).toThrow(/no worker factory/);
  });
});

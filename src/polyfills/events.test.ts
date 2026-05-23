/**
 * EventEmitter tests (P3). Asserts the documented Node behaviour: on/once/off,
 * prepend ordering, emit return + args, listener introspection, the
 * newListener/removeListener meta-events, the unhandled-'error' throw, the
 * max-listeners warning, and the static once/on helpers.
 */
import { describe, it, expect, vi } from "vitest";
import EventEmitter, { once } from "@/polyfills/events";

describe("EventEmitter basics", () => {
  it("on + emit passes args and returns true when handled", () => {
    const e = new EventEmitter();
    const fn = vi.fn();
    e.on("data", fn);
    expect(e.emit("data", 1, 2)).toBe(true);
    expect(fn).toHaveBeenCalledWith(1, 2);
    expect(e.emit("other")).toBe(false);
  });

  it("once fires only one time", () => {
    const e = new EventEmitter();
    const fn = vi.fn();
    e.once("x", fn);
    e.emit("x");
    e.emit("x");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("off / removeListener removes (incl. the original behind a once-wrapper)", () => {
    const e = new EventEmitter();
    const fn = vi.fn();
    e.once("y", fn);
    e.off("y", fn);
    e.emit("y");
    expect(fn).not.toHaveBeenCalled();
  });

  it("prependListener runs before existing listeners", () => {
    const e = new EventEmitter();
    const order: number[] = [];
    e.on("z", () => order.push(1));
    e.prependListener("z", () => order.push(0));
    e.emit("z");
    expect(order).toEqual([0, 1]);
  });
});

describe("introspection", () => {
  it("listeners / rawListeners / listenerCount / eventNames", () => {
    const e = new EventEmitter();
    const a = () => {};
    e.on("e", a);
    e.once("e", () => {});
    expect(e.listenerCount("e")).toBe(2);
    expect(e.listeners("e")[0]).toBe(a);
    expect(e.rawListeners("e").length).toBe(2);
    expect(e.eventNames()).toContain("e");
  });
});

describe("meta-events + error rule", () => {
  it("emits newListener before adding and removeListener after removing", () => {
    const e = new EventEmitter();
    const seen: string[] = [];
    e.on("newListener", (ev) => seen.push("new:" + String(ev)));
    e.on("removeListener", (ev) => seen.push("rm:" + String(ev)));
    const fn = () => {};
    e.on("data", fn);
    e.removeListener("data", fn);
    // Filter to the 'data' event — registering the removeListener handler
    // itself also fires newListener (correct Node behaviour).
    expect(seen.filter((s) => s.endsWith("data"))).toEqual(["new:data", "rm:data"]);
  });

  it("unhandled 'error' throws the error object", () => {
    const e = new EventEmitter();
    expect(() => e.emit("error", new Error("boom"))).toThrow("boom");
  });

  it("warns past maxListeners without throwing", () => {
    const e = new EventEmitter();
    e.setMaxListeners(1);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    e.on("a", () => {});
    e.on("a", () => {});
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("static helpers", () => {
  it("once() resolves with the emitted args", async () => {
    const e = new EventEmitter();
    queueMicrotask(() => e.emit("ready", 42));
    const [val] = await once(e, "ready");
    expect(val).toBe(42);
  });

  it("once() rejects if error fires first", async () => {
    const e = new EventEmitter();
    queueMicrotask(() => e.emit("error", new Error("nope")));
    await expect(once(e, "ready")).rejects.toThrow("nope");
  });

  it("static on() yields successive emissions", async () => {
    const e = new EventEmitter();
    const it = EventEmitter.on(e, "tick");
    e.emit("tick", 1);
    e.emit("tick", 2);
    expect((await it.next()).value).toEqual([1]);
    expect((await it.next()).value).toEqual([2]);
  });
});

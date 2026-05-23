/**
 * util tests (P3d). Asserts promisify/callbackify round-trips, inherits,
 * inspect (primitives/objects/arrays/Map/circular/depth), format placeholders,
 * types guards, deprecate-warns-once, and isDeepStrictEqual.
 */
import { describe, it, expect, vi } from "vitest";
import * as util from "@/polyfills/util";

describe("promisify / callbackify", () => {
  it("promisify resolves the callback value", async () => {
    const fn = (a: number, cb: (e: unknown, v: number) => void) => cb(null, a * 2);
    expect(await util.promisify(fn as never)(21)).toBe(42);
  });
  it("promisify rejects on error", async () => {
    const fn = (cb: (e: unknown) => void) => cb(new Error("bad"));
    await expect(util.promisify(fn as never)()).rejects.toThrow("bad");
  });
  it("callbackify bridges a promise back to a callback", async () => {
    const fn = async (x: number) => x + 1;
    const value = await new Promise((res) => util.callbackify(fn as never)(9, (_e: unknown, v: unknown) => res(v)));
    expect(value).toBe(10);
  });
});

describe("inherits", () => {
  it("links prototype chains", () => {
    function Animal(this: Record<string, unknown>) {}
    Animal.prototype.legs = 4;
    function Dog(this: Record<string, unknown>) {}
    util.inherits(Dog as never, Animal as never);
    expect((new (Dog as unknown as new () => { legs: number })()).legs).toBe(4);
    expect((Dog as unknown as { super_: unknown }).super_).toBe(Animal);
  });
});

describe("inspect", () => {
  it("formats primitives, arrays, nested objects", () => {
    expect(util.inspect(42)).toBe("42");
    expect(util.inspect("hi")).toBe("'hi'");
    expect(util.inspect([1, 2])).toBe("[ 1, 2 ]");
    expect(util.inspect({ a: 1, b: "x" })).toBe("{ a: 1, b: 'x' }");
  });
  it("handles Map/Set, depth limit, and circular refs", () => {
    expect(util.inspect(new Map([["k", 1]]))).toContain("Map(1)");
    expect(util.inspect(new Set([1, 2]))).toContain("Set(2)");
    const deep = { a: { b: { c: { d: 1 } } } };
    expect(util.inspect(deep, { depth: 1 })).toContain("[Object]");
    const circ: Record<string, unknown> = {};
    circ.self = circ;
    expect(util.inspect(circ)).toContain("[Circular");
  });
});

describe("format", () => {
  it("substitutes placeholders + appends extras", () => {
    expect(util.format("%s is %d", "x", 5)).toBe("x is 5");
    expect(util.format("%j", { a: 1 })).toBe('{"a":1}');
    expect(util.format("100%% sure")).toBe("100% sure");
    expect(util.format("a", "b", "c")).toBe("a b c");
  });
});

describe("types + deprecate + isDeepStrictEqual", () => {
  it("type guards", () => {
    expect(util.types.isDate(new Date())).toBe(true);
    expect(util.types.isPromise(Promise.resolve())).toBe(true);
    expect(util.types.isUint8Array(new Uint8Array())).toBe(true);
    expect(util.types.isRegExp(/x/)).toBe(true);
  });
  it("deprecate warns once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = util.deprecate(() => 1, "old");
    f();
    f();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
  it("isDeepStrictEqual", () => {
    expect(util.isDeepStrictEqual({ a: [1, 2] }, { a: [1, 2] })).toBe(true);
    expect(util.isDeepStrictEqual({ a: 1 }, { a: "1" })).toBe(false);
  });
});

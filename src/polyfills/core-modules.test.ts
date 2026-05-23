/**
 * P3e tests — process / os / constants / timers / querystring / url / punycode
 * / assert. Each asserts the Node-documented behaviour these expose.
 */
import { describe, it, expect, vi } from "vitest";
import { createProcess } from "@/polyfills/process";
import * as os from "@/polyfills/os";
import constants from "@/polyfills/constants";
import { createTimers } from "@/polyfills/timers";
import * as qs from "@/polyfills/querystring";
import * as url from "@/polyfills/url";
import punycode from "@/polyfills/punycode";
import assert, { AssertionError } from "@/polyfills/assert";

describe("process", () => {
  it("exposes metadata, cwd/chdir, env, and stdout sink", () => {
    const out: string[] = [];
    const p = createProcess({ cwd: "/app", env: { FOO: "bar" }, onStdout: (t) => out.push(t) });
    expect(p.cwd()).toBe("/app");
    expect(p.env.FOO).toBe("bar");
    expect(p.platform).toBe("linux");
    p.chdir("/other");
    expect(p.cwd()).toBe("/other");
    p.stdout.write("hello");
    return new Promise<void>((res) => setTimeout(() => (expect(out).toEqual(["hello"]), res()), 0));
  });
  it("nextTick + hrtime + exit event", async () => {
    const p = createProcess();
    await new Promise<void>((res) => p.nextTick(() => res()));
    const [s, ns] = p.hrtime();
    expect(typeof s).toBe("number");
    expect(typeof ns).toBe("number");
    expect(typeof p.hrtime.bigint()).toBe("bigint");
    const code = await new Promise<number>((res) => {
      p.on("exit", (c) => res(c as number));
      p.exit(3);
    });
    expect(code).toBe(3);
  });
});

describe("os + constants", () => {
  it("os reports a virtual linux box", () => {
    expect(os.platform()).toBe("linux");
    expect(os.EOL).toBe("\n");
    expect(os.tmpdir()).toBe("/tmp");
    expect(os.cpus().length).toBeGreaterThan(0);
    expect(os.endianness()).toBe("LE");
  });
  it("constants carry fs open flags", () => {
    expect(constants.O_RDONLY).toBe(0);
    expect(constants.O_CREAT).toBe(64);
    expect(constants.F_OK).toBe(0);
  });
});

describe("timers", () => {
  // A no-op keep-alive — keep-alive accounting is covered in timers.test.ts.
  const timers = createTimers({ _ref: () => {}, _unref: () => {} });
  it("setTimeout/clearTimeout via wrapped handle", async () => {
    const fn = vi.fn();
    const h = timers.setTimeout(fn, 1);
    timers.clearTimeout(h);
    await new Promise((r) => setTimeout(r, 5));
    expect(fn).not.toHaveBeenCalled();
  });
  it("setImmediate runs; promises.setTimeout resolves", async () => {
    await new Promise<void>((res) => timers.setImmediate(() => res()));
    expect(await timers.promises.setTimeout(1, "v")).toBe("v");
  });
});

describe("querystring", () => {
  it("parse collapses repeats to arrays; stringify expands them", () => {
    expect(qs.parse("a=1&b=2&a=3")).toEqual({ a: ["1", "3"], b: "2" });
    expect(qs.stringify({ a: "1", b: ["x", "y"] })).toBe("a=1&b=x&b=y");
    expect(qs.parse("x=%20")).toEqual({ x: " " });
  });
});

describe("url", () => {
  it("legacy parse + format + resolve", () => {
    const u = url.parse("https://host:8080/p?q=1#h", true);
    expect(u.hostname).toBe("host");
    expect(u.port).toBe("8080");
    expect(u.query).toEqual({ q: "1" });
    expect(url.format({ protocol: "http:", host: "x.com", pathname: "/a" })).toBe("http://x.com/a");
    expect(url.resolve("https://a.com/b/", "c")).toBe("https://a.com/b/c");
  });
  it("file URL helpers round-trip", () => {
    expect(url.fileURLToPath("file:///app/index.js")).toBe("/app/index.js");
    expect(url.pathToFileURL("/app/x.js").href).toBe("file:///app/x.js");
  });
});

describe("punycode", () => {
  it("encode/decode round-trip + IDNA toASCII/toUnicode", () => {
    expect(punycode.decode(punycode.encode("münchen"))).toBe("münchen");
    expect(punycode.toASCII("bücher.de")).toBe("xn--bcher-kva.de");
    expect(punycode.toUnicode("xn--bcher-kva.de")).toBe("bücher.de");
  });
});

describe("assert", () => {
  it("ok/equal/strictEqual/deepStrictEqual", () => {
    expect(() => assert(true)).not.toThrow();
    expect(() => assert(false)).toThrow(AssertionError);
    expect(() => assert.equal(1, "1")).not.toThrow(); // loose
    expect(() => assert.strictEqual(1, "1" as unknown as number)).toThrow();
    expect(() => assert.deepStrictEqual({ a: [1] }, { a: [1] })).not.toThrow();
    expect(() => assert.deepStrictEqual({ a: 1 }, { a: 2 })).toThrow();
  });
  it("throws / rejects / match", async () => {
    expect(() => assert.throws(() => { throw new TypeError("x"); }, TypeError)).not.toThrow();
    expect(() => assert.throws(() => undefined)).toThrow(/Missing expected/);
    await assert.rejects(Promise.reject(new Error("nope")), /nope/);
    expect(() => assert.match("hello", /ell/)).not.toThrow();
  });
});

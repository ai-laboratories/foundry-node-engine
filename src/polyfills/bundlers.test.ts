/**
 * P8c tests — wasm-cache + the esbuild/rollup/lightningcss adapters.
 * esbuild is the bundled (offline) one and is exercised for real; rollup +
 * lightningcss load from a CDN (browser-only), so their shape + pinned
 * versions are asserted (the network load can't run in CI).
 */
import { describe, it, expect, afterAll } from "vitest";
import { WasmCache, globalWasmCache } from "@/helpers/wasm-cache";
import esbuild from "@/polyfills/esbuild";
import rollup from "@/polyfills/rollup";
import lightningcss from "@/polyfills/lightningcss";
import { CDN_ROLLUP_BROWSER, CDN_LIGHTNINGCSS_WASM } from "@/constants/cdn-urls";
import { _disposeTransformWorker } from "@/transformer";

afterAll(async () => {
  await _disposeTransformWorker();
});

// A minimal valid wasm module: "\0asm" + version 1, empty.
const EMPTY_WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

describe("wasm-cache", () => {
  it("compiles + caches by content; identical bytes hit", async () => {
    const cache = new WasmCache();
    expect(cache.get(EMPTY_WASM)).toBeUndefined();
    const mod = await cache.compile(EMPTY_WASM);
    expect(mod).toBeInstanceOf(WebAssembly.Module);
    expect(cache.get(EMPTY_WASM)).toBe(mod); // sync hit after async compile
    expect(cache.size).toBe(1);
    // Re-compiling the same bytes returns the cached instance.
    expect(await cache.compile(EMPTY_WASM)).toBe(mod);
    expect(cache.size).toBe(1);
  });
  it("globalWasmCache is shared", () => {
    expect(globalWasmCache).toBeInstanceOf(WasmCache);
  });
});

describe("esbuild adapter (bundled, real)", () => {
  it("async transform strips TS", async () => {
    const { code } = await esbuild.transform("const x: number = 1; export const y = x;", { loader: "ts", format: "esm" });
    expect(code).not.toContain(": number");
    expect(code).toContain("y");
  });
  it("transformSync (worker) transpiles TS synchronously", () => {
    const { code } = esbuild.transformSync("const n: number = 2; export const m = n;", { loader: "ts", format: "cjs" });
    expect(code).toContain("m");
  });
  it("version exposed", () => {
    expect(esbuild.version).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe("rollup + lightningcss adapters (CDN, browser-only)", () => {
  it("expose the documented shape + pinned versions", () => {
    expect(typeof rollup.rollup).toBe("function");
    expect(rollup.VERSION).toBe("4.44.0");
    expect(typeof lightningcss.transform).toBe("function");
    expect(lightningcss.version).toBe("1.31.1");
  });
  it("pinned CDN URLs carry the pinned versions", () => {
    expect(CDN_ROLLUP_BROWSER).toContain("@rollup/browser@4.44.0");
    expect(CDN_LIGHTNINGCSS_WASM).toContain("lightningcss-wasm@1.31.1");
  });
});

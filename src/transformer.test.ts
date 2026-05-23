/**
 * transformer tests (P2c). Verifies the esbuild-wasm transpile of TS/TSX/JSX
 * to runnable CJS via BOTH paths — async `transform()` and synchronous
 * `transformSync()` (worker + SAB sync-channel). The sync path is the one the
 * CommonJS `require('./x.ts')` depends on.
 */
import { describe, it, expect, afterAll } from "vitest";
import {
  transform,
  transformSync,
  loaderForFile,
  needsTransform,
  _disposeTransformWorker,
} from "@/transformer";

afterAll(async () => {
  await _disposeTransformWorker();
});

// Run produced CJS and return module.exports — proves the output is runnable.
function runCjs(code: string, requireFn: (id: string) => unknown = () => ({})): Record<string, unknown> {
  const module = { exports: {} as Record<string, unknown> };
  new Function("require", "module", "exports", code)(requireFn, module, module.exports);
  return module.exports;
}

describe("loader inference", () => {
  it("maps extensions to loaders", () => {
    expect(loaderForFile("a.ts")).toBe("ts");
    expect(loaderForFile("a.tsx")).toBe("tsx");
    expect(loaderForFile("a.jsx")).toBe("jsx");
    expect(loaderForFile("a.js")).toBe("js");
    expect(needsTransform("a.ts")).toBe(true);
    expect(needsTransform("a.js")).toBe(false);
  });
});

describe("async transform()", () => {
  it("strips TS types and emits CJS", async () => {
    const { code } = await transform("export const add = (a: number, b: number): number => a + b;", {
      loader: "ts",
      format: "cjs",
    });
    const out = runCjs(code);
    expect((out.add as (a: number, b: number) => number)(2, 3)).toBe(5);
  });

  it("transforms TSX/JSX through the automatic jsx-runtime", async () => {
    const { code } = await transform("export const el = <div className='x'>hi</div>;", {
      loader: "tsx",
      format: "cjs",
      jsx: "automatic",
    });
    // automatic runtime requires "react/jsx-runtime" and calls jsx(tag, props).
    const jsxRuntime = { jsx: (tag: string, props: unknown) => ({ tag, props }), jsxs: (tag: string, props: unknown) => ({ tag, props }) };
    const out = runCjs(code, (id) => (id.startsWith("react/jsx") ? jsxRuntime : {}));
    expect((out.el as { tag: string }).tag).toBe("div");
  });

  it("strips TS interfaces/enums (type-only constructs vanish)", async () => {
    const { code } = await transform("interface P { x: number } export const v = 1; type Q = string;", {
      loader: "ts",
    });
    expect(runCjs(code).v).toBe(1);
    expect(code).not.toContain("interface");
  });
});

describe("synchronous transformSync() (worker + SAB)", () => {
  it("transpiles TS synchronously", () => {
    const { code } = transformSync("export const n: number = 41 + 1;", { loader: "ts", format: "cjs" });
    expect(runCjs(code).n).toBe(42);
  });

  it("handles several sync calls in a row", () => {
    expect(runCjs(transformSync("export const a = 1 as number;", { loader: "ts" }).code).a).toBe(1);
    expect(runCjs(transformSync("export const b = 2 as number;", { loader: "ts" }).code).b).toBe(2);
    const tsx = transformSync("export const c = <span>{1 as number}</span>;", { loader: "tsx", jsx: "transform" });
    expect(tsx.code).toContain("createElement");
  });

  it("throws synchronously on a syntax error (worker error propagates)", () => {
    expect(() => transformSync("const = = bad ts", { loader: "ts" })).toThrow();
  });
});

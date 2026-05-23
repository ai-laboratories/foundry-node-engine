/**
 * syntax-transforms tests (P2b). Each ESM→CJS rewrite is asserted by running
 * the converted CJS in a sandbox and checking the resulting `module.exports`
 * + the `require` calls it makes — i.e. behaviour, not exact output strings.
 */
import { describe, it, expect, vi } from "vitest";
import { esmToCjs, isEsModule, hasTopLevelAwait } from "@/syntax-transforms";

// Execute converted CJS with a stub require, returning module.exports. esmToCjs
// emits its generated module-loads as `__fp_require` (the private name the
// engine injects — so a module's own `const require` can't collide), so the
// stub is bound to that name (and `require` too, for completeness).
function runCjs(cjs: string, requireFn: (id: string) => unknown = () => ({})): unknown {
  const module = { exports: {} as Record<string, unknown> };
  const fn = new Function("__fp_require", "require", "module", "exports", "__import_meta", cjs);
  fn(requireFn, requireFn, module, module.exports, { url: "file:///test.js" });
  return module.exports;
}

describe("isEsModule", () => {
  it("detects import/export, ignores plain CJS", () => {
    expect(isEsModule("import x from 'y'")).toBe(true);
    expect(isEsModule("export const a = 1")).toBe(true);
    expect(isEsModule("const x = require('y'); module.exports = {}")).toBe(false);
    expect(isEsModule("const importer = 1")).toBe(false); // word boundary
  });
});

describe("import rewriting", () => {
  it("default import uses __esModule interop", () => {
    const reqs: string[] = [];
    const cjs = esmToCjs("import foo from 'mod'; module.exports = foo;");
    const out = runCjs(cjs, (id) => {
      reqs.push(id);
      return { __esModule: true, default: 42 };
    });
    expect(reqs).toEqual(["mod"]);
    expect(out).toBe(42);
  });

  it("named imports destructure", () => {
    const cjs = esmToCjs("import { a, b as c } from 'mod'; module.exports = [a, c];");
    const out = runCjs(cjs, () => ({ a: 1, b: 2 }));
    expect(out).toEqual([1, 2]);
  });

  it("namespace import binds the whole module", () => {
    const cjs = esmToCjs("import * as ns from 'mod'; module.exports = ns.x;");
    expect(runCjs(cjs, () => ({ x: 9 }))).toBe(9);
  });

  it("bare import just requires", () => {
    const reqs: string[] = [];
    runCjs(esmToCjs("import 'side-effect';"), (id) => (reqs.push(id), {}));
    expect(reqs).toEqual(["side-effect"]);
  });

  it("mixed default + named from one source", () => {
    const cjs = esmToCjs("import def, { named } from 'mod'; module.exports = [def, named];");
    const out = runCjs(cjs, () => ({ __esModule: true, default: "D", named: "N" }));
    expect(out).toEqual(["D", "N"]);
  });
});

describe("export rewriting", () => {
  it("export default expression", () => {
    expect(runCjs(esmToCjs("export default 123;"))).toBe(123);
  });

  it("export default named function keeps the decl", () => {
    const out = runCjs(esmToCjs("export default function add(a,b){return a+b;}")) as (a: number, b: number) => number;
    expect(out(2, 3)).toBe(5);
  });

  it("export const / function (named)", () => {
    const out = runCjs(esmToCjs("export const x = 1; export function f(){return 2;}")) as Record<string, unknown>;
    expect(out.x).toBe(1);
    expect((out.f as () => number)()).toBe(2);
  });

  it("export let is a live binding", () => {
    const out = runCjs(esmToCjs("export let n = 1; n = 5;")) as Record<string, unknown>;
    expect(out.n).toBe(5); // getter reflects the mutated value
  });

  it("export { a, b } list", () => {
    const out = runCjs(esmToCjs("const a = 1, b = 2; export { a, b };")) as Record<string, unknown>;
    expect(out).toEqual({ a: 1, b: 2 });
  });

  it("re-export from another module", () => {
    const out = runCjs(esmToCjs("export { x as y } from 'mod';"), () => ({ x: 7 })) as Record<string, unknown>;
    expect(out.y).toBe(7);
  });

  it("export * from re-exports all", () => {
    const out = runCjs(esmToCjs("export * from 'mod';"), () => ({ a: 1, b: 2 })) as Record<string, unknown>;
    expect(out).toEqual({ a: 1, b: 2 });
  });

  it("mixed default + named keeps both", () => {
    const out = runCjs(esmToCjs("export const a = 1; export default 9;")) as Record<string, unknown>;
    expect(out.a).toBe(1);
    expect(out.default).toBe(9);
  });
});

describe("dynamic import + import.meta", () => {
  it("rewrites import(x) to a promise of require(x)", async () => {
    const cjs = esmToCjs("export const p = import('lazy');");
    const out = runCjs(cjs, () => ({ loaded: true })) as Record<string, unknown>;
    await expect(out.p as Promise<unknown>).resolves.toEqual({ loaded: true });
  });

  it("rewrites import.meta to the injected object", () => {
    const out = runCjs(esmToCjs("export const u = import.meta.url;")) as Record<string, unknown>;
    expect(out.u).toBe("file:///test.js");
  });
});

describe("hasTopLevelAwait", () => {
  it("detects top-level await but not awaits inside async fns", () => {
    expect(hasTopLevelAwait("const x = await fetch('/');")).toBe(true);
    expect(hasTopLevelAwait("for await (const x of gen()) {}")).toBe(true);
    expect(hasTopLevelAwait("async function f(){ await g(); }")).toBe(false);
    expect(hasTopLevelAwait("const x = 1;")).toBe(false);
  });
});

describe("error handling (CR7 — no regex fallback)", () => {
  it("throws on unparseable source", () => {
    expect(() => esmToCjs("const = = =")).toThrow();
  });
});

/**
 * ScriptEngine tests (P2d). Drives real modules off a MemoryVolume: CJS + ESM
 * execution, TS-from-VFS (synchronous require via the worker transformer),
 * the full resolver (relative/extension/index/package main+exports/node_modules
 * walk/scoped pkg), JSON modules, the module cache + circular deps, builtins
 * via the registry, executeCode, and the REPL.
 */
import { describe, it, expect, afterAll } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine, splitBareSpecifier } from "@/script-engine";
import { _disposeTransformWorker } from "@/transformer";

afterAll(async () => {
  await _disposeTransformWorker();
});

function engineWith(files: Record<string, string>): ScriptEngine {
  const vol = new MemoryVolume();
  for (const [p, c] of Object.entries(files)) vol.writeFileSync(p, c);
  return new ScriptEngine(vol, { cwd: "/app" });
}

describe("CommonJS execution", () => {
  it("require + module.exports across relative files", () => {
    const e = engineWith({
      "/app/index.js": "const add = require('./math'); module.exports = add(2,3);",
      "/app/math.js": "module.exports = (a,b) => a + b;",
    });
    expect(e.runFile("/app/index.js")).toBe(5);
  });

  it("resolves extensions, index files, and directory main", () => {
    const e = engineWith({
      "/app/index.js": "module.exports = [require('./a'), require('./dir'), require('./pkg')];",
      "/app/a.js": "module.exports = 'A';",
      "/app/dir/index.js": "module.exports = 'DIR';",
      "/app/pkg/package.json": JSON.stringify({ main: "entry.js" }),
      "/app/pkg/entry.js": "module.exports = 'PKG';",
    });
    expect(e.runFile("/app/index.js")).toEqual(["A", "DIR", "PKG"]);
  });

  it("caches modules (single instance, side effects run once)", () => {
    const e = engineWith({
      "/app/index.js": "require('./c'); require('./c'); module.exports = require('./c').count;",
      "/app/c.js": "globalThis.__n = (globalThis.__n||0)+1; module.exports = { count: globalThis.__n };",
    });
    expect(e.runFile("/app/index.js")).toBe(1); // executed once despite 3 requires
  });

  it("handles circular dependencies (partial exports visible)", () => {
    const e = engineWith({
      "/app/index.js": "module.exports = require('./a');",
      "/app/a.js": "exports.name = 'a'; const b = require('./b'); exports.b = b.name;",
      "/app/b.js": "const a = require('./a'); exports.name = 'b'; exports.aName = a.name;",
    });
    const out = e.runFile("/app/index.js") as Record<string, string>;
    expect(out.name).toBe("a");
    expect(out.b).toBe("b");
  });
});

describe("ES module execution (acorn ESM→CJS)", () => {
  it("import/export between ESM files", () => {
    const e = engineWith({
      "/app/index.js": "import { sum } from './lib.js'; export const total = sum([1,2,3]);",
      "/app/lib.js": "export const sum = (arr) => arr.reduce((a,b)=>a+b,0);",
    });
    expect((e.runFile("/app/index.js") as { total: number }).total).toBe(6);
  });

  it("default + named interop with an __esModule CJS module", () => {
    const e = engineWith({
      "/app/index.js": "import def, { extra } from './m.js'; export const r = def + extra;",
      // __esModule marks an esbuild/babel-style transpiled module: `def` picks
      // up `.default`, named picks up `.extra`.
      "/app/m.js": "Object.defineProperty(exports,'__esModule',{value:true}); exports.default = 10; exports.extra = 5;",
    });
    expect((e.runFile("/app/index.js") as { r: number }).r).toBe(15);
  });
});

describe("TypeScript from the VFS (sync require via transformer)", () => {
  it("requires a .ts module synchronously", () => {
    const e = engineWith({
      "/app/index.ts": "import { greet } from './greet'; export const msg = greet('world');",
      "/app/greet.ts": "export const greet = (name: string): string => `hi ${name}`;",
    });
    expect((e.runFile("/app/index.ts") as { msg: string }).msg).toBe("hi world");
  });
});

describe("JSON modules", () => {
  it("requires .json as parsed data", () => {
    const e = engineWith({
      "/app/index.js": "module.exports = require('./data.json').value;",
      "/app/data.json": JSON.stringify({ value: 42 }),
    });
    expect(e.runFile("/app/index.js")).toBe(42);
  });
});

describe("node_modules resolution", () => {
  it("walks up node_modules and honours package.json exports", () => {
    const e = engineWith({
      "/app/index.js": "module.exports = require('cool-lib');",
      "/app/node_modules/cool-lib/package.json": JSON.stringify({ exports: { ".": "./dist/main.js" } }),
      "/app/node_modules/cool-lib/dist/main.js": "module.exports = 'cool';",
    });
    expect(e.runFile("/app/index.js")).toBe("cool");
  });

  it("resolves a subpath and a scoped package", () => {
    const e = engineWith({
      "/app/index.js": "module.exports = [require('lib/util'), require('@scope/pkg')];",
      "/app/node_modules/lib/util.js": "module.exports = 'util';",
      "/app/node_modules/@scope/pkg/package.json": JSON.stringify({ main: "i.js" }),
      "/app/node_modules/@scope/pkg/i.js": "module.exports = 'scoped';",
    });
    expect(e.runFile("/app/index.js")).toEqual(["util", "scoped"]);
  });

  it("finds packages in a parent node_modules", () => {
    const e = engineWith({
      "/app/nested/deep/index.js": "module.exports = require('shared');",
      "/app/node_modules/shared/index.js": "module.exports = 'shared!';",
    });
    expect(e.runFile("/app/nested/deep/index.js")).toBe("shared!");
  });
});

describe("builtins via the registry", () => {
  it("require('path') returns the registered polyfill", () => {
    const e = engineWith({ "/app/index.js": "const path = require('path'); module.exports = path.join('/a','b');" });
    expect(e.runFile("/app/index.js")).toBe("/a/b");
  });
  it("require('node:path') works via the node: alias", () => {
    const e = engineWith({ "/app/index.js": "module.exports = require('node:path').basename('/x/y.js');" });
    expect(e.runFile("/app/index.js")).toBe("y.js");
  });
});

describe("executeCode + globals", () => {
  it("runs a string and exposes injected globals", () => {
    const vol = new MemoryVolume();
    const e = new ScriptEngine(vol);
    e.setGlobal("Buffer", { from: (s: string) => ({ str: s }) });
    const out = e.executeCode("export const b = Buffer.from('hi');") as { b: { str: string } };
    expect(out.b.str).toBe("hi");
  });

  it("MODULE_NOT_FOUND is loud (no fallback, CR7)", () => {
    const e = engineWith({ "/app/index.js": "require('./does-not-exist');" });
    expect(() => e.runFile("/app/index.js")).toThrow(/Cannot find module/);
  });
});

describe("REPL", () => {
  it("persists declarations and returns expression values", () => {
    const e = new ScriptEngine(new MemoryVolume());
    const repl = e.createREPL();
    expect(repl.eval("const x = 21")).toBeUndefined();
    expect(repl.eval("x * 2")).toBe(42); // x persisted from the previous line
    repl.eval("function double(n){ return n + n }");
    expect(repl.eval("double(5)")).toBe(10);
  });
});

describe("splitBareSpecifier", () => {
  it("splits scoped + unscoped specifiers", () => {
    expect(splitBareSpecifier("lodash")).toEqual({ pkgName: "lodash", subpath: "." });
    expect(splitBareSpecifier("lodash/fp")).toEqual({ pkgName: "lodash", subpath: "fp" });
    expect(splitBareSpecifier("@scope/pkg")).toEqual({ pkgName: "@scope/pkg", subpath: "." });
    expect(splitBareSpecifier("@scope/pkg/sub/x")).toEqual({ pkgName: "@scope/pkg", subpath: "sub/x" });
  });
});

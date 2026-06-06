/**
 * Vite-dev-server prerequisites (P14c) — the engine fixes that let a real Vite 7
 * dev server boot + transform inside FoundryNodeEngine. Each is a general
 * capability (not vite-specific), tested at the engine level.
 *   - `file://` URL specifiers (Vite imports its bundled temp config via a file URL)
 *   - `__esModule` on mixed ESM modules (so `import dflt from 'pkg'` picks .default
 *     — e.g. `@vitejs/plugin-react`)
 *   - `fs.realpathSync.native` (Vite aliases it as `safeRealpathSync`)
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";
import { createFs } from "@/polyfills/fs";
import { esmToCjs } from "@/syntax-transforms";

describe("file:// URL specifiers", () => {
  it("require('file:///app/x.js') resolves to the VFS path", () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/target.js", `module.exports = 'via-file-url';`);
    vol.writeFileSync("/app/main.js", `module.exports = require('file:///app/target.js');`);
    expect(new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/main.js")).toBe("via-file-url");
  });
  it("strips a ?query from a file:// URL", () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/t.js", `module.exports = 42;`);
    vol.writeFileSync("/app/main.js", `module.exports = require('file:///app/t.js?t=123');`);
    expect(new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/main.js")).toBe(42);
  });
});

describe("__esModule interop for default imports of mixed ESM", () => {
  it("a default+named module sets __esModule so consumers get .default", () => {
    // Producer (mixed: default + named) — FNE keeps the `exports` object and
    // must flag it ESM so a default-import picks `.default`, not the namespace.
    const cjs = esmToCjs("export const tag = 'x'; export default function plugin(){ return 'the-plugin'; }");
    const exp = runMixed(cjs);
    expect(exp.__esModule).toBe(true);
    expect(typeof exp.default).toBe("function");
    expect((exp.default as () => string)()).toBe("the-plugin");
  });
  it("end-to-end: `import dflt from './mixed'` yields the default function", () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/mixed.js", `export const v = 1; export default function f(){ return 'fn'; }`);
    vol.writeFileSync("/app/main.js", `import f from './mixed.js'; module.exports = f();`);
    expect(new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/main.js")).toBe("fn");
  });
});

describe("fs.realpathSync.native", () => {
  it("exists and resolves like realpathSync", () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/f.txt", "x");
    const fs = createFs(vol, () => "/app");
    expect(typeof fs.realpathSync.native).toBe("function");
    expect(fs.realpathSync.native("/app/f.txt")).toBe("/app/f.txt");
  });
});

// Run converted CJS with a stub require, returning module.exports (mirrors the
// syntax-transforms test harness — __fp_require is the injected require name).
function runMixed(cjs: string): Record<string, unknown> {
  const module = { exports: {} as Record<string, unknown> };
  const fn = new Function("__fp_require", "__fp_import", "require", "module", "exports", "__import_meta", cjs);
  const req = () => ({});
  const imp = (id: string) => Promise.resolve(req());
  fn(req, imp, req, module, module.exports, { url: "file:///test.js" });
  return module.exports;
}

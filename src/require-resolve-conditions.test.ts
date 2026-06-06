/**
 * require.resolve — real installed path + CJS `require` condition (P14c).
 * ======================================================================
 *
 * Driving a real Vite dev boot surfaced two `require.resolve` bugs (Vite reads a
 * dependency's version with
 * `path.resolve(require.resolve(dep), '../../package.json')`):
 *
 *   1. For a package FNE shadows with a core polyfill (e.g. `rollup`),
 *      `require.resolve` returned the `core:` marker instead of the REAL
 *      installed path — so the version read resolved to a garbage path
 *      (`/../package.json`). Fix: a PATH query returns the real node_modules
 *      file when the package is genuinely installed (require()/import still get
 *      the polyfill).
 *   2. `require.resolve` resolved a dual package's `exports` via the `import`
 *      condition (e.g. `dist/es/rollup.js`), one directory deeper than Node's
 *      CJS resolver (`dist/rollup.js`) — so the caller's `../../package.json`
 *      math landed in the wrong directory. Fix: `require.resolve` uses the
 *      `require` condition (matching Node), while normal require()/import keep
 *      the import/browser condition (a native package like
 *      `@node-rs/argon2-wasm32-wasi` must still resolve to its loadable WASM
 *      build, not a `.node` binding under `require`).
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";

// A dual package: `require` → r.cjs (CJS), `import` → sub/i.mjs (ESM, deeper).
function volWithDualPkg(): MemoryVolume {
  const vol = new MemoryVolume();
  vol.mkdirSync("/app/node_modules/dual/sub", { recursive: true });
  vol.writeFileSync(
    "/app/node_modules/dual/package.json",
    JSON.stringify({ name: "dual", version: "9.9.9", exports: { ".": { require: "./r.cjs", import: "./sub/i.mjs" } } }),
  );
  vol.writeFileSync("/app/node_modules/dual/r.cjs", `module.exports = { kind: 'cjs' };`);
  vol.writeFileSync("/app/node_modules/dual/sub/i.mjs", `export const kind = 'esm';`);
  return vol;
}

describe("require.resolve — real path + require condition", () => {
  it("resolves an installed package to its REAL path via the `require` condition", () => {
    const vol = volWithDualPkg();
    vol.writeFileSync("/app/run.js", `module.exports = require.resolve('dual');`);
    const resolved = new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/run.js") as string;
    // The CJS (`require`) entry, not the deeper ESM one — so a caller's
    // `path.resolve(resolved, '../package.json')` lands on the package root.
    expect(resolved).toBe("/app/node_modules/dual/r.cjs");
  });

  it("the version-probe pattern Vite uses now finds the right package.json", () => {
    const vol = volWithDualPkg();
    vol.writeFileSync(
      "/app/run.js",
      `const path = require('path');
       const fs = require('fs');
       const pkgPath = path.resolve(require.resolve('dual'), '../package.json');
       module.exports = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version;`,
    );
    const version = new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/run.js") as string;
    expect(version).toBe("9.9.9"); // read the real installed package's version
  });

  it("require() of the dual package uses the `require` condition (Node semantics)", () => {
    const vol = volWithDualPkg();
    vol.writeFileSync("/app/run.js", `module.exports = require('dual');`);
    const mod = new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/run.js") as { kind: string };
    // A CJS require() matches the `require` export condition — so a consumer that
    // does `const fn = require('pkg/plugin')` gets the package's CJS build (whose
    // module.exports IS the value), not the ESM build ({ default: … }). This is
    // what real Node does and what @colordx/postcss-minify-gradients depends on.
    // (A `require` build that points at an unloadable `.node` binding still falls
    // back to the loadable import/wasm build — covered in require-condition.test.)
    expect(mod.kind).toBe("cjs");
  });
});

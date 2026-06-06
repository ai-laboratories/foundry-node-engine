/**
 * A CJS require() must match the package's `require` export condition, while
 * import() matches `import`. The @colordx bug: postcss-minify-gradients does
 * `const p = require('@colordx/core/plugins/hwb'); extend([p])` — needs the `.cjs`
 * (module.exports = fn), NOT the `.mjs` ({ default: fn }).
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";

function mkPkg(vol: MemoryVolume) {
  vol.writeFileSync("/app/package.json", JSON.stringify({ name: "x", version: "1.0.0" }));
  vol.writeFileSync(
    "/app/node_modules/plug/package.json",
    JSON.stringify({ name: "plug", exports: { "./p": { import: "./p.mjs", require: "./p.cjs" } } }),
  );
  vol.writeFileSync("/app/node_modules/plug/p.mjs", `const fn = () => 'PLUGIN'; export { fn as default };`);
  vol.writeFileSync("/app/node_modules/plug/p.cjs", `module.exports = () => 'PLUGIN';`);
}

describe("require/import export conditions", () => {
  it("require('plug/p') gets the .cjs (module.exports IS the function)", () => {
    const vol = new MemoryVolume();
    mkPkg(vol);
    vol.writeFileSync("/app/main.js", `const p = require('plug/p'); module.exports = typeof p + ':' + p();`);
    expect(new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/main.js")).toBe("function:PLUGIN");
  });

  it("import maps to the .mjs (default export)", () => {
    const vol = new MemoryVolume();
    mkPkg(vol);
    vol.writeFileSync("/app/main.mjs", `import p from 'plug/p'; export const out = typeof p + ':' + p();`);
    expect((new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/main.mjs") as { out: string }).out).toBe("function:PLUGIN");
  });

  it("the exact @colordx shape: require plugins then call them in an array", () => {
    const vol = new MemoryVolume();
    mkPkg(vol);
    vol.writeFileSync("/app/main.js",
      `const p = require('plug/p'); const extend = (arr) => arr.map(f => f()); module.exports = extend([p]).join();`);
    expect(new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/main.js")).toBe("PLUGIN");
  });

  it("falls back to import build when require points at an unloadable .node", () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/package.json", JSON.stringify({ name: "x", version: "1.0.0" }));
    vol.writeFileSync("/app/node_modules/nat/package.json",
      JSON.stringify({ name: "nat", exports: { ".": { require: "./binding.node", import: "./wasm.mjs" } } }));
    vol.writeFileSync("/app/node_modules/nat/wasm.mjs", `export const tag = 'WASM';`);
    vol.writeFileSync("/app/main.js", `module.exports = require('nat').tag;`);
    // require → .node (unloadable) → falls back to import → wasm.mjs (a real load)
    expect(new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/main.js")).toBe("WASM");
  });
});

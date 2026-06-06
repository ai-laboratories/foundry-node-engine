/**
 * require()/require.resolve() of an `import`-only exports subpath (nitropack/kit
 * → Nuxt). Modern Node supports require-of-ESM and matches the `import` condition
 * when a subpath has no `require`/`default`.
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";

describe("require() of an import-only exports subpath", () => {
  const mk = () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/package.json", JSON.stringify({ name: "x", version: "1.0.0" }));
    vol.writeFileSync(
      "/app/node_modules/pkg/package.json",
      JSON.stringify({ name: "pkg", type: "module", exports: { "./kit": { types: "./kit.d.ts", import: "./dist/kit/index.mjs" } } }),
    );
    vol.writeFileSync("/app/node_modules/pkg/dist/kit/index.mjs", `export const ok = 'kit';`);
    return vol;
  };

  it("require('pkg/kit') resolves via the import condition", () => {
    const vol = mk();
    vol.writeFileSync("/app/main.js", "module.exports = require('pkg/kit').ok;");
    expect(new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/main.js")).toBe("kit");
  });

  it("require.resolve('pkg/kit') returns the import path (require-of-ESM)", () => {
    const vol = mk();
    vol.writeFileSync("/app/main.js", "module.exports = require.resolve('pkg/kit');");
    expect(new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/main.js")).toBe("/app/node_modules/pkg/dist/kit/index.mjs");
  });
});

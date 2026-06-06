/**
 * Dynamic import() works from a CJS module (no static import/export → not run
 * through esmToCjs). Node supports require-side `import()`; the engine must route
 * it to its own loader instead of the host's native import (which can't resolve a
 * bare/VFS specifier — "Failed to resolve module specifier").
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";

describe("dynamic import() from a CJS module", () => {
  it("resolves a bare-ish specifier via the engine loader", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/package.json", JSON.stringify({ name: "x", version: "1.0.0" }));
    vol.writeFileSync("/app/node_modules/dep/package.json", JSON.stringify({ name: "dep", version: "1.0.0", type: "module", exports: "./index.mjs" }));
    vol.writeFileSync("/app/node_modules/dep/index.mjs", `export default function plugin() { return 'PLUGIN'; }`);
    // A CJS entry (require + dynamic import, NO static import/export).
    vol.writeFileSync(
      "/app/main.js",
      `module.exports = import('dep').then(m => (m.default || m)()); // must hit the engine loader`,
    );
    const engine = new ScriptEngine(vol, { cwd: "/app" });
    const result = await (engine.runFile("/app/main.js") as Promise<string>);
    expect(result).toBe("PLUGIN");
  });

  it("leaves a CJS module without import() untouched", () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/package.json", "{}");
    vol.writeFileSync("/app/main.js", `if (typeof x === 'undefined') { /* top-level guard */ } module.exports = 41 + 1;`);
    expect(new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/main.js")).toBe(42);
  });
});

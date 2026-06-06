/**
 * Circular ESM imports resolve via LIVE BINDINGS.
 *
 * esmToCjs rewrites a named `import { x }` so each USE becomes `__ns.x` (read at
 * call time) instead of a one-time `const { x } = require(...)`. So a circular
 * import where `x` is a `const`/arrow export — captured as `undefined` mid-cycle
 * under the old eager scheme — now works. Real-world: @colordx/core (postcss →
 * Vite, during Nuxt's `buildNuxt`).
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";

describe("circular ESM imports (live bindings)", () => {
  it("a const/arrow export used across a cycle resolves at call time", () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/entry.mjs", `import { go } from './a.mjs'; export const result = go();`);
    vol.writeFileSync("/app/a.mjs", `import { getB } from './b.mjs';\nexport const getA = () => 'A';\nexport const go = () => getB();`);
    vol.writeFileSync("/app/b.mjs", `import { getA } from './a.mjs';\nexport const getB = () => getA();`);
    const engine = new ScriptEngine(vol, { cwd: "/app" });
    const mod = engine.runFile("/app/entry.mjs") as { result: string };
    expect(mod.result).toBe("A");
  });

  it("does NOT rewrite a shadowed local with the same name as an import", () => {
    const vol = new MemoryVolume();
    // `map` is imported, but the arrow param `map` shadows it — must stay local.
    vol.writeFileSync("/app/lib.mjs", `export const map = () => 'IMPORT';`);
    vol.writeFileSync(
      "/app/main.mjs",
      `import { map } from './lib.mjs';
       const useImport = () => map();          // refers to the import → 'IMPORT'
       const shadowed = (map) => map;          // param shadows → identity
       export const result = useImport() + ':' + shadowed('LOCAL');`,
    );
    const engine = new ScriptEngine(vol, { cwd: "/app" });
    expect((engine.runFile("/app/main.mjs") as { result: string }).result).toBe("IMPORT:LOCAL");
  });

  it("expands object shorthand referencing an import", () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/lib.mjs", `export const v = 42;`);
    vol.writeFileSync("/app/main.mjs", `import { v } from './lib.mjs'; const o = { v }; export const result = o.v;`);
    const engine = new ScriptEngine(vol, { cwd: "/app" });
    expect((engine.runFile("/app/main.mjs") as { result: number }).result).toBe(42);
  });
});

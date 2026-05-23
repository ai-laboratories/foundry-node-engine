/**
 * Subpath imports — the package.json `imports` field (`#`-prefixed specifiers).
 * =============================================================================
 *
 * The `#` analogue of `exports`: a package maps internal `#name` specifiers to
 * real files (often condition-gated). Real packages in Vite 7's dep tree import
 * e.g. `#module-sync-enabled`; without this resolution the boot dies at
 * "Cannot find module '#module-sync-enabled'". Resolved against the NEAREST
 * owning package.json walking up from the importing module.
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";

describe("package.json `imports` (# subpath imports)", () => {
  it("resolves a `#`-specifier to its mapped file in the owning package", () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync(
      "/app/package.json",
      JSON.stringify({ name: "app", type: "commonjs", imports: { "#internal": "./lib/internal.js" } }),
    );
    vol.writeFileSync("/app/lib/internal.js", `module.exports = { tag: 'internal-impl' };`);
    vol.writeFileSync("/app/main.js", `module.exports = require('#internal');`);
    const out = new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/main.js") as { tag: string };
    expect(out.tag).toBe("internal-impl");
  });

  it("honours conditions in a `#`-specifier map (browser/default)", () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync(
      "/app/package.json",
      JSON.stringify({ name: "app", imports: { "#env": { browser: "./browser.js", default: "./node.js" } } }),
    );
    vol.writeFileSync("/app/browser.js", `module.exports = 'browser';`);
    vol.writeFileSync("/app/node.js", `module.exports = 'node';`);
    vol.writeFileSync("/app/main.js", `module.exports = require('#env');`);
    // FNE resolves with the browser condition on.
    expect(new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/main.js")).toBe("browser");
  });

  it("an unknown `#`-specifier fails loudly (no silent fallthrough)", () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/package.json", JSON.stringify({ name: "app", imports: { "#a": "./a.js" } }));
    vol.writeFileSync("/app/a.js", `module.exports = 1;`);
    vol.writeFileSync("/app/main.js", `module.exports = require('#nope');`);
    expect(() => new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/main.js")).toThrow(/Cannot find module '#nope'/);
  });
});

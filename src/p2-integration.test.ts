/**
 * P2 integration — the module system end-to-end.
 * ===============================================
 *
 * Writes a small mixed JS + TS + ESM "app" (with a node_modules dependency and
 * a JSON config) into a real MemoryVolume, runs the entry through the engine,
 * and asserts the composed result. This is the P2 definition-of-done: the
 * runtime can load + transpile + execute a realistic multi-file project
 * synchronously, end-to-end, off the VFS.
 */
import { describe, it, expect, afterAll } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";
import { _disposeTransformWorker } from "@/transformer";

afterAll(async () => {
  await _disposeTransformWorker();
});

describe("P2 integration: a multi-file app", () => {
  it("runs an entry that mixes ESM, TS, JSON, builtins, and a node_modules dep", () => {
    const vol = new MemoryVolume();
    // ESM entry (TypeScript) importing a TS module, a JSON config, a builtin,
    // and a package from node_modules with an `exports` map.
    vol.writeFileSync(
      "/project/index.ts",
      `
        import { format } from "./format";
        import config from "./config.json";
        import { join } from "path";
        import { upper } from "strutil";
        export const result = format(join(config.dir, config.name), upper("done"));
      `,
    );
    vol.writeFileSync(
      "/project/format.ts",
      "export const format = (path: string, status: string): string => `${path} [${status}]`;",
    );
    vol.writeFileSync("/project/config.json", JSON.stringify({ dir: "/out", name: "app.js" }));
    vol.writeFileSync(
      "/project/node_modules/strutil/package.json",
      JSON.stringify({ name: "strutil", exports: { ".": "./lib/index.js" } }),
    );
    vol.writeFileSync("/project/node_modules/strutil/lib/index.js", "exports.upper = (s) => String(s).toUpperCase();");

    const engine = new ScriptEngine(vol, { cwd: "/project" });
    const out = engine.runFile("/project/index.ts") as { result: string };
    expect(out.result).toBe("/out/app.js [DONE]");
  });

  it("re-running after clearCache picks up edited source", () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/main.js", "module.exports = require('./v').version;");
    vol.writeFileSync("/app/v.js", "module.exports = { version: 1 };");
    const engine = new ScriptEngine(vol, { cwd: "/app" });
    expect(engine.runFile("/app/main.js")).toBe(1);

    vol.writeFileSync("/app/v.js", "module.exports = { version: 2 };");
    engine.clearCache();
    expect(engine.runFile("/app/main.js")).toBe(2);
  });
});

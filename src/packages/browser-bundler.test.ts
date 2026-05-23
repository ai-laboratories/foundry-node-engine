/**
 * browser-bundler tests (P11e) — bundle a VFS graph (relative + node_modules +
 * a builtin-external) into one CJS string, then RUN it through the engine and
 * assert the bundled output. Reuses the engine's resolver (no drift).
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";
import { bundle, type BundleResolve } from "@/packages/browser-bundler";
import { hasCoreModule } from "@/polyfills/registry";
import * as posixPath from "@/polyfills/path";

// Build a resolver from a (constructed) engine — exactly what the SDK wires, so
// the bundler shares the engine's resolution algorithm.
function engineResolver(engine: ScriptEngine): BundleResolve {
  return (spec, fromDir) => {
    if (hasCoreModule(spec)) return { kind: "external", request: spec };
    const resolved = engine.resolve(spec, fromDir);
    return resolved.startsWith("core:") ? { kind: "external", request: spec } : { kind: "module", path: resolved };
  };
}

function setup(files: Record<string, string>) {
  const vol = new MemoryVolume();
  for (const [p, c] of Object.entries(files)) vol.writeFileSync(p, c);
  const engine = new ScriptEngine(vol, { cwd: "/app" });
  return { vol, engine };
}

describe("bundle", () => {
  it("inlines relative + node_modules modules and leaves builtins external", () => {
    const { vol, engine } = setup({
      "/app/index.js": `
        const { greet } = require('./util');
        const dep = require('dep');
        const path = require('path');
        module.exports = greet('hi') + '|' + dep() + '|' + path.basename('/a/b.js');
      `,
      "/app/util.js": `exports.greet = (n) => 'hello ' + n;`,
      "/app/node_modules/dep/package.json": `{"name":"dep","version":"1.0.0","main":"index.js"}`,
      "/app/node_modules/dep/index.js": `module.exports = () => 'DEP';`,
    });

    const result = bundle({
      entry: posixPath.resolve("/app/index.js"),
      readFile: (p) => vol.readFileSync(p, "utf8"),
      resolve: engineResolver(engine),
    });

    // Graph: entry + util + dep inlined; `path` left external.
    expect(result.modules).toEqual(["/app/index.js", "/app/node_modules/dep/index.js", "/app/util.js"]);
    expect(result.externals).toEqual(["path"]);

    // Run the bundle through a fresh engine — `require('path')` is satisfied by
    // the runtime; the inlined modules are wired internally.
    const out = engine.executeCode(result.code, "/bundle.js");
    expect(out).toBe("hello hi|DEP|b.js");
  });

  it("bundles an ESM entry (esmToCjs path)", () => {
    const { vol, engine } = setup({
      "/app/m.mjs": `import { v } from './v.mjs'; export const total = v + 1;`,
      "/app/v.mjs": `export const v = 41;`,
    });
    const result = bundle({
      entry: "/app/m.mjs",
      readFile: (p) => vol.readFileSync(p, "utf8"),
      resolve: engineResolver(engine),
    });
    const out = engine.executeCode(result.code, "/bundle2.js") as { total: number };
    expect(out.total).toBe(42);
  });

  it("dedupes a diamond graph (a module required twice appears once)", () => {
    const { vol, engine } = setup({
      "/app/index.js": `module.exports = require('./a')() + require('./b')();`,
      "/app/a.js": `module.exports = () => require('./shared').n;`,
      "/app/b.js": `module.exports = () => require('./shared').n * 2;`,
      "/app/shared.js": `module.exports = { n: 10 };`,
    });
    const result = bundle({
      entry: "/app/index.js",
      readFile: (p) => vol.readFileSync(p, "utf8"),
      resolve: engineResolver(engine),
    });
    expect(result.modules.filter((m) => m.endsWith("shared.js")).length).toBe(1);
    expect(engine.executeCode(result.code, "/bundle3.js")).toBe(30);
  });
});

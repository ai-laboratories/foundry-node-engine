/**
 * Dynamic `import()` returns a Node-shaped Module namespace.
 * ==========================================================
 * The engine runs everything as CommonJS, so a loaded module hands back its
 * `module.exports`. Native `import()` of that same module yields a *namespace*:
 * `.default` is the whole `module.exports`, plus the named exports. Returning the
 * raw exports left `.default` undefined — which silently broke any consumer that
 * reads it.
 *
 * The real-world casualty was Vite's PostCSS pipeline: `postcss-load-config`'s
 * `.js`/`.cjs` loader does `(await import(configOrPlugin)).default`. With
 * `.default` undefined it loaded ZERO plugins, so Tailwind never ran and a
 * Tailwind app rendered with preflight only ("all styling broken"). These tests
 * pin the namespace shape (`.default` === exports, plus named keys) so that path
 * can't regress.
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";

function runAsync<T = unknown>(vol: MemoryVolume, file: string): Promise<T> {
  return new ScriptEngine(vol, { cwd: "/app" }).runFile(file) as Promise<T>;
}

describe("dynamic import() Module-namespace interop", () => {
  it("a sole `export default <object>` is reachable as `.default` (the postcss.config.js shape)", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/package.json", JSON.stringify({ name: "x", type: "module" }));
    // Exactly the shape of a Tailwind postcss.config.js: one default export, an
    // object whose `.plugins` Vite reads after `(await import(cfg)).default`.
    vol.writeFileSync("/app/conf.js", `export default { plugins: { tailwindcss: {}, autoprefixer: {} } };`);
    vol.writeFileSync(
      "/app/main.js",
      `module.exports = import('/app/conf.js').then((ns) => ({
         defaultIsObject: ns.default && typeof ns.default === 'object',
         plugins: ns.default ? Object.keys(ns.default.plugins) : null,
       }));`,
    );
    const out = await runAsync<Record<string, unknown>>(vol, "/app/main.js");
    expect(out.defaultIsObject).toBe(true);
    expect(out.plugins).toEqual(["tailwindcss", "autoprefixer"]);
  });

  it("a CJS `module.exports = fn` exposes the function as `.default` (the plugin shape)", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/package.json", "{}");
    // A postcss plugin package: CJS, `module.exports` is the factory function.
    vol.writeFileSync("/app/node_modules/plug/package.json", JSON.stringify({ name: "plug", version: "1.0.0", main: "index.js" }));
    vol.writeFileSync("/app/node_modules/plug/index.js", `module.exports = function plug(opts) { return 'made:' + (opts && opts.id); };`);
    vol.writeFileSync(
      "/app/main.js",
      `module.exports = import('plug').then((ns) => ({
         defaultIsFn: typeof ns.default === 'function',
         called: typeof ns.default === 'function' ? ns.default({ id: 7 }) : null,
       }));`,
    );
    const out = await runAsync<Record<string, unknown>>(vol, "/app/main.js");
    expect(out.defaultIsFn).toBe(true);
    expect(out.called).toBe("made:7");
  });

  it("a CJS object module exposes `.default` AND its named keys (back-compat preserved)", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/package.json", "{}");
    vol.writeFileSync("/app/lib.js", `module.exports = { a: 1, b: 2 };`);
    vol.writeFileSync(
      "/app/main.js",
      // named access is the pre-fix shape (raw exports); ns.default is the new,
      // Node-correct interop — both must resolve.
      `module.exports = import('/app/lib.js').then((ns) => ({
         named: ns.a,
         viaDefault: ns.default && ns.default.b,
       }));`,
    );
    const out = await runAsync<Record<string, unknown>>(vol, "/app/main.js");
    expect(out.named).toBe(1);
    expect(out.viaDefault).toBe(2);
  });

  it("a module with named exports keeps its named bindings (default+named, __esModule path)", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/package.json", JSON.stringify({ name: "x", type: "module" }));
    vol.writeFileSync("/app/mix.js", `export const a = 1; export default function () { return 'd'; }`);
    vol.writeFileSync(
      "/app/main.js",
      `module.exports = import('/app/mix.js').then((ns) => ({
         named: ns.a,
         defaultResult: typeof ns.default === 'function' ? ns.default() : null,
       }));`,
    );
    const out = await runAsync<Record<string, unknown>>(vol, "/app/main.js");
    expect(out.named).toBe(1);
    expect(out.defaultResult).toBe("d");
  });

  it("a missing specifier rejects (not a synchronous throw)", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/package.json", "{}");
    vol.writeFileSync(
      "/app/main.js",
      `module.exports = import('/app/does-not-exist.js').then(() => 'resolved', (e) => 'rejected');`,
    );
    expect(await runAsync<string>(vol, "/app/main.js")).toBe("rejected");
  });
});

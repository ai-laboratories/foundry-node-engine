/**
 * esbuild ↔ VFS bridge (P14c) — `esbuild.build()` reads from the engine's VFS.
 * ============================================================================
 *
 * esbuild has no real filesystem in the browser, and even in Node the app's
 * files live in the MemoryVolume, not on disk. The per-engine esbuild's `build`
 * injects a resolver/loader plugin that serves files from `vol`, so a bundle of
 * a VFS entry + its relative imports works. (This is what lets Vite's config
 * bundling resolve `/app/vite.config.js`.)
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";

describe("esbuild VFS bridge", () => {
  it("bundles a VFS entry that imports a relative VFS module", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/util.js", `export const greet = (n) => 'hi ' + n;`);
    vol.writeFileSync("/app/entry.js", `import { greet } from './util.js'; export const msg = greet('vfs');`);
    vol.writeFileSync(
      "/app/run.js",
      `const esbuild = require('esbuild');
       module.exports = esbuild.build({
         entryPoints: ['/app/entry.js'], bundle: true, write: false, format: 'esm',
       });`,
    );
    const res = (await new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/run.js")) as { outputFiles: { text: string }[] };
    const bundled = res.outputFiles[0].text;
    // Both modules got pulled from the VFS and inlined into one bundle.
    expect(bundled).toContain("hi ");
    expect(bundled).toContain("greet");
  });

  it("bundles a BARE node_modules dep from the VFS (Vite optimizeDeps path)", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app/node_modules/leftpad", { recursive: true });
    vol.writeFileSync("/app/node_modules/leftpad/package.json", JSON.stringify({ name: "leftpad", version: "1.0.0", main: "index.js" }));
    vol.writeFileSync("/app/node_modules/leftpad/index.js", `export default (s, n) => String(s).padStart(n);`);
    vol.writeFileSync(
      "/app/run.js",
      `const esbuild = require('esbuild');
       module.exports = esbuild.build({ entryPoints: ['leftpad'], bundle: true, write: false, format: 'esm', absWorkingDir: '/app' });`,
    );
    const res = await (new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/run.js") as Promise<{ outputFiles: { text: string }[] }>);
    // The bare dep + its package.json `main` resolved from the VFS, then bundled.
    expect(res.outputFiles[0].text).toContain("padStart");
  });

  it("context().rebuild() bundles from the VFS (Vite's dep-scanner path)", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/e.js", `export const z = 7;`);
    vol.writeFileSync(
      "/app/run.js",
      `const esbuild = require('esbuild');
       module.exports = (async () => {
         const ctx = await esbuild.context({ entryPoints: ['/app/e.js'], bundle: true, write: false, format: 'esm' });
         const r = await ctx.rebuild();
         await ctx.dispose();
         return r.outputFiles[0].text;
       })();`,
    );
    const text = (await (new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/run.js") as Promise<string>));
    expect(text).toContain("z");
  });

  it("persists build outputs to the VFS (write:true — esbuild-wasm has no fs; Vite dep-optimizer path)", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/e.js", `export const z = 7;`);
    vol.writeFileSync(
      "/app/run.js",
      `const esbuild = require('esbuild'); const fs = require('fs');
       module.exports = (async () => {
         // write:true (the default) — esbuild-wasm writes nothing itself, so the
         // engine must persist the output to the VFS at the requested outfile.
         await esbuild.build({ entryPoints: ['/app/e.js'], bundle: true, outfile: '/app/out/e.js', format: 'esm' });
         return fs.readFileSync('/app/out/e.js', 'utf8');
       })();`,
    );
    const text = await (new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/run.js") as Promise<string>);
    expect(text).toContain("z"); // the bundle landed on the VFS at /app/out/e.js
  });

  it("executes a node_modules module that ships a `//# sourceMappingURL=` directive (Class A: eval'd code has no URL base — the directive is stripped, execution unaffected)", () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app/node_modules/mappy", { recursive: true });
    vol.writeFileSync("/app/node_modules/mappy/package.json", JSON.stringify({ name: "mappy", version: "1.0.0", main: "index.js" }));
    // The published file ends with a relative sourcemap directive (as babel/etc. do).
    vol.writeFileSync("/app/node_modules/mappy/index.js", `module.exports = { ok: 42 };\n//# sourceMappingURL=index.js.map\n`);
    vol.writeFileSync("/app/run.js", `module.exports = require('mappy');`);
    const out = new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/run.js") as { ok: number };
    expect(out.ok).toBe(42); // ran cleanly with the unreachable directive stripped
  });

  it("persists the `.js.map` alongside the bundle when sourcemaps are on (Class B: served map resolves, no 404)", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/e.js", `export const z = 7;`);
    vol.writeFileSync(
      "/app/run.js",
      `const esbuild = require('esbuild'); const fs = require('fs');
       module.exports = (async () => {
         await esbuild.build({ entryPoints: ['/app/e.js'], bundle: true, outfile: '/app/out/e.js', format: 'esm', sourcemap: true });
         return { js: fs.readFileSync('/app/out/e.js', 'utf8'), hasMap: fs.existsSync('/app/out/e.js.map') };
       })();`,
    );
    const r = await (new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/run.js") as Promise<{ js: string; hasMap: boolean }>);
    // The bundle advertises a map AND the map was persisted next to it → it resolves.
    expect(r.js).toContain("sourceMappingURL=e.js.map");
    expect(r.hasMap).toBe(true);
  });

  it("resolves a TS entry from the VFS (loader picked by extension)", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/m.ts", `export const n: number = 41; export const plus = (): number => n + 1;`);
    vol.writeFileSync(
      "/app/run.js",
      `const esbuild = require('esbuild');
       module.exports = esbuild.build({ entryPoints: ['/app/m.ts'], bundle: true, write: false, format: 'esm' });`,
    );
    const res = (await new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/run.js")) as { outputFiles: { text: string }[] };
    expect(res.outputFiles[0].text).toContain("plus"); // TS stripped + bundled from VFS
  });
});

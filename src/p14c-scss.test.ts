/**
 * P14c — SCSS through FoundryNodeEngine (the easy framework-tier target).
 * ======================================================================
 *
 * The `sass` npm package is **pure-JS dart-sass** — no native libsass — so it
 * runs through the script engine + VFS today (CR8: `node-sass`/libsass native is
 * explicitly OUT). This pins it headlessly by loading the REAL `sass` (+ its
 * `immutable` dep) into a MemoryVolume and compiling through a real
 * `ScriptEngine` — the same vendored-package pattern as the napi/argon2 test.
 *
 * Two paths are proven:
 *   - `sass.compileString(src)` — variables, nesting, arithmetic, mixins;
 *   - `sass.compileString(src, { importers })` with a `@use` partial resolved by
 *     a custom importer that reads from the ENGINE's VFS via `require('fs')` —
 *     exactly how Vite/build tools wire sass in a non-Node runtime.
 *
 * FNE's resolver picks `sass.default.cjs` (conditions require+default, browser
 * on), which loads `sass.dart.js` + `immutable` — both pure JS. That build
 * exposes `compileString` (string in, CSS out); the file-reading `compile(path)`
 * is the Node-only build and is intentionally NOT used (a browser runtime has no
 * baked-in fs in dart-sass — the caller supplies an importer, which is the
 * faithful integration).
 */
import { describe, it, expect, beforeAll } from "vitest";
import * as realFs from "node:fs";
import * as realPath from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";

// Locate the pnpm store (walk up — works hoisted-monorepo or standalone).
function pnpmStore(): string {
  let dir = realPath.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = realPath.join(dir, "node_modules", ".pnpm");
    if (realFs.existsSync(candidate)) return candidate;
    dir = realPath.dirname(dir);
  }
  throw new Error("p14c-scss: could not locate node_modules/.pnpm (is sass installed?)");
}
function pkgDir(name: string): string {
  const pnpm = pnpmStore();
  const flat = name.replace("/", "+");
  const entry = realFs.readdirSync(pnpm).find((d) => d.startsWith(flat + "@"));
  if (!entry) throw new Error(`fixture package not installed: ${name}`);
  return realPath.join(pnpm, entry, "node_modules", name);
}
function copyIntoVol(vol: MemoryVolume, srcDir: string, destDir: string): void {
  for (const name of realFs.readdirSync(srcDir)) {
    const src = realPath.join(srcDir, name);
    const dest = `${destDir}/${name}`;
    if (realFs.statSync(src).isDirectory()) copyIntoVol(vol, src, dest);
    else vol.writeFileSync(dest, new Uint8Array(realFs.readFileSync(src)));
  }
}

// Build a volume with sass + immutable flattened into /app/node_modules.
function volWithSass(): MemoryVolume {
  const vol = new MemoryVolume();
  vol.mkdirSync("/app/node_modules", { recursive: true });
  for (const name of ["sass", "immutable"]) copyIntoVol(vol, pkgDir(name), `/app/node_modules/${name}`);
  return vol;
}

describe("SCSS (sass, pure-JS dart-sass) through FoundryNodeEngine", () => {
  let vol: MemoryVolume;
  beforeAll(() => {
    vol = volWithSass();
  });

  it("compileString compiles variables, nesting + arithmetic", () => {
    vol.writeFileSync(
      "/app/run.js",
      `const sass = require('sass');
       const r = sass.compileString('$c: red; .a { color: $c; .b { width: 2px * 3; } }');
       module.exports = { css: r.css };`,
    );
    const out = new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/run.js") as { css: string };
    expect(out.css).toContain("color: red");
    expect(out.css).toContain(".a .b"); // nesting expanded
    expect(out.css).toContain("width: 6px"); // arithmetic evaluated
  });

  it("compiles a mixin to real CSS", () => {
    vol.writeFileSync(
      "/app/mixin.js",
      `const sass = require('sass');
       const src = '@mixin pad($n) { padding: $n; } .box { @include pad(8px); }';
       module.exports = { css: sass.compileString(src).css };`,
    );
    const out = new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/mixin.js") as { css: string };
    expect(out.css).toContain("padding: 8px");
  });

  it("resolves a @use partial from the ENGINE's VFS via a custom importer", () => {
    // The partial + entry live in the VFS; a custom importer reads them through
    // the engine's `require('fs')` — so `@use './vars'` pulls in the partial the
    // user authored (the underscore/extension partial convention is handled).
    vol.mkdirSync("/app/styles", { recursive: true });
    vol.writeFileSync("/app/styles/_vars.scss", `$brand: #0af;`);
    vol.writeFileSync("/app/styles/main.scss", `@use './vars'; .btn { background: vars.$brand; }`);
    vol.writeFileSync(
      "/app/compile.js",
      `const sass = require('sass');
       const fs = require('fs');
       const path = require('path');
       // A VFS importer: resolve a @use/@import URL to a real VFS file, honouring
       // dart-sass's partial convention (_name.scss / name.scss).
       const vfsImporter = {
         canonicalize(url) {
           const rel = url.replace(/^\\.\\//, '');
           for (const cand of ['_' + rel + '.scss', rel + '.scss', rel]) {
             const abs = path.resolve('/app/styles', cand);
             if (fs.existsSync(abs)) return new URL('file://' + abs);
           }
           return null;
         },
         load(canonicalUrl) {
           return { contents: fs.readFileSync(canonicalUrl.pathname, 'utf8'), syntax: 'scss' };
         },
       };
       const src = fs.readFileSync('/app/styles/main.scss', 'utf8');
       module.exports = { css: sass.compileString(src, { importers: [vfsImporter] }).css };`,
    );
    const out = new ScriptEngine(vol, { cwd: "/app" }).runFile("/app/compile.js") as { css: string };
    expect(out.css).toContain("background: #0af"); // partial value pulled in
  });
});

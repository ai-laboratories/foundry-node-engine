/**
 * napi-rs v3 conformance (P14) — the REAL @node-rs/argon2 wasm addon, run
 * through FoundryNodeEngine's engine + worker model.
 * =======================================================================
 *
 * Loads the real package stack (@node-rs/argon2-wasm32-wasi + the maintained
 * @napi-rs/wasm-runtime + @emnapi/* + @tybys/wasm-util) into a MemoryVolume,
 * `require`s the addon through our ScriptEngine, and asserts `hashSync` returns
 * a genuine `$argon2id$…` hash + `verifySync` works — i.e. the real runtime
 * drives our `worker_threads.Worker` + WASI + shared `WebAssembly.Memory`
 * end-to-end. This is the conformance gate for audit gap ③c.
 */
import { describe, it, expect, beforeAll } from "vitest";
import * as realFs from "node:fs";
import * as realPath from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";
import { createInlineWorker } from "@/threading/inline-worker";
import type { EngineWorkerFactory } from "@/threading/process-manager";

// Locate the pnpm store by walking UP from this test file until a
// `node_modules/.pnpm` exists — layout-independent, so it works whether the
// package lives in a monorepo (hoisted root store) or standalone (own store).
function pnpmStore(): string {
  let dir = realPath.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = realPath.join(dir, "node_modules", ".pnpm");
    if (realFs.existsSync(candidate)) return candidate;
    dir = realPath.dirname(dir);
  }
  throw new Error("p14-napi: could not locate node_modules/.pnpm (is the package installed?)");
}

// The pnpm "real" dir for a package (follows the .pnpm store layout).
function pkgDir(name: string): string {
  const pnpm = pnpmStore();
  const flat = name.replace("/", "+");
  const entry = realFs.readdirSync(pnpm).find((d) => d.startsWith(flat + "@"));
  if (!entry) throw new Error(`fixture package not installed: ${name}`);
  return realPath.join(pnpm, entry, "node_modules", name);
}

// Recursively copy a real dir into the VFS at destDir.
function copyIntoVol(vol: MemoryVolume, srcDir: string, destDir: string): void {
  for (const name of realFs.readdirSync(srcDir)) {
    const src = realPath.join(srcDir, name);
    const dest = `${destDir}/${name}`;
    const st = realFs.statSync(src);
    if (st.isDirectory()) copyIntoVol(vol, src, dest);
    else vol.writeFileSync(dest, new Uint8Array(realFs.readFileSync(src)));
  }
}

let entrySource = "";
beforeAll(() => {
  const entry = fileURLToPath(new URL("./threading/worker-thread-entry.ts", import.meta.url));
  entrySource = buildSync({ entryPoints: [entry], bundle: true, format: "cjs", platform: "node", target: "es2022", external: ["esbuild-wasm"], write: false }).outputFiles[0].text;
});

describe("@node-rs/argon2 (wasm32-wasi) through FoundryNodeEngine", () => {
  it("hashSync returns a real argon2id hash + verifySync works", () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app/node_modules", { recursive: true });
    // Flatten the real package stack into the VFS node_modules.
    for (const name of ["@node-rs/argon2-wasm32-wasi", "@napi-rs/wasm-runtime", "@emnapi/core", "@emnapi/runtime", "@emnapi/wasi-threads", "@tybys/wasm-util"]) {
      copyIntoVol(vol, pkgDir(name), `/app/node_modules/${name}`);
    }
    vol.writeFileSync(
      "/app/index.js",
      `const argon2 = require('@node-rs/argon2-wasm32-wasi/argon2.wasi.cjs');
       const hash = argon2.hashSync('password123');
       module.exports = { hash, ok: argon2.verifySync(hash, 'password123'), bad: argon2.verifySync(hash, 'wrong') };`,
    );

    const factory: EngineWorkerFactory = () => createInlineWorker(entrySource);
    const engine = new ScriptEngine(vol, { cwd: "/app", workerThreadFactory: factory });
    const out = engine.runFile("/app/index.js") as { hash: string; ok: boolean; bad: boolean };

    expect(out.hash).toMatch(/^\$argon2id\$/);
    expect(out.ok).toBe(true);
    expect(out.bad).toBe(false);
  });

  it("async hash()/verify() run through the emnapi multi-worker async-work pool", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app/node_modules", { recursive: true });
    for (const name of ["@node-rs/argon2-wasm32-wasi", "@napi-rs/wasm-runtime", "@emnapi/core", "@emnapi/runtime", "@emnapi/wasi-threads", "@tybys/wasm-util"]) {
      copyIntoVol(vol, pkgDir(name), `/app/node_modules/${name}`);
    }
    vol.writeFileSync(
      "/app/async.js",
      `const argon2 = require('@node-rs/argon2-wasm32-wasi/argon2.wasi.cjs');
       module.exports = (async () => {
         const hash = await argon2.hash('secret');
         return { hash, ok: await argon2.verify(hash, 'secret'), bad: await argon2.verify(hash, 'nope') };
       })();`,
    );
    const factory: EngineWorkerFactory = () => createInlineWorker(entrySource);
    const engine = new ScriptEngine(vol, { cwd: "/app", workerThreadFactory: factory });
    const r = await (engine.runFile("/app/async.js") as Promise<{ hash: string; ok: boolean; bad: boolean }>);
    expect(r.hash).toMatch(/^\$argon2id\$/);
    expect(r.ok).toBe(true);
    expect(r.bad).toBe(false);
  });
});

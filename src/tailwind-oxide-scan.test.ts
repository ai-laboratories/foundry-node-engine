/**
 * Tailwind v4 Oxide scanner conformance — does `@tailwindcss/oxide`'s wasm32-wasi
 * build, run through FoundryNodeEngine, actually scan the VFS and find utility
 * class candidates? (This is what generates every Tailwind utility; if it finds
 * nothing, a Tailwind app renders with preflight only = "all styling broken".)
 *
 * The shadcn example proves the *config* is correct (a plain-Node Tailwind build
 * over the same CSS emits .bg-primary/.p-6/…). So this isolates the engine's
 * Oxide-wasm path: load the real Scanner over a VFS dir holding known classes and
 * assert it returns them.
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

const FIXTURE = "/tmp/tw-fixture/node_modules"; // oxide-wasm installed here (see test setup)

function pnpmStore(): string {
  let dir = realPath.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const c = realPath.join(dir, "node_modules", ".pnpm");
    if (realFs.existsSync(c)) return c;
    dir = realPath.dirname(dir);
  }
  throw new Error("could not locate node_modules/.pnpm");
}
// Real dir of a package in the pnpm store, optionally pinned to a version prefix.
function storePkgDir(name: string, versionPrefix = ""): string {
  const pnpm = pnpmStore();
  const flat = name.replace("/", "+");
  const entry = realFs.readdirSync(pnpm).find((d) => d.startsWith(`${flat}@${versionPrefix}`));
  if (!entry) throw new Error(`not in store: ${name}@${versionPrefix}`);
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

let entrySource = "";
beforeAll(() => {
  const entry = fileURLToPath(new URL("./threading/worker-thread-entry.ts", import.meta.url));
  entrySource = buildSync({ entryPoints: [entry], bundle: true, format: "cjs", platform: "node", target: "es2022", external: ["esbuild-wasm"], write: false }).outputFiles[0].text;
});

// The Oxide wasm package isn't a repo devDep (npm refuses cpu:wasm32 on x64), so
// it's installed into a fixture dir. Skip cleanly if it's absent (clean checkout /
// CI) — to enable this regression guard there, run:
//   mkdir -p /tmp/tw-fixture && cd /tmp/tw-fixture && npm init -y && \
//   npm i --cpu=wasm32 --os=wasi tailwindcss@^4 @tailwindcss/postcss@^4 postcss
const HAS_FIXTURE = realFs.existsSync(`${FIXTURE}/@tailwindcss/oxide-wasm32-wasi`);

describe.skipIf(!HAS_FIXTURE)("Tailwind Oxide (wasm32-wasi) scanner through FoundryNodeEngine", () => {
  it("scans a VFS dir and finds the utility classes used in the source", () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app/node_modules", { recursive: true });

    // The Oxide wasm build + the napi-rs wasm runtime stack it needs (same stack
    // the argon2 conformance test uses). Pin @napi-rs/wasm-runtime to v1 (oxide 4.3 wants ^1.1.4).
    copyIntoVol(vol, `${FIXTURE}/@tailwindcss/oxide-wasm32-wasi`, "/app/node_modules/@tailwindcss/oxide-wasm32-wasi");
    copyIntoVol(vol, storePkgDir("@emnapi/core", "1.10"), "/app/node_modules/@emnapi/core");
    copyIntoVol(vol, storePkgDir("@emnapi/runtime", "1.10"), "/app/node_modules/@emnapi/runtime");
    copyIntoVol(vol, storePkgDir("@emnapi/wasi-threads", "1.2"), "/app/node_modules/@emnapi/wasi-threads");
    copyIntoVol(vol, storePkgDir("@tybys/wasm-util", "0.10"), "/app/node_modules/@tybys/wasm-util");
    copyIntoVol(vol, storePkgDir("@napi-rs/wasm-runtime", "1.1"), "/app/node_modules/@napi-rs/wasm-runtime");
    copyIntoVol(vol, storePkgDir("tslib", "2.8"), "/app/node_modules/tslib");

    // A source file using known utility classes — Oxide must surface these.
    vol.writeFileSync(
      "/app/src/App.jsx",
      `export default () => <div className="bg-primary p-6 text-foreground rounded-lg">hi</div>;`,
    );
    vol.writeFileSync(
      "/app/scan.js",
      `const { Scanner } = require('@tailwindcss/oxide-wasm32-wasi');
       const s = new Scanner({ sources: [{ base: '/app/src', pattern: '**/*', negated: false }] });
       module.exports = s.scan(); // walks the VFS via WASI and returns class candidates`,
    );

    const factory: EngineWorkerFactory = () => createInlineWorker(entrySource);
    const engine = new ScriptEngine(vol, { cwd: "/app", workerThreadFactory: factory });

    const candidates = engine.runFile("/app/scan.js") as string[];
    // Oxide must walk /app/src over the engine's WASI and surface the classes.
    // (Regression guard for the WASI i64-ABI fix: with the old split-i64 path_open,
    // the opened dir fd was never written back, fd_readdir got fd 0 → BADF → [].)
    expect(candidates).toEqual(expect.arrayContaining(["bg-primary", "p-6", "text-foreground", "rounded-lg"]));
  });
});

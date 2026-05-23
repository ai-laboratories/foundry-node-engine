/**
 * execSync tier-2 end-to-end (P14 W4) — a spawned `node` process runs
 * `execSync('npm install …')` and it BLOCKS until the install finishes.
 * ====================================================================
 *
 * The headline conformance for audit gap ① tier-2. A real engine runs in a
 * worker (ProcessManager) over the main thread's volume; the user script calls
 * `execSync('npm install left-pad')`. Tier-1 (the worker's sync command set)
 * can't run an async install, so it raises ERR_SYNC_ASYNC; tier-2 then blocks
 * on the exec sync-channel while the MAIN thread's shell performs the install
 * (over a fake registry) and writes node_modules to the shared volume. The
 * worker unblocks and `require('left-pad')` resolves the freshly-installed
 * package — proving the whole blocking round-trip + shared VFS.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";
import { createInlineWorker } from "@/threading/inline-worker";
import { packTarball } from "@/packages/archive-extractor";
import { ProcessManager, type EngineWorkerFactory } from "@/threading/process-manager";

const enc = (s: string) => new TextEncoder().encode(s);
const REG = "https://registry.test";

// A minimal fake npm registry: one package `left-pad@1.0.0`, served as a
// packument + a real .tgz the installer extracts.
function fakeRegistry(): typeof fetch {
  const tarball = packTarball([
    { path: "package/package.json", bytes: enc(JSON.stringify({ name: "left-pad", version: "1.0.0", main: "index.js" })) },
    { path: "package/index.js", bytes: enc("module.exports = (s, n) => String(s).padStart(n);") },
  ]);
  const tgzUrl = `${REG}/left-pad/-/left-pad-1.0.0.tgz`;
  const packument = {
    name: "left-pad",
    "dist-tags": { latest: "1.0.0" },
    versions: { "1.0.0": { name: "left-pad", version: "1.0.0", dependencies: {}, dist: { tarball: tgzUrl } } },
  };
  return (async (url: string | URL) => {
    const key = String(url);
    if (key === tgzUrl) return new Response(tarball as BodyInit, { status: 200 });
    if (key === `${REG}/left-pad`) return new Response(JSON.stringify(packument), { status: 200 });
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
}

// Bundle the engine-worker once (test-time equivalent of the production chunk).
let engineWorkerSource = "";
beforeAll(() => {
  const entry = fileURLToPath(new URL("../threading/engine-worker.ts", import.meta.url));
  engineWorkerSource = buildSync({
    entryPoints: [entry],
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "es2022",
    external: ["esbuild-wasm"],
    write: false,
  }).outputFiles[0].text;
});

describe("execSync('npm install') from a spawned worker (tier-2)", () => {
  it("blocks until the install completes, then require()s the new package", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/package.json", JSON.stringify({ name: "myapp", version: "1.0.0", dependencies: {} }));
    vol.writeFileSync(
      "/app/run.js",
      `const { execSync } = require('child_process');
       const fs = require('fs');
       // This is an ASYNC command — only runnable synchronously via the tier-2
       // exec-host blocking path. The worker blocks here until the main thread
       // finishes the install against the fake registry.
       execSync('npm install left-pad');
       const leftPad = require('left-pad');
       fs.writeFileSync('/app/result.txt', leftPad('5', 4));`,
    );

    const factory: EngineWorkerFactory = () => createInlineWorker(engineWorkerSource);
    // The host engine owns the async shell (with the installer) that serves
    // tier-2 — exactly what ScriptEngine wires onto its own ProcessManager via
    // `setExecHost(this.shell)`. We build a ProcessManager the same way here.
    const hostEngine = new ScriptEngine(vol, { cwd: "/app", fetchImpl: fakeRegistry(), registry: REG });
    const pm = new ProcessManager(vol, factory);
    pm.setExecHost(hostEngine.getShell());

    // Spawn `node run.js` as a real worker process; await its completion.
    const proc = pm.spawn("node", ["run.js"], { cwd: "/app" });
    const errs: string[] = [];
    proc.on("error", (d) => errs.push(d as string));
    const code = await proc.completion;

    expect(errs.join("")).toBe("");
    expect(code).toBe(0);
    // Installed to the MAIN volume by the host; required back inside the worker.
    expect(vol.existsSync("/app/node_modules/left-pad/index.js")).toBe(true);
    expect(vol.readFileSync("/app/result.txt", "utf8")).toBe("   5");
  });
});

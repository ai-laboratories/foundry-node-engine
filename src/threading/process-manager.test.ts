/**
 * ProcessManager end-to-end (P5). Bundles the real engine-worker with esbuild
 * and spawns actual processes that run the ScriptEngine in a worker_thread,
 * reading/writing the MAIN thread's MemoryVolume over the sync-channel VFS
 * bridge. Proves: stdout capture, exit codes, process.exit(), VFS read+write
 * across the worker boundary, error → exit(1), and kill().
 *
 * The worker is esbuild-bundled (CJS, node platform, esbuild-wasm external) —
 * the test-time equivalent of production's `new Worker(new URL(...))`.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { MemoryVolume } from "@/memory-volume";
import { createInlineWorker } from "@/threading/inline-worker";
import { ProcessManager, type EngineWorkerFactory } from "@/threading/process-manager";
import { waitFor } from "@/testing/wait-for";

// Bundle the engine-worker once for the whole suite.
let engineWorkerSource = "";
beforeAll(() => {
  const entry = fileURLToPath(new URL("./engine-worker.ts", import.meta.url));
  engineWorkerSource = buildSync({
    entryPoints: [entry],
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "es2022",
    external: ["esbuild-wasm"], // required at runtime by the nested transform worker
    write: false,
  }).outputFiles[0].text;
});

function manager(vol: MemoryVolume): ProcessManager {
  const factory: EngineWorkerFactory = () => createInlineWorker(engineWorkerSource);
  return new ProcessManager(vol, factory, { maxConcurrent: 4 });
}

function collect(vol: MemoryVolume, file: string, code: string, cwd = "/app") {
  vol.writeFileSync(file, code);
  const pm = manager(vol);
  const proc = pm.spawn("node", [file.slice(cwd.length + 1)], { cwd });
  const out: string[] = [];
  const errs: string[] = [];
  proc.on("output", (d) => out.push(d as string));
  proc.on("error", (d) => errs.push(d as string));
  return { proc, out, errs };
}

describe("ProcessManager spawn (real engine in a worker)", () => {
  it("captures stdout and exits 0", async () => {
    const vol = new MemoryVolume();
    const { proc, out } = collect(vol, "/app/hello.js", `console.log("hi from worker " + (1 + 1));`);
    const code = await proc.completion;
    expect(code).toBe(0);
    expect(out.join("")).toContain("hi from worker 2");
  });

  it("honours process.exit(code)", async () => {
    const vol = new MemoryVolume();
    const { proc } = collect(vol, "/app/x.js", `console.log("bye"); process.exit(7);`);
    expect(await proc.completion).toBe(7);
  });

  it("reads + writes the MAIN thread's volume over the VFS bridge", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/input.txt", "raw");
    const { proc } = collect(
      vol,
      "/app/io.js",
      `const fs = require('fs');
       const data = fs.readFileSync('/app/input.txt', 'utf8');
       fs.writeFileSync('/app/output.txt', data.toUpperCase());`,
    );
    await proc.completion;
    // The write happened in the worker but lands on the main-thread volume.
    expect(vol.readFileSync("/app/output.txt", "utf8")).toBe("RAW");
  });

  it("requires another module off the shared volume", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/lib.js", `module.exports = (n) => n * 10;`);
    const { proc, out } = collect(vol, "/app/main.js", `const mul = require('./lib'); console.log(mul(5));`);
    await proc.completion;
    expect(out.join("")).toContain("50");
  });

  it("a thrown error exits non-zero and reports stderr", async () => {
    const vol = new MemoryVolume();
    const { proc, errs } = collect(vol, "/app/boom.js", `throw new Error("kaboom");`);
    const code = await proc.completion;
    expect(code).toBe(1);
    expect(errs.join("")).toContain("kaboom");
  });

  it("kill() terminates a running process", async () => {
    const vol = new MemoryVolume();
    // A program that would otherwise hang on a timer.
    const { proc } = collect(vol, "/app/loop.js", `setInterval(() => {}, 1000);`);
    // Wait until the worker has actually booted (state → "running" on first
    // message) instead of guessing with a fixed sleep, then kill.
    await waitFor(() => proc.state === "running", { message: "process never reached running state" });
    proc.kill();
    expect(await proc.completion).toBe(137);
  });
});

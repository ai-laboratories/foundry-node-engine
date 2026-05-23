/**
 * worker_threads.Worker (P14 worker model) — runs a VFS module in a real
 * worker. Proves the exact primitives a napi-rs v3 addon needs: bidirectional
 * parentPort messaging, workerData, a SHARED WebAssembly.Memory crossing the
 * boundary (worker mutates it, main reads it back), shared-VFS access, and
 * online/exit lifecycle. The worker entry is esbuild-bundled (the test-time
 * equivalent of production's `new Worker(new URL('./worker-thread-entry',…))`).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { MemoryVolume } from "@/memory-volume";
import { createInlineWorker } from "@/threading/inline-worker";
import { createWorkerThreads } from "@/polyfills/worker_threads";
import type { EngineWorkerFactory } from "@/threading/process-manager";

let entrySource = "";
beforeAll(() => {
  const entry = fileURLToPath(new URL("./worker-thread-entry.ts", import.meta.url));
  entrySource = buildSync({
    entryPoints: [entry],
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "es2022",
    external: ["esbuild-wasm"],
    write: false,
  }).outputFiles[0].text;
});

function wt(vol: MemoryVolume) {
  const factory: EngineWorkerFactory = () => createInlineWorker(entrySource);
  return createWorkerThreads({ vol, getCwd: () => "/app", getEnv: () => ({}), workerThreadFactory: factory });
}

describe("worker_threads.Worker", () => {
  it("runs a VFS module + echoes a message with workerData", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync(
      "/app/echo.js",
      `const { parentPort, workerData } = require('worker_threads');
       parentPort.on('message', (msg) => parentPort.postMessage({ echo: msg, wd: workerData }));`,
    );
    const w = new (wt(vol).Worker)("/app/echo.js", { workerData: 42 });
    const got = new Promise<{ echo: unknown; wd: unknown }>((res) => w.on("message", (m) => res(m as { echo: unknown; wd: unknown })));
    await new Promise<void>((res) => w.on("online", () => res()));
    w.postMessage("hi");
    expect(await got).toEqual({ echo: "hi", wd: 42 });
    await w.terminate();
  });

  it("shares a WebAssembly.Memory: worker writes, main reads back", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync(
      "/app/mem.js",
      `const { parentPort } = require('worker_threads');
       parentPort.on('message', (mem) => { new Int32Array(mem.buffer)[0] = 99; parentPort.postMessage('done'); });`,
    );
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
    const w = new (wt(vol).Worker)("/app/mem.js");
    const done = new Promise<unknown>((res) => w.on("message", res));
    await new Promise<void>((res) => w.on("online", () => res()));
    w.postMessage(memory);
    await done;
    expect(new Int32Array(memory.buffer)[0]).toBe(99); // same SAB across threads
    await w.terminate();
  });

  it("reads a file from the SHARED volume (sync VFS bridge)", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/data.txt", "from-main-volume");
    vol.writeFileSync(
      "/app/read.js",
      `const fs = require('fs'); const { parentPort } = require('worker_threads');
       parentPort.postMessage(fs.readFileSync('/app/data.txt', 'utf8'));`,
    );
    const w = new (wt(vol).Worker)("/app/read.js");
    const msg = await new Promise<unknown>((res) => w.on("message", res));
    expect(msg).toBe("from-main-volume");
    await w.terminate();
  });

  it("reports the worker's thrown error + exits", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync("/app/boom.js", `throw new Error("worker kaboom");`);
    const w = new (wt(vol).Worker)("/app/boom.js");
    const err = await new Promise<Error>((res) => w.on("error", (e) => res(e as Error)));
    expect(err.message).toContain("worker kaboom");
  });
});

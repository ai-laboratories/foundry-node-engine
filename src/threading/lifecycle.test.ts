/**
 * Observable thread/process lifecycle (threading enhancement #2).
 * ==============================================================
 *
 * `onProcessExit`/`whenIdle` (ProcessManager) + `onThreadExit`/`whenThreadsIdle`
 * (napi host) give callers real worker-pool join semantics — await all spawned
 * work draining, or react per exit — which WebContainer's API doesn't expose.
 * Verified deterministically (no fixed sleeps) via the `waitFor` helper and the
 * promises themselves.
 */
import { describe, it, expect } from "vitest";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";
import { MemoryVolume } from "@/memory-volume";
import { ProcessManager, type EngineWorkerFactory } from "@/threading/process-manager";
import { createInlineWorker } from "@/threading/inline-worker";
import { createNapiHost } from "@/polyfills/napi-wasm";

// (module (memory ...) (import wasi_thread_spawn) _start → spawn(0) drop) — a
// module whose _start spawns one short-lived thread (same fixture as the napi
// host tests).
const SPAWN_WASM = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x09, 0x02, 0x60, 0x01, 0x7f, 0x01, 0x7f, 0x60, 0x00, 0x00, 0x02, 0x28, 0x02, 0x03, 0x65,
  0x6e, 0x76, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x03, 0x01, 0x01, 0x03, 0x65, 0x6e, 0x76, 0x11, 0x77, 0x61, 0x73, 0x69, 0x5f, 0x74,
  0x68, 0x72, 0x65, 0x61, 0x64, 0x5f, 0x73, 0x70, 0x61, 0x77, 0x6e, 0x00, 0x00, 0x03, 0x02, 0x01, 0x01, 0x07, 0x0a, 0x01, 0x06, 0x5f, 0x73, 0x74,
  0x61, 0x72, 0x74, 0x00, 0x01, 0x0a, 0x09, 0x01, 0x07, 0x00, 0x41, 0x00, 0x10, 0x00, 0x1a, 0x0b,
]);

describe("napi host — observable thread lifecycle", () => {
  it("onThreadExit fires + whenThreadsIdle resolves when the spawned thread finishes", async () => {
    const host = createNapiHost(new MemoryVolume(), () => {}, () => {});
    const napi = await host.instantiateNapiModule(SPAWN_WASM, { initialPages: 1, maximumPages: 1 });
    const exited: number[] = [];
    host.onThreadExit((id) => exited.push(id));
    napi.start(); // → wasi_thread_spawn(0)
    expect(host._threadCount()).toBe(1);
    await host.whenThreadsIdle(); // join — resolves the instant the thread exits
    expect(host._threadCount()).toBe(0);
    expect(exited.length).toBe(1); // the exit fired the listener
    host.disposeThreads();
  });

  it("whenThreadsIdle resolves immediately when no threads are running", async () => {
    const host = createNapiHost(new MemoryVolume(), () => {}, () => {});
    await expect(host.whenThreadsIdle()).resolves.toBeUndefined();
  });
});

describe("ProcessManager — observable process lifecycle", () => {
  // Bundle the engine-worker once so spawn('node') runs a real worker.
  let workerSrc = "";
  function factory(): EngineWorkerFactory {
    if (!workerSrc) {
      const entry = fileURLToPath(new URL("./engine-worker.ts", import.meta.url));
      workerSrc = buildSync({ entryPoints: [entry], bundle: true, format: "cjs", platform: "node", target: "es2022", external: ["esbuild-wasm"], write: false }).outputFiles[0].text;
    }
    return () => createInlineWorker(workerSrc);
  }

  it("onProcessExit fires with pid+code, and whenIdle resolves when all processes finish", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/a.js", `process.exit(0);`);
    vol.writeFileSync("/app/b.js", `process.exit(3);`);
    const pm = new ProcessManager(vol, factory());
    const exits: Array<{ pid: number; code: number }> = [];
    pm.onProcessExit((pid, code) => exits.push({ pid, code }));

    const a = pm.spawn("node", ["/app/a.js"], { cwd: "/app" });
    const b = pm.spawn("node", ["/app/b.js"], { cwd: "/app" });
    expect(pm.list().length).toBe(2);

    await pm.whenIdle(); // join both — resolves when the table empties
    expect(pm.list().length).toBe(0);
    expect(exits.length).toBe(2);
    // Each process reported its real exit code through the listener.
    expect(exits.map((e) => e.code).sort()).toEqual([0, 3]);
    expect(await a.completion).toBe(0);
    expect(await b.completion).toBe(3);
  });

  it("whenIdle resolves immediately when nothing is running", async () => {
    const pm = new ProcessManager(new MemoryVolume(), factory());
    await expect(pm.whenIdle()).resolves.toBeUndefined();
  });
});

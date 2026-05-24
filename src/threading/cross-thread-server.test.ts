/**
 * Cross-thread server bridge (P14d) — a server a SPAWNED worker hosts is reachable
 * through the MAIN thread's registry.
 * ============================================================================
 *
 * This is the runtime topology a real dev server needs: `spawn('node', ['dev.js'])`
 * runs Vite (or any http server) in a worker with its OWN event loop, so it never
 * blocks the page; the worker announces its `listen(port)` (`server-listening`),
 * the ProcessManager mirrors it as a remote proxy in the MAIN registry, and a
 * preview request dispatched against the main registry streams across the worker
 * boundary (head → chunk* → end) and back. These tests prove that path end-to-end
 * with a real worker (esbuild-bundled engine-worker), not a mock.
 */
import { describe, it, expect } from "vitest";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";
import { MemoryVolume } from "@/memory-volume";
import { ProcessManager, type EngineWorkerFactory } from "@/threading/process-manager";
import { createInlineWorker, type InlineWorkerHandle } from "@/threading/inline-worker";
import { ServerRegistry } from "@/polyfills/net/server-registry";
import { collectStream } from "@/helpers/web-stream";

let workerSrc = "";
function workerFactory(): EngineWorkerFactory {
  if (!workerSrc) {
    const entry = fileURLToPath(new URL("./engine-worker.ts", import.meta.url));
    workerSrc = buildSync({ entryPoints: [entry], bundle: true, format: "cjs", platform: "node", target: "es2022", external: ["esbuild-wasm"], write: false }).outputFiles[0].text;
  }
  return (): InlineWorkerHandle => createInlineWorker(workerSrc);
}

const dec = (b: Uint8Array) => new TextDecoder().decode(b);
async function waitForPort(reg: ServerRegistry, port: number, ms = 5000): Promise<void> {
  const t0 = Date.now();
  while (!reg.hasHttp(port)) {
    if (Date.now() - t0 > ms) throw new Error(`timeout: port ${port} never registered in main registry`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("cross-thread server bridge (P14d)", () => {
  it("mirrors a worker-hosted http server into the main registry and dispatches to it", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync(
      "/app/server.js",
      `const http = require('http');
       http.createServer((req, res) => {
         res.writeHead(200, { 'content-type': 'text/plain' });
         res.end('hello from worker ' + req.url);
       }).listen(4567);`,
    );
    const registry = new ServerRegistry();
    const pm = new ProcessManager(vol, workerFactory(), { serverRegistry: registry });
    const proc = pm.spawn("node", ["/app/server.js"], { cwd: "/app" });

    await waitForPort(registry, 4567); // server-listening crossed the boundary
    const res = await registry.dispatch(4567, { method: "GET", url: "/ping", headers: {}, body: new Uint8Array(0) });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/plain");
    expect(dec(await collectStream(res.body))).toBe("hello from worker /ping");

    proc.kill();
    await proc.completion;
  });

  it("streams a chunked (SSE-style) worker response chunk-by-chunk across the boundary", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync(
      "/app/sse.js",
      `const http = require('http');
       http.createServer((req, res) => {
         res.writeHead(200, { 'content-type': 'text/event-stream' });
         res.write('data: one\\n\\n');
         res.write('data: two\\n\\n');
         res.end('data: three\\n\\n');
       }).listen(4568);`,
    );
    const registry = new ServerRegistry();
    const pm = new ProcessManager(vol, workerFactory(), { serverRegistry: registry });
    const proc = pm.spawn("node", ["/app/sse.js"], { cwd: "/app" });

    await waitForPort(registry, 4568);
    const res = await registry.dispatch(4568, { method: "GET", url: "/", headers: {}, body: new Uint8Array(0) });
    expect(res.statusCode).toBe(200);
    // The body arrives as a stream; draining it yields every event written.
    const text = dec(await collectStream(res.body));
    expect(text).toContain("data: one");
    expect(text).toContain("data: two");
    expect(text).toContain("data: three");

    proc.kill();
    await proc.completion;
  });

  it("tears the remote proxy down when the worker process exits", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/s.js", `require('http').createServer((_q, r) => r.end('x')).listen(4569);`);
    const registry = new ServerRegistry();
    const pm = new ProcessManager(vol, workerFactory(), { serverRegistry: registry });
    const proc = pm.spawn("node", ["/app/s.js"], { cwd: "/app" });

    await waitForPort(registry, 4569);
    expect(registry.hasHttp(4569)).toBe(true);
    proc.kill();
    await proc.completion;
    // Exit cleanup removed the mirrored server — the port is free again.
    expect(registry.hasHttp(4569)).toBe(false);
  });

  it("does not mirror servers when no main registry is wired (no-op, no throw)", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/s.js", `require('http').createServer((_q, r) => r.end('x')).listen(4570);`);
    const pm = new ProcessManager(vol, workerFactory()); // no serverRegistry
    const proc = pm.spawn("node", ["/app/s.js"], { cwd: "/app" });
    // Give the worker time to boot + announce; nothing to assert beyond "no crash".
    await new Promise((r) => setTimeout(r, 300));
    proc.kill();
    await proc.completion;
  });

  it("forwards main-thread file changes into a worker's fs.watch (P14e change feed → HMR)", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/watched.txt", "v1");
    vol.writeFileSync(
      "/app/w.js",
      `const fs = require('fs');
       fs.watch('/app/watched.txt', (event) => process.stdout.write('CHANGED:' + event + '\\n'));
       process.stdout.write('WATCHING\\n');
       setInterval(() => {}, 1e9);`, // keep the watcher process alive
    );
    const pm = new ProcessManager(vol, workerFactory());
    const proc = pm.spawn("node", ["/app/w.js"], { cwd: "/app" });
    let out = "";
    proc.on("output", (d) => (out += String(d)));

    const until = async (pred: () => boolean, ms = 5000) => {
      const t0 = Date.now();
      while (!pred()) {
        if (Date.now() - t0 > ms) throw new Error("timeout: " + out);
        await new Promise((r) => setTimeout(r, 20));
      }
    };
    await until(() => out.includes("WATCHING")); // watcher registered in the worker
    vol.writeFileSync("/app/watched.txt", "v2"); // main-thread edit
    await until(() => out.includes("CHANGED")); // forwarded across → worker fs.watch fired
    expect(out).toContain("CHANGED");

    proc.kill();
    await proc.completion;
  });
});

/**
 * Cross-thread WebSocket bridge (P14e) — a ws server a SPAWNED worker hosts is
 * reachable from a MAIN-engine ws client.
 * ============================================================================
 *
 * This is what makes Vite HMR work when the dev server runs in a worker: the
 * worker's `WebSocketServer` (HMR) is announced (`ws-listening`), the
 * ProcessManager mirrors it as a remote ws server in the MAIN registry, and each
 * accepted connection is tunnelled into the worker's real ws server — frames relay
 * both directions. (In the browser, the MAIN-side client is the page `createWsBridge`
 * opening a loopback socket for the iframe's HMR `WebSocket`.) Here we drive it with
 * a real worker + a main-engine client and assert an echo round-trips.
 */
import { describe, it, expect } from "vitest";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";
import { MemoryVolume } from "@/memory-volume";
import { ProcessManager, type EngineWorkerFactory } from "@/threading/process-manager";
import { createInlineWorker, type InlineWorkerHandle } from "@/threading/inline-worker";
import { ServerRegistry } from "@/polyfills/net/server-registry";
import { createWs } from "@/polyfills/ws";

let workerSrc = "";
function workerFactory(): EngineWorkerFactory {
  if (!workerSrc) {
    const entry = fileURLToPath(new URL("./engine-worker.ts", import.meta.url));
    workerSrc = buildSync({ entryPoints: [entry], bundle: true, format: "cjs", platform: "node", target: "es2022", external: ["esbuild-wasm"], write: false }).outputFiles[0].text;
  }
  return (): InlineWorkerHandle => createInlineWorker(workerSrc);
}

async function waitForWs(reg: ServerRegistry, port: number, ms = 5000): Promise<void> {
  const t0 = Date.now();
  while (!reg.getWsServer(port)) {
    if (Date.now() - t0 > ms) throw new Error(`timeout: ws port ${port} never registered in main registry`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("cross-thread WebSocket bridge (P14e)", () => {
  it("mirrors a worker-hosted ws server and round-trips an echo to a main-engine client", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync(
      "/app/wss.js",
      `const { WebSocketServer } = require('ws');
       const wss = new WebSocketServer({ port: 6700 });
       wss.on('connection', (ws) => { ws.on('message', (d) => ws.send('echo:' + d)); });`,
    );
    const registry = new ServerRegistry();
    const pm = new ProcessManager(vol, workerFactory(), { serverRegistry: registry });
    const proc = pm.spawn("node", ["/app/wss.js"], { cwd: "/app" });

    await waitForWs(registry, 6700); // ws-listening crossed the boundary

    // A MAIN-engine ws client (what the page bridge opens for the iframe) connects
    // to the mirrored port; the frame tunnels into the worker's server and back.
    const ws = createWs(registry);
    const client = new ws.WebSocket("ws://localhost:6700") as unknown as {
      on(e: string, cb: (...a: unknown[]) => void): void;
      send(d: string): void;
    };
    const echoed = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no echo within 4s")), 4000);
      client.on("open", () => client.send("hi"));
      client.on("message", (d) => {
        clearTimeout(timer);
        resolve(String(d));
      });
      client.on("error", (e) => reject(e as Error));
    });
    expect(echoed).toBe("echo:hi");

    proc.kill();
    await proc.completion;
  });

  it("closing the main-side client tears the worker connection down", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync(
      "/app/wss.js",
      `const { WebSocketServer } = require('ws');
       const wss = new WebSocketServer({ port: 6701 });
       wss.on('connection', (ws) => { ws.on('message', (d) => ws.send(String(d))); });`,
    );
    const registry = new ServerRegistry();
    const pm = new ProcessManager(vol, workerFactory(), { serverRegistry: registry });
    const proc = pm.spawn("node", ["/app/wss.js"], { cwd: "/app" });
    await waitForWs(registry, 6701);

    const ws = createWs(registry);
    const client = new ws.WebSocket("ws://localhost:6701") as unknown as {
      on(e: string, cb: (...a: unknown[]) => void): void;
      close(): void;
      readyState: number;
    };
    await new Promise<void>((resolve) => client.on("open", () => resolve()));
    const closed = new Promise<void>((resolve) => client.on("close", () => resolve()));
    client.close();
    await closed; // the close propagated (no hang) — bridge cleaned up

    proc.kill();
    await proc.completion;
  });
});

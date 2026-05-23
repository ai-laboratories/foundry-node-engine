/**
 * P14c — HMR mechanism (Stage 3.5, beyond-parity).
 * =================================================
 *
 * The payoff phase: HMR = a dev server's hot-update messages over the P14b
 * WebSocket bridge + the existing chokidar file-watch. This pins the MECHANISM
 * headlessly (the real framework dev servers — Vite/React/Next — are heavy
 * installs verified live in a real browser per CRR6, see `examples/`):
 *
 *   1. a REAL in-engine dev server (`http` + `chokidar` + `ws`, run via
 *      `fp.run` on the main engine so the proxy + WS bridge can see it) serves a
 *      page + an HMR client and opens an HMR `ws` channel;
 *   2. `fp.request()` proves the page is served (no SW needed — P14a pattern);
 *   3. `createWsBridge` (P14b) connects a client to the HMR channel headlessly;
 *   4. a file edit through `fp.fs` fires the dev server's chokidar watcher, which
 *      broadcasts a hot-update frame — and we observe it arrive over the bridge.
 *
 * That is the whole HMR loop (watch → update message → bridged socket → client),
 * exercised with the engine's real modules, no mocks. Real Vite's HMR client
 * connects over the exact same bridged socket; this proves the transport carries
 * it.
 */
import { describe, it, expect } from "vitest";
import { FoundryNodeEngine } from "@/sdk/foundry-node-engine";
import { createWsBridge, type WsBridgeMessage } from "@/ws-bridge";
import { collectStream } from "@/helpers/web-stream";

const dec = (b?: Uint8Array) => new TextDecoder().decode(b);
// A flush — chokidar/ws emit on queueMicrotask + the watcher's onGlobalChange is
// synchronous, so a couple of macrotask ticks settle the whole loop.
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

// A real, minimal HMR dev server — a normal source file (this is what a hand
// dev server, or Vite's, does): serve a page with an HMR client, watch the
// source dir, and push an `update` frame over a `ws` channel on every change.
const DEV_SERVER = `
const http = require('http');
const fs = require('fs');
const chokidar = require('chokidar');
const { WebSocketServer } = require('ws');

// Page served on :5173 — embeds the HMR client + the current module source.
http.createServer((req, res) => {
  if (req.url === '/src/app.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    return res.end(fs.readFileSync('/app/src/app.js'));
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<!doctype html><html><head>' +
    '<script type="module">' +
    // The HMR client: connect to the HMR ws channel, swap the module on update.
    'const ws = new WebSocket("ws://localhost:24678");' +
    'ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.type === "update") import("/src/app.js?t=" + m.ts); };' +
    '</script>' +
    '</head><body><div id="app"></div><script type="module" src="/src/app.js"></script></body></html>');
}).listen(5173);

// The HMR ws channel on :24678 (Vite uses a dedicated HMR port too).
const hmr = new WebSocketServer({ port: 24678 });
hmr.on('connection', (ws) => { ws.send(JSON.stringify({ type: 'connected' })); });

// Watch the source dir; on a change, broadcast a hot-update to every client.
chokidar.watch('/app/src').on('change', (path) => {
  const msg = JSON.stringify({ type: 'update', path: path, ts: Date.now() });
  for (const client of hmr.clients) client.send(msg);
});
`;

describe("P14c — HMR mechanism (dev server + chokidar + WS bridge, headless)", () => {
  async function bootDevServer() {
    const fp = await FoundryNodeEngine.boot({
      files: {
        "/app/devserver.js": DEV_SERVER,
        "/app/src/app.js": `document.getElementById('app').textContent = 'v1';`,
      },
    });
    fp.run("/app/devserver.js");
    await tick(); // let both servers register + chokidar's initial scan settle
    return fp;
  }

  it("serves the page with an HMR client (via fp.request — no SW)", async () => {
    const fp = await bootDevServer();
    const res = await fp.request(5173, { path: "/" });
    expect(res.statusCode).toBe(200);
    const html = dec(await collectStream(res.body));
    // The HMR client connects over a WebSocket — which the P14b bridge carries.
    expect(html).toContain('new WebSocket("ws://localhost:24678")');
    expect(html).toContain('m.type === "update"');
    fp.dispose();
  });

  it("a file edit fires the watcher → a hot-update arrives over the WS bridge", async () => {
    const fp = await bootDevServer();
    // Connect an HMR client to the dev server's ws channel through the bridge
    // (exactly how the previewed iframe's window.WebSocket reaches it).
    const bridge = createWsBridge(fp.getEngine().getWsModule());
    const posted: WsBridgeMessage[] = [];
    const post = (m: WsBridgeMessage) => posted.push(m);
    bridge({ type: "ws:open", socketId: "hmr", port: 24678 }, post);
    await tick();
    expect(posted.some((m) => m.type === "ws:open-ack")).toBe(true);
    // The server greets a new client; first frame is `connected`.
    const greeting = posted.find((m) => m.type === "ws:message");
    expect(greeting && greeting.type === "ws:message" && JSON.parse(String(greeting.data)).type).toBe("connected");

    // Edit a watched source file → chokidar `change` → server broadcasts `update`.
    posted.length = 0;
    fp.fs.writeFileSync("/app/src/app.js", `document.getElementById('app').textContent = 'v2';`);
    await tick();
    await tick();
    const update = posted.find((m) => m.type === "ws:message" && JSON.parse(String(m.data)).type === "update");
    expect(update).toBeTruthy();
    if (update && update.type === "ws:message") {
      const payload = JSON.parse(String(update.data));
      expect(payload.path).toBe("/app/src/app.js"); // the changed module
      expect(typeof payload.ts).toBe("number"); // a fresh timestamp → cache-bust import
    }
    // And the served module now reflects the edit (full-reload fallback parity).
    const res = await fp.request(5173, { path: "/src/app.js" });
    expect(dec(await collectStream(res.body))).toContain("'v2'");
    fp.dispose();
  });

  it("delivers the same hot-update to multiple connected HMR clients", async () => {
    const fp = await bootDevServer();
    const bridge = createWsBridge(fp.getEngine().getWsModule());
    const a: WsBridgeMessage[] = [];
    const b: WsBridgeMessage[] = [];
    bridge({ type: "ws:open", socketId: "a", port: 24678 }, (m) => a.push(m));
    bridge({ type: "ws:open", socketId: "b", port: 24678 }, (m) => b.push(m));
    await tick();
    a.length = 0;
    b.length = 0;
    fp.fs.writeFileSync("/app/src/app.js", `document.getElementById('app').textContent = 'v3';`);
    await tick();
    await tick();
    const isUpdate = (arr: WsBridgeMessage[]) => arr.some((m) => m.type === "ws:message" && JSON.parse(String(m.data)).type === "update");
    expect(isUpdate(a)).toBe(true);
    expect(isUpdate(b)).toBe(true);
    fp.dispose();
  });
});

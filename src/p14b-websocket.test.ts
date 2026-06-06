/**
 * P14b — WebSocket bridge tests (Stage 3.5, beyond-parity).
 * =========================================================
 *
 * Plan line 214 names the cases: *"browser `new WebSocket(...)` round-trips to an
 * in-engine `ws` server; close/error propagation; multiple sockets per preview."*
 *
 * The full chain (iframe shim → SW → bridge → in-engine ws) needs a REAL browser
 * to run end-to-end (CRR6: headless Chromium's virtual-time freezes SAB + service
 * workers — same constraint as P14a's SSE). So these headless tests pin every
 * unit the chain is built from:
 *   - `resolveWsPort` — the SW's affinity/port resolution (mirrors fetch routing);
 *   - `buildServiceWorker()` — the SW source relays `ws:*` both directions;
 *   - `WEBSOCKET_SHIM` — the injected `window.WebSocket` interceptor (shape +
 *     valid JS) and that the proxy injects it into served HTML;
 *   - `createWsBridge` — the page-side bridge round-trips frames against a REAL
 *     in-engine `ws` server (open-ack, echo, close, error, multiple sockets).
 * The real-browser proof is `examples/ws-echo` (manual, per CRR6).
 */
import { describe, it, expect } from "vitest";
import {
  buildServiceWorker,
  resolveWsPort,
} from "@/service-worker";
import { createWsBridge, type WsBridgeMessage } from "@/ws-bridge";
import { WEBSOCKET_SHIM, RequestProxy, previewUrl, type ProxyRequest } from "@/request-proxy";
import { collectStream } from "@/helpers/web-stream";
import { ServerRegistry, type VirtualResponse } from "@/polyfills/net/server-registry";
import { createWs } from "@/polyfills/ws";

// A microtask/timer flush — the in-engine ws emits open/message/close via
// queueMicrotask, so wait a tick before asserting the bridge's posted replies.
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe("resolveWsPort (SW affinity routing for WebSockets)", () => {
  it("an explicit DIFFERENT port in the URL wins (an app's own second server)", () => {
    expect(resolveWsPort("ws://localhost:3000/socket", 5173)).toBe(3000);
    expect(resolveWsPort("wss://example.test:24678/hmr", null)).toBe(24678);
  });
  it("falls back to the client's active preview port (affinity)", () => {
    expect(resolveWsPort("ws://localhost/socket", 5173)).toBe(5173);
    expect(resolveWsPort("/socket", 3000)).toBe(3000); // relative → no explicit port
  });
  it("null when neither an explicit port nor an active port is known", () => {
    expect(resolveWsPort("ws://localhost/socket", null)).toBeNull();
    expect(resolveWsPort("not a url", null)).toBeNull();
  });
  it("a ws to the iframe's OWN origin routes to the preview port, not the host port (Vite HMR fix)", () => {
    // The preview iframe lives at the studio host (e.g. :4400) but is backed by a
    // dev server on :5173. Vite's HMR client connects same-origin first → :4400,
    // which is NOT an engine server. selfHost-awareness routes it to :5173 so the
    // FIRST attempt succeeds (no "Direct websocket connection fallback" error).
    expect(resolveWsPort("ws://localhost:4400/", 5173, "localhost:4400")).toBe(5173);
    expect(resolveWsPort("ws://localhost:4400/?token=abc", 5173, "localhost:4400")).toBe(5173);
    // A genuinely different port is still honoured even with selfHost set.
    expect(resolveWsPort("ws://localhost:3000/x", 5173, "localhost:4400")).toBe(3000);
    // The real dev-server port (the old fallback target) still resolves to itself.
    expect(resolveWsPort("ws://localhost:5173/", 5173, "localhost:4400")).toBe(5173);
  });
});

describe("buildServiceWorker — WebSocket relay (P14b)", () => {
  const src = buildServiceWorker();
  it("embeds resolveWsPort verbatim (single source, no drift)", () => {
    expect(src).toContain("function resolveWsPort");
  });
  it("relays the iframe→bridge ws:open/send/close and bridge→iframe replies", () => {
    expect(src).toContain("wsClients"); // socketId → owning iframe client
    expect(src).toContain("'ws:open'");
    expect(src).toContain("'ws:send'");
    expect(src).toContain("'ws:close'");
    expect(src).toContain("'ws:error'"); // loud no-route reject
    expect(src).toContain("resolveWsPort(data.url"); // affinity resolution at open
    expect(src).toContain("event.source.id"); // client→port affinity key
  });
  it("is still syntactically valid JavaScript with the WS additions", () => {
    expect(() => new Function(src)).not.toThrow();
  });
});

describe("WEBSOCKET_SHIM — the injected window.WebSocket interceptor", () => {
  it("replaces window.WebSocket and tunnels frames over the service worker", () => {
    expect(WEBSOCKET_SHIM).toContain("window.WebSocket = FPWebSocket");
    expect(WEBSOCKET_SHIM).toContain("extends EventTarget"); // faithful WS interface
    expect(WEBSOCKET_SHIM).toContain("navigator.serviceWorker");
    expect(WEBSOCKET_SHIM).toContain("ws:open");
    expect(WEBSOCKET_SHIM).toContain("ws:send");
    expect(WEBSOCKET_SHIM).toContain("binaryType");
    expect(WEBSOCKET_SHIM).toContain("selfHost: location.host"); // origin-aware HMR routing
  });
  it("is syntactically valid JavaScript", () => {
    expect(() => new Function(WEBSOCKET_SHIM)).not.toThrow();
  });
  it("is injected into served preview HTML (so it runs before app scripts)", async () => {
    // A registry with a trivial HTML server; the proxy must inject the shim.
    const reg = new ServerRegistry();
    const html = "<html><head></head><body>app</body></html>";
    reg.listenHttp(3000, {
      dispatch: async (): Promise<VirtualResponse> => ({
        statusCode: 200,
        statusMessage: "OK",
        headers: { "content-type": "text/html" },
        body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(html)); c.close(); } }),
      }),
    });
    const proxy = new RequestProxy({ resolveRegistry: () => reg });
    const res = await proxy.handle({ method: "GET", url: previewUrl(3000, "/"), headers: {}, body: new Uint8Array(0) });
    const out = new TextDecoder().decode(await collectStream(res.body));
    expect(out).toContain("window.WebSocket = FPWebSocket");
    expect(out).toContain("data-fp-preview"); // wrapped in the injected tag
  });
});

describe("createWsBridge — round-trip against a real in-engine ws server", () => {
  // Build a shared registry + ws module; the bridge and the app's server both
  // use it (exactly how getWsModule() returns the engine's instance).
  function setup() {
    const reg = new ServerRegistry();
    const ws = createWs(reg);
    const bridge = createWsBridge(ws);
    const posted: WsBridgeMessage[] = [];
    const post = (m: WsBridgeMessage) => posted.push(m);
    return { reg, ws, bridge, posted, post };
  }

  it("opens, round-trips a frame to an echo server, and closes (the plan's headline case)", async () => {
    const { ws, bridge, posted, post } = setup();
    // An in-engine echo server (what a previewed app would run).
    const wss = new ws.WebSocketServer({ port: 8080 });
    wss.on("connection", (...a: unknown[]) => {
      const sock = a[0] as { on(e: string, cb: (m: unknown) => void): void; send(d: string): void };
      sock.on("message", (m) => sock.send("echo:" + m));
    });

    bridge({ type: "ws:open", socketId: "s1", port: 8080 }, post);
    await tick();
    expect(posted.find((m) => m.type === "ws:open-ack" && m.socketId === "s1")).toBeTruthy();

    bridge({ type: "ws:send", socketId: "s1", data: "hi" }, post);
    await tick();
    const msg = posted.find((m) => m.type === "ws:message");
    expect(msg && msg.type === "ws:message" && msg.data).toBe("echo:hi");

    bridge({ type: "ws:close", socketId: "s1", code: 1000, reason: "bye" }, post);
    await tick();
    expect(posted.some((m) => m.type === "ws:close" && m.socketId === "s1")).toBe(true);
  });

  it("propagates a server-initiated close back to the iframe", async () => {
    const { ws, bridge, posted, post } = setup();
    const wss = new ws.WebSocketServer({ port: 8081 });
    wss.on("connection", (...a: unknown[]) => {
      const sock = a[0] as { on(e: string, cb: (m: unknown) => void): void; close(): void };
      sock.on("message", () => sock.close()); // server closes on first frame
    });
    bridge({ type: "ws:open", socketId: "s2", port: 8081 }, post);
    await tick();
    bridge({ type: "ws:send", socketId: "s2", data: "trigger" }, post);
    await tick();
    expect(posted.some((m) => m.type === "ws:close" && m.socketId === "s2")).toBe(true);
  });

  it("propagates a connection error (no server on the port) as ws:error", async () => {
    const { bridge, posted, post } = setup();
    bridge({ type: "ws:open", socketId: "s3", port: 9999 }, post); // nothing listens
    await tick();
    const err = posted.find((m) => m.type === "ws:error" && m.socketId === "s3");
    expect(err).toBeTruthy();
    if (err && err.type === "ws:error") expect(err.message).toMatch(/ECONNREFUSED/);
  });

  it("dials the SW-RESOLVED port, not the url's own port (Vite HMR connects first try)", async () => {
    const { ws, bridge, posted, post } = setup();
    // The dev server (e.g. Vite's HMR ws) lives on the resolved port 8082.
    const wss = new ws.WebSocketServer({ port: 8082 });
    wss.on("connection", (...a: unknown[]) => {
      const sock = a[0] as { on(e: string, cb: (m: unknown) => void): void; send(d: string): void };
      sock.on("message", (m) => sock.send("echo:" + m));
    });
    // Vite's HMR client first tries the PAGE origin (:4400 — no engine server),
    // but the SW resolved this socket to the dev port (8082). The bridge must dial
    // 8082 (preserving the url's path/`?token`), so the FIRST attempt connects and
    // Vite never logs "Direct websocket connection fallback". Before the fix the
    // bridge used the url verbatim → dialed :4400 → ws:error → fallback.
    bridge({ type: "ws:open", socketId: "h1", port: 8082, url: "ws://localhost:4400/?token=abc", protocol: "vite-hmr" }, post);
    await tick();
    expect(posted.some((m) => m.type === "ws:open-ack" && m.socketId === "h1")).toBe(true);
    expect(posted.some((m) => m.type === "ws:error")).toBe(false);
    bridge({ type: "ws:send", socketId: "h1", data: "ping" }, post);
    await tick();
    const msg = posted.find((m) => m.type === "ws:message");
    expect(msg && msg.type === "ws:message" && msg.data).toBe("echo:ping");
  });

  it("supports multiple independent sockets per preview", async () => {
    const { ws, bridge, posted, post } = setup();
    const wss = new ws.WebSocketServer({ port: 8082 });
    wss.on("connection", (...a: unknown[]) => {
      const sock = a[0] as { on(e: string, cb: (m: unknown) => void): void; send(d: string): void };
      sock.on("message", (m) => sock.send("pong:" + m));
    });
    bridge({ type: "ws:open", socketId: "a", port: 8082 }, post);
    bridge({ type: "ws:open", socketId: "b", port: 8082 }, post);
    await tick();
    bridge({ type: "ws:send", socketId: "a", data: "1" }, post);
    bridge({ type: "ws:send", socketId: "b", data: "2" }, post);
    await tick();
    const aMsg = posted.find((m) => m.type === "ws:message" && m.socketId === "a");
    const bMsg = posted.find((m) => m.type === "ws:message" && m.socketId === "b");
    expect(aMsg && aMsg.type === "ws:message" && aMsg.data).toBe("pong:1");
    expect(bMsg && bMsg.type === "ws:message" && bMsg.data).toBe("pong:2");
    // The two sockets stay distinct (server tracked both connections).
    expect(wss.clients.size).toBe(2);
  });

  it("round-trips a binary frame (Uint8Array) unchanged", async () => {
    const { ws, bridge, posted, post } = setup();
    const wss = new ws.WebSocketServer({ port: 8083 });
    wss.on("connection", (...a: unknown[]) => {
      const sock = a[0] as { on(e: string, cb: (m: unknown) => void): void; send(d: Uint8Array): void };
      sock.on("message", (m) => sock.send(m as Uint8Array)); // echo bytes
    });
    bridge({ type: "ws:open", socketId: "bin", port: 8083 }, post);
    await tick();
    const payload = new Uint8Array([1, 2, 3, 250]);
    bridge({ type: "ws:send", socketId: "bin", data: payload }, post);
    await tick();
    const msg = posted.find((m) => m.type === "ws:message");
    expect(msg && msg.type === "ws:message" && msg.data).toEqual(payload);
  });
});

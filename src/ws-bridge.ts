/**
 * ws-bridge — the page-side half of the WebSocket bridge (P14b).
 * ==============================================================
 *
 * A previewed iframe cannot reach the in-engine `ws` server: the browser has no
 * socket, AND a service worker can NOT intercept a WebSocket handshake (the SW
 * `fetch` event never fires for `new WebSocket(...)`). So the preview pipeline
 * tunnels WebSocket frames the same way it tunnels HTTP (P12/P14a):
 *
 *   iframe `window.WebSocket` shim   (request-proxy.ts `WEBSOCKET_SHIM`)
 *        │  postMessage to navigator.serviceWorker.controller
 *        ▼
 *   service worker   (service-worker.ts) — resolves the target engine port via
 *        │  client→port affinity (same map as the fetch routing), relays over
 *        │  the runtime `MessagePort`
 *        ▼
 *   THIS bridge      — opens an in-engine `ws` *client* socket per iframe socket
 *        │  and shuttles frames between it and the iframe
 *        ▼
 *   in-engine `ws` server   (polyfills/ws.ts, same ServerRegistry)
 *
 * Mirrors `createProxyBridge` (the HTTP bridge): the page wires this onto its end
 * of the same `MessagePort` it transferred to the SW, dispatching `ws:*` messages
 * here and HTTP request messages to the proxy bridge.
 *
 * REUSE, NO REINVENTION: the bridge opens an ordinary in-engine `ws.WebSocket`
 * client (the very same loopback the in-engine `ws` polyfill already implements).
 * The iframe's real socket is just the "network peer" of that in-engine client —
 * so all the connection/accept/close/error mechanics are the existing ws code,
 * not a parallel implementation.
 */

import type { FoundryWs } from "./polyfills/ws";

/** A WebSocket-bridge message carried over the runtime `MessagePort`.
 *
 *  Inbound (SW → bridge, originating in the iframe shim): `ws:open` / `ws:send`
 *  / `ws:close`. Outbound (bridge → SW → iframe): `ws:open-ack` / `ws:message`
 *  / `ws:close` / `ws:error`. `socketId` is a globally-unique id minted by the
 *  iframe shim (so two previews never collide). `data` is a text or binary frame. */
export type WsBridgeMessage =
  | { type: "ws:open"; socketId: string; port: number; url?: string; protocol?: string }
  | { type: "ws:send"; socketId: string; data: string | Uint8Array }
  | { type: "ws:close"; socketId: string; code: number; reason: string }
  | { type: "ws:open-ack"; socketId: string }
  | { type: "ws:message"; socketId: string; data: string | Uint8Array }
  | { type: "ws:error"; socketId: string; message: string };

/** One end of an in-engine ws connection (the subset the bridge drives). */
interface EngineWsSocket {
  readyState: number;
  on(event: string, cb: (...args: unknown[]) => void): unknown;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
}
interface EngineWsCtor {
  new (url?: string, protocols?: string | string[]): EngineWsSocket;
}

/**
 * Build the page-side WS bridge handler. Pass the engine's own `ws` module
 * (`fp.getEngine().getWsModule()`) so the in-engine client sockets register
 * against the SAME `ServerRegistry` the previewed app's `ws` server listens on.
 *
 * Returns `(data, post)` — call it with each `ws:*` message the SW relays; it
 * posts the reply frames back through `post` (which the page sends to the SW).
 */
export function createWsBridge(
  ws: FoundryWs,
): (data: WsBridgeMessage, post: (msg: WsBridgeMessage) => void) => void {
  // One in-engine client socket per live iframe socket, keyed by the shim's id.
  const sockets = new Map<string, EngineWsSocket>();
  const WebSocketCtor = ws.WebSocket as unknown as EngineWsCtor;

  return (data, post) => {
    if (data.type === "ws:open") {
      // Open an in-engine client to the port the SW RESOLVED for this socket
      // (`data.port`), preserving the original path + query (Vite's HMR `?token=…`)
      // and subprotocol ('vite-hmr') so the upgrade handshake validates exactly as
      // the iframe's socket would. Dialing `data.url` VERBATIM instead would use the
      // url's own port — and Vite's HMR client first tries the PAGE origin (e.g.
      // :4400, the host page's port), which has no in-engine server, so it errors
      // and Vite logs "Direct websocket connection fallback" before retrying the
      // direct target. Pinning to the resolved engine port makes that first attempt
      // land on the dev server (:5173) and connect cleanly. A port with no ws
      // server / upgrade handler still emits `error` (ECONNREFUSED) → ws:error below.
      let url = `ws://localhost:${data.port}`;
      if (data.url) {
        try {
          const u = new URL(data.url);
          url += u.pathname + u.search;
        } catch {
          // unparseable original url → keep the bare resolved-port url
        }
      }
      const client = new WebSocketCtor(url, data.protocol);
      sockets.set(data.socketId, client);
      client.on("open", () => post({ type: "ws:open-ack", socketId: data.socketId }));
      client.on("message", (frame) => post({ type: "ws:message", socketId: data.socketId, data: frame as string | Uint8Array }));
      client.on("close", (code, reason) => {
        sockets.delete(data.socketId);
        post({ type: "ws:close", socketId: data.socketId, code: (code as number) ?? 1000, reason: (reason as string) ?? "" });
      });
      client.on("error", (err) => {
        // The in-engine client emits `error` (not `close`) on a refused connect;
        // the iframe shim treats ws:error as terminal (fires onerror + onclose).
        sockets.delete(data.socketId);
        post({ type: "ws:error", socketId: data.socketId, message: (err as Error)?.message ?? "WebSocket error" });
      });
      return;
    }
    if (data.type === "ws:send") {
      // The iframe sent a frame → forward to the in-engine server via the client.
      sockets.get(data.socketId)?.send(data.data);
      return;
    }
    if (data.type === "ws:close") {
      // The iframe closed → close the in-engine client. Its `close` handler (above)
      // posts the ws:close back so the shim fires its `close` event (one path).
      sockets.get(data.socketId)?.close(data.code, data.reason);
      return;
    }
    // ws:open-ack / ws:message / ws:error are outbound-only (bridge → iframe);
    // they never arrive here, so there is nothing to handle (no silent fallback).
  };
}

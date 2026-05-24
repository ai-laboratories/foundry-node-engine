/**
 * ws — the `ws` package for FoundryNodeEngine, as in-process loopback WebSockets.
 * ========================================================================
 *
 * Vite/Next HMR + many dev tools use `ws`. No real sockets in the browser, so
 * a `WebSocketServer({ port })` registers in the engine registry and a client
 * `new WebSocket('ws://localhost:port')` is wired to a paired server-side
 * socket: `send()` on one fires `message` on the other. Mirrors the `ws` API
 * (readyState, on('open'|'message'|'close'), send, close).
 *
 * Engine-specific (uses the engine's registry + process keep-alive).
 */

import { EventEmitter } from "./events";
import type { ServerRegistry } from "./net/server-registry";
import { WsUpgradeSocket, randomWebSocketKey } from "./ws-upgrade-socket";

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

export function createWs(registry: ServerRegistry) {
  /** One end of a WebSocket connection. `peer` is the other end. */
  class WebSocket extends EventEmitter {
    static readonly CONNECTING = CONNECTING;
    static readonly OPEN = OPEN;
    static readonly CLOSING = CLOSING;
    static readonly CLOSED = CLOSED;
    readyState: number = CONNECTING;
    peer: WebSocket | null = null;
    protocol = ""; // negotiated subprotocol (e.g. Vite's 'vite-hmr')
    reqUrl = ""; // the full connect URL (path+query, e.g. Vite's `?token=…`) — carried so a cross-thread bridge can replay it into the worker's upgrade handshake
    // When this client reached its server via an http `upgrade` (a real bundled `ws`
    // server, e.g. Vite HMR), frames route through this framing socket, not `peer`.
    _sink: WsUpgradeSocket | null = null;

    // `new WebSocket(url, protocols)` (client). Server-side instances are created
    // without a url by the server when accepting a connection.
    constructor(url?: string, protocols?: string | string[]) {
      super();
      this.protocol = Array.isArray(protocols) ? (protocols[0] ?? "") : (protocols ?? "");
      if (url) this.connectClient(url);
    }

    connectClient(url: string): void {
      const u = new URL(url);
      const port = Number(u.port) || 80;
      const server = registry.getWsServer(port);
      if (server) {
        const serverSide = new WebSocket();
        serverSide.protocol = this.protocol;
        serverSide.reqUrl = url;
        this.peer = serverSide;
        serverSide.peer = this;
        queueMicrotask(() => {
          this.readyState = OPEN;
          serverSide.readyState = OPEN;
          server.acceptWs(serverSide); // server emits 'connection'
          this.emit("open");
        });
        return;
      }
      // No standalone ws server — try the HTTP server's `upgrade` handshake on this
      // port. Vite HMR rides the http server: `WebSocketServer({ noServer:true })` +
      // `httpServer.on('upgrade', …)`. Synthesize the upgrade request + a carrier
      // "socket" holding this client; the http server's `upgrade` handler routes it
      // to WebSocketServer.handleUpgrade (below), which links us to a server socket.
      const httpServer = registry.getHttpServer(port) as unknown as { listenerCount?(e: string): number; emit?(e: string, ...a: unknown[]): boolean } | undefined;
      if (httpServer && typeof httpServer.listenerCount === "function" && httpServer.listenerCount("upgrade") > 0) {
        // Hand the http server's `upgrade` handler a real framing socket so a bundled
        // `ws` server (Vite HMR) completes the RFC-6455 handshake against it; frames
        // route through `_sink` (see send/close). Include the headers `ws` validates.
        const sink = new WsUpgradeSocket(this);
        this._sink = sink;
        const headers: Record<string, string> = {
          upgrade: "websocket",
          connection: "Upgrade",
          host: `localhost:${port}`,
          "sec-websocket-version": "13",
          "sec-websocket-key": randomWebSocketKey(),
        };
        if (this.protocol) headers["sec-websocket-protocol"] = this.protocol;
        httpServer.emit!("upgrade", { method: "GET", url: u.pathname + u.search, headers }, sink, new Uint8Array(0));
        // If no handler accepted (e.g. subprotocol mismatch) the socket got no
        // handshake write → still CONNECTING → refuse.
        queueMicrotask(() => {
          if (this.readyState === CONNECTING) {
            this._sink = null;
            this.emit("error", Object.assign(new Error(`ws upgrade refused ${url}`), { code: "ECONNREFUSED" }));
          }
        });
        return;
      }
      queueMicrotask(() => this.emit("error", Object.assign(new Error(`connect ECONNREFUSED ${url}`), { code: "ECONNREFUSED" })));
    }

    send(data: string | Uint8Array): void {
      if (this.readyState !== OPEN) return;
      if (this._sink) {
        this._sink.sendFromClient(data); // framed → the real `ws` server (upgrade path)
        return;
      }
      if (!this.peer) return;
      queueMicrotask(() => this.peer?.emit("message", data));
    }
    close(code = 1000, reason = ""): void {
      if (this.readyState === CLOSED) return;
      this.readyState = CLOSED;
      if (this._sink) {
        this._sink.closeFromClient(code, reason); // send a close frame to the `ws` server
        queueMicrotask(() => this.emit("close", code, reason));
        return;
      }
      queueMicrotask(() => {
        this.peer && (this.peer.readyState = CLOSED);
        this.peer?.emit("close", code, reason);
        this.emit("close", code, reason);
      });
    }
    // Browser-style aliases so code using onmessage/onopen also works.
    set onmessage(fn: (e: { data: unknown }) => void) {
      this.on("message", (d) => fn({ data: d }));
    }
    set onopen(fn: () => void) {
      this.on("open", fn);
    }
    set onclose(fn: () => void) {
      this.on("close", fn);
    }
  }

  /** `new WebSocketServer({ port })` — emits `connection(ws)` per client.
   *
   *  `{ noServer: true }` (Vite HMR): does NOT bind a port — the owner wires
   *  `httpServer.on('upgrade', (req, sock, head) => wss.handleUpgrade(...))`, and
   *  our http-upgrade path (WebSocket.connectClient) drives that handler. */
  class WebSocketServer extends EventEmitter {
    readonly clients = new Set<WebSocket>();
    port: number;
    // `_`-prefixed (public) not `private`: this class is exported, and TS can't emit
    // a .d.ts for an exported anonymous class with private/protected members (TS4094).
    _noServer: boolean;
    constructor(options: { port?: number; noServer?: boolean; server?: { address(): { port: number } | null } } = {}, cb?: () => void) {
      super();
      this._noServer = !!options.noServer;
      this.port = options.port ?? options.server?.address()?.port ?? 0;
      const track = (ws: WebSocket): void => {
        this.clients.add(ws);
        ws.on("close", () => this.clients.delete(ws));
      };
      if (!this._noServer) {
        registry.listenWs(this.port, {
          acceptWs: (serverSide) => {
            const ws = serverSide as WebSocket;
            track(ws);
            this.emit("connection", ws);
          },
        }); // registry onListen hook handles keep-alive
      }
      this._track = track;
      queueMicrotask(() => {
        this.emit("listening");
        cb?.();
      });
    }
    _track!: (ws: WebSocket) => void;
    /** `ws`'s upgrade entry point. Our loopback carries the connecting client on
     *  the synthesized `socket` (`__fpClient`); we link it to a fresh server-side
     *  socket and hand that to `cb` (where the caller emits 'connection'). No real
     *  WebSocket framing — reuses the in-engine loopback (send→peer.emit). */
    handleUpgrade(req: { headers?: Record<string, string> }, socket: { __fpClient?: WebSocket }, _head: unknown, cb: (ws: WebSocket, req: unknown) => void): void {
      const client = socket?.__fpClient;
      const serverSide = new WebSocket();
      serverSide.protocol = req?.headers?.["sec-websocket-protocol"] ?? "";
      if (client) {
        // In-engine peer → link the loopback directly (no framing). Clear the
        // client's framing sink so its send()/close() use the loopback `peer`.
        client._sink = null;
        client.peer = serverSide;
        serverSide.peer = client;
      }
      this._track(serverSide);
      queueMicrotask(() => {
        if (client) client.readyState = OPEN;
        serverSide.readyState = OPEN;
        cb(serverSide, req); // caller does `wss.emit('connection', ws, req)`
        if (client) client.emit("open");
      });
    }
    close(cb?: () => void): void {
      if (!this._noServer) registry.close(this.port); // onClose hook unrefs the process
      for (const c of this.clients) c.close();
      this.emit("close");
      cb?.();
    }
  }

  // `ws` exports WebSocket as default + WebSocketServer (aka Server).
  return { WebSocket, WebSocketServer, Server: WebSocketServer, default: WebSocket };
}

export type FoundryWs = ReturnType<typeof createWs>;

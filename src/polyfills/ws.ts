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

    // `new WebSocket(url)` (client). Server-side instances are created without
    // a url by the server when accepting a connection.
    constructor(url?: string) {
      super();
      if (url) this.connectClient(url);
    }

    connectClient(url: string): void {
      const port = Number(new URL(url).port) || 80;
      const server = registry.getWsServer(port);
      if (!server) {
        queueMicrotask(() => this.emit("error", Object.assign(new Error(`connect ECONNREFUSED ${url}`), { code: "ECONNREFUSED" })));
        return;
      }
      const serverSide = new WebSocket();
      this.peer = serverSide;
      serverSide.peer = this;
      queueMicrotask(() => {
        this.readyState = OPEN;
        serverSide.readyState = OPEN;
        server.acceptWs(serverSide); // server emits 'connection'
        this.emit("open");
      });
    }

    send(data: string | Uint8Array): void {
      if (this.readyState !== OPEN || !this.peer) return;
      queueMicrotask(() => this.peer?.emit("message", data));
    }
    close(code = 1000, reason = ""): void {
      if (this.readyState === CLOSED) return;
      this.readyState = CLOSED;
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

  /** `new WebSocketServer({ port })` — emits `connection(ws)` per client. */
  class WebSocketServer extends EventEmitter {
    readonly clients = new Set<WebSocket>();
    port: number;
    constructor(options: { port?: number; server?: { address(): { port: number } | null } } = {}, cb?: () => void) {
      super();
      this.port = options.port ?? options.server?.address()?.port ?? 0;
      registry.listenWs(this.port, {
        acceptWs: (serverSide) => {
          const ws = serverSide as WebSocket;
          this.clients.add(ws);
          ws.on("close", () => this.clients.delete(ws));
          this.emit("connection", ws);
        },
      }); // registry onListen hook handles keep-alive
      queueMicrotask(() => {
        this.emit("listening");
        cb?.();
      });
    }
    close(cb?: () => void): void {
      registry.close(this.port); // onClose hook unrefs the process
      for (const c of this.clients) c.close();
      this.emit("close");
      cb?.();
    }
  }

  // `ws` exports WebSocket as default + WebSocketServer (aka Server).
  return { WebSocket, WebSocketServer, Server: WebSocketServer, default: WebSocket };
}

export type FoundryWs = ReturnType<typeof createWs>;

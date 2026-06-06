/**
 * net — Node's `net` (TCP) for FoundryNodeEngine, as in-process loopback.
 * ================================================================
 *
 * No real TCP in the browser, so `net` is loopback only: a `net.Server` listens
 * on a port (registry), and `net.connect(port)` wires a paired Socket to it.
 * Writing to one end emits `data` on the other — enough for the localhost
 * client/server patterns tools use (and as the substrate `ws` rides). Non-
 * loopback connects fail loudly with ECONNREFUSED (CR7 — no silent fallback).
 *
 * Engine-specific (uses the engine's registry + process keep-alive).
 */

import { EventEmitter } from "./events";
import { Buffer } from "./buffer";
import type { ServerRegistry } from "./net/server-registry";
import { normalizeListenArgs } from "./net/server-registry";

export function createNet(registry: ServerRegistry) {
  /** A bidirectional in-memory connection endpoint. Its `peer` is the other
   *  end; `write` delivers to the peer's `data` event. */
  class Socket extends EventEmitter {
    peer: Socket | null = null;
    destroyed = false;
    readyState: "open" | "closed" = "open";
    write(data: string | Uint8Array): boolean {
      if (!this.peer || this.destroyed) return false;
      const buf = typeof data === "string" ? Buffer.from(data) : Buffer.from(data);
      // Deliver async so listeners attached after connect still receive it.
      queueMicrotask(() => this.peer?.emit("data", buf));
      return true;
    }
    end(data?: string | Uint8Array): void {
      if (data) this.write(data);
      queueMicrotask(() => {
        this.peer?.emit("end");
        this.emit("finish");
      });
    }
    destroy(): void {
      if (this.destroyed) return;
      this.destroyed = true;
      this.readyState = "closed";
      queueMicrotask(() => {
        this.peer?.emit("close");
        this.emit("close");
      });
    }
    setEncoding(): this {
      return this;
    }
    setTimeout(): this {
      return this;
    }
    setNoDelay(): this {
      return this;
    }
  }

  class Server extends EventEmitter {
    port = 0;
    listening = false;
    constructor(connectionListener?: (socket: Socket) => void) {
      super();
      if (connectionListener) this.on("connection", connectionListener as (...a: unknown[]) => void);
    }
    listen(port: number, ...rest: unknown[]): this {
      const { port: p, cb } = normalizeListenArgs(port, rest);
      this.port = p;
      // The registry hands us the server-side socket when a client connects.
      registry.listenSocket(p, { acceptConnection: (sock) => this.emit("connection", sock) });
      this.listening = true; // registry onListen hook handles keep-alive
      // 'listening' + callback fire asynchronously (next tick), as in Node.
      queueMicrotask(() => {
        this.emit("listening");
        cb?.();
      });
      return this;
    }
    address(): { port: number; address: string; family: string } | null {
      return this.listening ? { port: this.port, address: "127.0.0.1", family: "IPv4" } : null;
    }
    close(cb?: () => void): this {
      if (this.listening) {
        registry.close(this.port); // onClose hook unrefs
        this.listening = false;
        this.emit("close");
      }
      cb?.();
      return this;
    }
  }

  // Connect a paired Socket to the server listening on `port`.
  function connect(port: number, ...rest: unknown[]): Socket {
    const cb = rest.find((a) => typeof a === "function") as (() => void) | undefined;
    const client = new Socket();
    const server = registry.getSocketServer(port);
    if (!server) {
      queueMicrotask(() => client.emit("error", Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:${port}`), { code: "ECONNREFUSED" })));
      return client;
    }
    const serverSide = new Socket();
    client.peer = serverSide;
    serverSide.peer = client;
    queueMicrotask(() => {
      server.acceptConnection(serverSide);
      client.emit("connect");
      cb?.();
    });
    return client;
  }

  return {
    Socket,
    Server,
    createServer: (listener?: (socket: Socket) => void) => new Server(listener),
    connect,
    createConnection: connect,
    isIP: (s: string) => (/^\d{1,3}(\.\d{1,3}){3}$/.test(s) ? 4 : /:/.test(s) ? 6 : 0),
    isIPv4: (s: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s),
    isIPv6: (s: string) => /:/.test(s),
  };
}

export type FoundryNet = ReturnType<typeof createNet>;

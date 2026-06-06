/**
 * server-registry — the per-engine table of listening virtual servers.
 * ====================================================================
 *
 * The browser has no TCP, so `server.listen(port)` doesn't bind a socket — it
 * registers the server here, keyed by port. This registry is the bridge to the
 * outside world:
 *   - `http.request` to `localhost:<port>` dispatches through it (P6);
 *   - the preview proxy (P12) routes browser/iframe requests into it;
 *   - the SDK's `request(port, …)` (P14) calls it.
 *
 * One registry per engine (each process has its own port space). `onListen`/
 * `onClose` hooks let the engine ref/unref the process (keep-alive) and fire
 * `onServerReady` so a preview can open.
 */

// What a registered HTTP server must expose so the registry can dispatch to it.
export interface DispatchableServer {
  dispatch(req: VirtualRequest): Promise<VirtualResponse>;
}
export interface VirtualRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Uint8Array;
}
export interface VirtualResponse {
  statusCode: number;
  statusMessage: string;
  headers: Record<string, string>;
  // The body is a stream, not a buffer (P14a). Dispatch resolves the moment the
  // handler flushes its headers — BEFORE the body finishes — so SSE /
  // `Transfer-Encoding: chunked` responses stream chunk-by-chunk to the consumer
  // (the request-proxy, the SW, an `http.request` client) instead of hanging
  // until `res.end()`. A buffered body becomes a single-chunk stream
  // (`streamFromBytes`); an empty body an immediately-closed one (`emptyStream`).
  body: ReadableStream<Uint8Array>;
}

// A raw (net) server is handed a connecting socket instead of a request.
export interface SocketServer {
  acceptConnection(clientSide: unknown): void;
}

// A WebSocket server is handed the server-side socket on a new connection.
export interface WsServer {
  acceptWs(serverSide: unknown): void;
}

interface RegistryHooks {
  onListen?: (port: number) => void;
  onClose?: (port: number) => void;
}

/** Normalize the many `server.listen(...)` signatures Node accepts to `{ port, cb }`.
 *  Handles `listen(port[,host][,backlog][,cb])`, `listen(options[,cb])` (options =
 *  `{ port, host, ... }` — Nitro/listhen use this), and `listen(cb)`. Without this
 *  an options object becomes the "port", surfacing as a `:[object Object]` listen. */
export function normalizeListenArgs(port: unknown, rest: unknown[]): { port: number; cb?: () => void } {
  let cb = rest.find((a) => typeof a === "function") as (() => void) | undefined;
  let p: unknown = port;
  if (typeof p === "function") { cb = p as () => void; p = 0; } // listen(cb)
  if (p && typeof p === "object") p = (p as { port?: unknown }).port ?? 0; // listen(options[,cb])
  const n = typeof p === "number" ? p : Number(p);
  return { port: Number.isFinite(n) ? n : 0, cb };
}

export class ServerRegistry {
  private http = new Map<number, DispatchableServer>();
  private sockets = new Map<number, SocketServer>();
  private ws = new Map<number, WsServer>();
  constructor(public hooks: RegistryHooks = {}) {}

  /** Register an HTTP-dispatchable server on a port. */
  listenHttp(port: number, server: DispatchableServer): void {
    if (this.http.has(port) || this.sockets.has(port)) {
      throw Object.assign(new Error(`listen EADDRINUSE: address already in use :${port}`), { code: "EADDRINUSE" });
    }
    this.http.set(port, server);
    this.hooks.onListen?.(port);
  }
  /** Register a raw socket (net) server on a port. */
  listenSocket(port: number, server: SocketServer): void {
    if (this.http.has(port) || this.sockets.has(port)) {
      throw Object.assign(new Error(`listen EADDRINUSE: address already in use :${port}`), { code: "EADDRINUSE" });
    }
    this.sockets.set(port, server);
    this.hooks.onListen?.(port);
  }
  /** Register a WebSocket server on a port. */
  listenWs(port: number, server: WsServer): void {
    this.ws.set(port, server);
    this.hooks.onListen?.(port);
  }
  /** Free a port (server.close()). */
  close(port: number): void {
    if (this.http.delete(port) || this.sockets.delete(port) || this.ws.delete(port)) this.hooks.onClose?.(port);
  }

  hasHttp(port: number): boolean {
    return this.http.has(port);
  }
  getSocketServer(port: number): SocketServer | undefined {
    return this.sockets.get(port);
  }
  getWsServer(port: number): WsServer | undefined {
    return this.ws.get(port);
  }
  /** The HTTP server on a port, if any. Exposed so the ws layer can drive an
   *  `upgrade` handshake against it — Vite HMR rides the http server's `upgrade`
   *  event (via `ws` `WebSocketServer({ noServer:true })`), not a standalone ws server. */
  getHttpServer(port: number): DispatchableServer | undefined {
    return this.http.get(port);
  }
  /** Every listening port (for the SDK / proxy to enumerate previews). */
  ports(): number[] {
    return [...this.http.keys(), ...this.sockets.keys(), ...this.ws.keys()];
  }

  /** Dispatch an HTTP request to the server on `port`. Rejects if nothing
   *  listens there (ECONNREFUSED — loud, no fallback). */
  dispatch(port: number, req: VirtualRequest): Promise<VirtualResponse> {
    const server = this.http.get(port);
    if (!server) {
      return Promise.reject(Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:${port}`), { code: "ECONNREFUSED" }));
    }
    return server.dispatch(req);
  }
}

/**
 * http — Node's `http` for FoundryNodeEngine, over the server registry.
 * ==============================================================
 *
 * `createServer(handler).listen(port)` registers a dispatchable server in the
 * engine's ServerRegistry (no real socket — the browser has none). Requests
 * reach it three ways: `http.request` to localhost (here), the preview proxy
 * (P12), and the SDK `request()` (P14). External `http.request` (non-localhost)
 * goes through the platform `fetch`.
 *
 * Engine-specific (closes over the registry + process for keep-alive), so it's
 * a factory the engine builds per instance.
 */

import { EventEmitter } from "./events";
import { Readable } from "./stream";
import { Buffer } from "./buffer";
import { emptyStream } from "../helpers/web-stream";
import type { ServerRegistry, VirtualRequest, VirtualResponse } from "./net/server-registry";
import { normalizeListenArgs } from "./net/server-registry";

const enc = new TextEncoder();

export const STATUS_CODES: Record<number, string> = {
  200: "OK", 201: "Created", 204: "No Content", 301: "Moved Permanently", 302: "Found",
  304: "Not Modified", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden",
  404: "Not Found", 405: "Method Not Allowed", 409: "Conflict", 418: "I'm a Teapot",
  500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable",
};
export const METHODS = ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS", "CONNECT", "TRACE"];

const LOCALHOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1", ""]);

// A stand-in for the TCP socket Node attaches to every http req/res. The browser
// has no socket, but frameworks (h3/Nitro, especially in error paths) read its
// address + internal flags (`_isIdle`, `destroyed`, `writable`) and call its
// no-op control methods. An EventEmitter so `socket.on(...)` works.
function makeFakeSocket(): EventEmitter & Record<string, unknown> {
  const s = new EventEmitter() as EventEmitter & Record<string, unknown>;
  return Object.assign(s, {
    remoteAddress: "127.0.0.1", remotePort: 0, remoteFamily: "IPv4",
    localAddress: "127.0.0.1", localPort: 0,
    encrypted: false, destroyed: false, writable: true, readable: true, connecting: false, pending: false,
    _isIdle: false, // Node-internal flag some handlers read; absence → "_isIdle of undefined"
    setKeepAlive: () => s, setNoDelay: () => s, setTimeout: () => s,
    ref: () => s, unref: () => s, destroy: () => ((s.destroyed = true), s),
    address: () => ({ port: 0, address: "127.0.0.1", family: "IPv4" }),
  });
}

export function createHttp(registry: ServerRegistry) {
  /** A server-side request (what a handler reads) or client-side response
   *  (what `http.request`'s callback receives). Extends Readable so `on('data')`
   *  / `on('end')` / async-iteration work over the body. */
  class IncomingMessage extends Readable {
    method = "GET";
    url = "/";
    statusCode = 0;
    statusMessage = "";
    httpVersion = "1.1";
    headers: Record<string, string> = {};
    // Node req/res always carry the underlying socket; frameworks read it (remote
    // address, `encrypted`, and internal flags like `_isIdle` in error paths). The
    // browser has no socket, so expose a faithful stub — its absence surfaces as
    // "can't access property '_isIdle' of undefined" deep in a handler.
    socket: unknown = makeFakeSocket();
    connection = this.socket;
  }

  /** The response a server handler writes (`res.writeHead`/`write`/`end`).
   *
   *  STREAMING (P14a): the body is a `ReadableStream` fed by `write()`/`end()`,
   *  and dispatch resolves the moment headers are flushed (the first
   *  `writeHead`/`write`/`end`) — NOT on `end()`. So a handler that sets
   *  `text/event-stream` and writes events over time streams each event to the
   *  consumer immediately; before P14a the response only materialised once the
   *  handler called `end()`, which never happens for SSE (it hangs forever). */
  class ServerResponse extends EventEmitter {
    statusCode = 200;
    statusMessage = "";
    headersSent = false;
    finished = false;
    headers: Record<string, string> = {};
    socket: unknown = makeFakeSocket(); // see IncomingMessage.socket
    connection = this.socket;
    // The streaming body + its controller (captured synchronously in the
    // ReadableStream `start` callback). write() enqueues, end() closes.
    // Underscore-prefixed pseudo-private (Node's own convention, e.g. `_header`):
    // this class is exported, and TS can't emit a .d.ts for an anonymous exported
    // class carrying `#private`/`private` members (TS4094), so these stay public.
    _body: ReadableStream<Uint8Array>;
    _controller!: ReadableStreamDefaultController<Uint8Array>;
    constructor(public resolve: (r: VirtualResponse) => void) {
      super();
      this._body = new ReadableStream<Uint8Array>({ start: (c) => (this._controller = c) });
    }
    setHeader(name: string, value: string | number): void {
      this.headers[name.toLowerCase()] = String(value);
    }
    getHeader(name: string): string | undefined {
      return this.headers[name.toLowerCase()];
    }
    removeHeader(name: string): void {
      delete this.headers[name.toLowerCase()];
    }
    getHeaders(): Record<string, string> {
      return { ...this.headers };
    }
    // Flush headers exactly once: resolve the dispatch promise with the LIVE body
    // stream so the consumer can start reading while the handler keeps writing.
    _flushHeaders(): void {
      if (this.headersSent) return;
      this.headersSent = true;
      this.resolve({
        statusCode: this.statusCode,
        statusMessage: this.statusMessage || STATUS_CODES[this.statusCode] || "",
        headers: this.headers,
        body: this._body,
      });
    }
    writeHead(statusCode: number, statusMessageOrHeaders?: string | Record<string, string>, headers?: Record<string, string>): this {
      this.statusCode = statusCode;
      if (typeof statusMessageOrHeaders === "string") this.statusMessage = statusMessageOrHeaders;
      const h = typeof statusMessageOrHeaders === "object" ? statusMessageOrHeaders : headers;
      if (h) for (const [k, v] of Object.entries(h)) this.setHeader(k, v as string);
      this._flushHeaders();
      return this;
    }
    write(chunk: string | Uint8Array): boolean {
      this._flushHeaders(); // a write before writeHead implicitly sends headers (Node semantics)
      this._controller.enqueue(typeof chunk === "string" ? enc.encode(chunk) : chunk);
      return true;
    }
    end(chunk?: string | Uint8Array): void {
      if (this.finished) return;
      if (chunk !== undefined && chunk !== null) this.write(chunk);
      this._flushHeaders(); // a body-less end() still has to flush (e.g. 204)
      this.finished = true;
      this._controller.close();
      this.emit("finish");
      this.emit("close");
    }
  }

  /** An HTTP server. `listen(port)` registers it; each dispatched request emits
   *  `request(req, res)`. */
  class Server extends EventEmitter {
    listening = false;
    port = 0;
    constructor(listener?: (req: IncomingMessage, res: ServerResponse) => void) {
      super();
      if (listener) this.on("request", listener as (...a: unknown[]) => void);
    }
    // The registry calls this to route a request into the server.
    dispatch(req: VirtualRequest): Promise<VirtualResponse> {
      return new Promise<VirtualResponse>((resolve) => {
        const incoming = new IncomingMessage();
        incoming.method = req.method;
        incoming.url = req.url;
        incoming.headers = req.headers;
        const res = new ServerResponse(resolve);
        this.emit("request", incoming, res);
        // Feed the body after the handler attaches its data listeners.
        queueMicrotask(() => {
          if (req.body.length) incoming.push(Buffer.from(req.body));
          incoming.push(null);
        });
      });
    }
    listen(port: number, ...rest: unknown[]): this {
      const { port: p, cb } = normalizeListenArgs(port, rest);
      this.port = p;
      registry.listenHttp(p, this); // the registry's onListen hook refs the process (keep-alive)
      this.listening = true;
      // Node emits 'listening' + invokes the callback ASYNCHRONOUSLY (next tick),
      // never synchronously inside listen(). Code that does `server.listen(opts, cb)`
      // then `const listener = …` below relies on this — a sync callback hits the
      // `const` in its TDZ ("can't access 'listener' before initialization").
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
        registry.close(this.port); // onClose hook unrefs the process
        this.listening = false;
        this.emit("close");
      }
      cb?.();
      return this;
    }
  }

  /** Client request (Writable-ish): buffer the body, dispatch on `end()`. */
  class ClientRequest extends EventEmitter {
    chunks: Uint8Array[] = [];
    aborted = false;
    constructor(
      public options: { hostname: string; port: number; method: string; path: string; headers: Record<string, string> },
      public cb?: (res: IncomingMessage) => void,
    ) {
      super();
    }
    write(chunk: string | Uint8Array): boolean {
      this.chunks.push(typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk);
      return true;
    }
    setHeader(name: string, value: string): void {
      this.options.headers[name.toLowerCase()] = value;
    }
    end(chunk?: string | Uint8Array): void {
      if (chunk) this.write(chunk);
      const body = Buffer.concat(this.chunks);
      void this.send(body);
    }
    abort(): void {
      this.aborted = true;
      this.emit("abort");
    }
    async send(body: Uint8Array): Promise<void> {
      try {
        const res = LOCALHOSTS.has(this.options.hostname)
          ? await registry.dispatch(this.options.port, { method: this.options.method, url: this.options.path, headers: this.options.headers, body })
          : await this.sendExternal(body);
        if (this.aborted) return;
        const incoming = new IncomingMessage();
        incoming.statusCode = res.statusCode;
        incoming.statusMessage = res.statusMessage;
        incoming.headers = res.headers;
        this.cb?.(incoming);
        this.emit("response", incoming);
        // Pump the streaming response body into the Readable as chunks arrive,
        // so a client reading an SSE/chunked response gets each chunk live.
        void pumpStreamToReadable(res.body, incoming);
      } catch (err) {
        this.emit("error", err);
      }
    }
    // Non-localhost requests go through the platform fetch (the CORS proxy in
    // the browser; direct in Node tests — tests only exercise localhost). The
    // fetch Response's own ReadableStream becomes the VirtualResponse body, so
    // an external streaming endpoint stays streaming through us.
    async sendExternal(body: Uint8Array): Promise<VirtualResponse> {
      const url = `http://${this.options.hostname}:${this.options.port}${this.options.path}`;
      const resp = await fetch(url, {
        method: this.options.method,
        headers: this.options.headers,
        body: body.length ? (body as unknown as BodyInit) : undefined,
      });
      const headers: Record<string, string> = {};
      resp.headers.forEach((v, k) => (headers[k] = v));
      return { statusCode: resp.status, statusMessage: resp.statusText, headers, body: resp.body ?? emptyStream() };
    }
  }

  // Read a response stream and `push()` each chunk into a client IncomingMessage
  // (a Readable), closing it with `push(null)` at end-of-stream.
  async function pumpStreamToReadable(stream: ReadableStream<Uint8Array>, readable: IncomingMessage): Promise<void> {
    const reader = stream.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      readable.push(Buffer.from(value));
    }
    readable.push(null);
  }

  // Parse request() args into a normalised options object.
  function normaliseOptions(
    urlOrOptions: string | Record<string, unknown>,
  ): { hostname: string; port: number; method: string; path: string; headers: Record<string, string> } {
    if (typeof urlOrOptions === "string") {
      const u = new URL(urlOrOptions);
      return { hostname: u.hostname, port: Number(u.port) || 80, method: "GET", path: u.pathname + u.search, headers: {} };
    }
    const o = urlOrOptions;
    return {
      hostname: (o.hostname as string) ?? (o.host as string) ?? "localhost",
      port: Number(o.port) || 80,
      method: ((o.method as string) ?? "GET").toUpperCase(),
      path: (o.path as string) ?? "/",
      headers: (o.headers as Record<string, string>) ?? {},
    };
  }

  function request(
    urlOrOptions: string | Record<string, unknown>,
    optionsOrCb?: Record<string, unknown> | ((res: IncomingMessage) => void),
    maybeCb?: (res: IncomingMessage) => void,
  ): ClientRequest {
    const cb = (typeof optionsOrCb === "function" ? optionsOrCb : maybeCb) as ((res: IncomingMessage) => void) | undefined;
    const opts = normaliseOptions(urlOrOptions);
    if (typeof optionsOrCb === "object") Object.assign(opts, normaliseOptions({ ...optionsOrCb }));
    return new ClientRequest(opts, cb);
  }

  function get(urlOrOptions: string | Record<string, unknown>, cb?: (res: IncomingMessage) => void): ClientRequest {
    const req = request(urlOrOptions, cb);
    req.end();
    return req;
  }

  class Agent {
    maxSockets = Infinity;
    destroy(): void {}
  }

  return {
    createServer: (listener?: (req: IncomingMessage, res: ServerResponse) => void) => new Server(listener),
    Server,
    IncomingMessage,
    ServerResponse,
    ClientRequest,
    request,
    get,
    Agent,
    globalAgent: new Agent(),
    STATUS_CODES,
    METHODS,
  };
}

export type FoundryHttp = ReturnType<typeof createHttp>;

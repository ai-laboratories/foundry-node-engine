/**
 * request-proxy — route browser/iframe requests into the in-runtime servers.
 * ===========================================================================
 *
 * The runtime-side half of the preview pipeline. A server started inside
 * FoundryNodeEngine registers in a `ServerRegistry` (P6) keyed by port — but the
 * browser has no socket to reach it. The service worker (P12, see
 * `service-worker.ts`) intercepts a preview iframe's requests and forwards each
 * one here as a serialisable `ProxyRequest`; this module classifies it, routes
 * it, and returns a serialisable `ProxyResponse`:
 *
 *   - **preview** (`/__fp__/p/<port>/<path>`) → dispatch to that port's server;
 *     inject the live-preview client script into HTML responses.
 *   - **cors** (`/__fp__/cors?url=…`) → proxy an external fetch the previewed
 *     app made, gated by an `allowedFetchDomains` allowlist (no allowlist ⇒ no
 *     external egress; loud 403, never a silent pass — CR7).
 *
 * Classification lives here (and is unit-tested); the service worker stays thin
 * (it only does client→port affinity, then forwards the raw request).
 */

import type { ServerRegistry, VirtualResponse } from "./polyfills/net/server-registry";
import { resolveFetch } from "./helpers/fetch";
import { streamFromBytes, collectStream, emptyStream } from "./helpers/web-stream";

/** URL namespace the service worker + proxy share. */
export const FP_PREFIX = "/__fp__";
export const PREVIEW_PREFIX = `${FP_PREFIX}/p`; // /__fp__/p/<port>/<path>
export const CORS_PREFIX = `${FP_PREFIX}/cors`; // /__fp__/cors?url=<encoded>

/** A request the service worker forwards in (body already collected). */
export interface ProxyRequest {
  method: string;
  /** The full path + query the SW saw (affinity-resolved to the prefix). */
  url: string;
  headers: Record<string, string>;
  body: Uint8Array;
}

/** The response the SW turns back into a `Response`. The body is a stream
 *  (P14a): preview responses other than HTML (JSON, SSE, chunked, binary) flow
 *  through chunk-by-chunk; only HTML is buffered (to inject the client script). */
export interface ProxyResponse {
  statusCode: number;
  statusMessage: string;
  headers: Record<string, string>;
  body: ReadableStream<Uint8Array>;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Build a preview URL for `port` (what the iframe `src` points at). */
export function previewUrl(port: number, path = "/"): string {
  return `${PREVIEW_PREFIX}/${port}${path.startsWith("/") ? path : "/" + path}`;
}

/** Build the CORS-proxy URL wrapping an external `target`. */
export function corsProxyUrl(target: string): string {
  return `${CORS_PREFIX}?url=${encodeURIComponent(target)}`;
}

/** Parse `/__fp__/p/<port>/<path>` → `{ port, path }`, else null. */
export function parsePreview(url: string): { port: number; path: string } | null {
  const path = url.split("?")[0];
  if (!path.startsWith(PREVIEW_PREFIX + "/")) return null;
  const rest = path.slice(PREVIEW_PREFIX.length + 1); // "<port>/<path...>"
  const slash = rest.indexOf("/");
  const portStr = slash === -1 ? rest : rest.slice(0, slash);
  const port = Number(portStr);
  if (!Number.isInteger(port) || port <= 0) return null;
  const inner = slash === -1 ? "/" : rest.slice(slash);
  // Preserve the original query string on the inner request.
  const q = url.indexOf("?");
  return { port, path: inner + (q >= 0 ? url.slice(q) : "") };
}

/** Parse `/__fp__/cors?url=<encoded>` → the target URL, else null. */
export function parseCors(url: string): string | null {
  if (!url.split("?")[0].startsWith(CORS_PREFIX)) return null;
  const q = url.indexOf("?");
  if (q === -1) return null;
  const params = new URLSearchParams(url.slice(q + 1));
  const target = params.get("url");
  return target ? decodeURIComponent(target) : null;
}

/** Is `host` permitted by the allowlist? `*` = any; `example.com` matches the
 *  host and its subdomains. */
export function hostAllowed(host: string, allow: string[]): boolean {
  return allow.some((d) => d === "*" || host === d || host.endsWith("." + d));
}

/** Insert the live-preview client `script` into an HTML document. */
export function injectPreviewScript(html: string, script: string): string {
  const tag = `<script data-fp-preview>${script}</script>`;
  if (html.includes("</head>")) return html.replace("</head>", `${tag}</head>`);
  if (html.includes("<body")) return html.replace(/(<body[^>]*>)/, `$1${tag}`);
  // No <head>/<body> to anchor to. A leading `<!doctype html>` MUST stay the
  // very first thing in the document — prepending the script before it drops the
  // browser into Quirks Mode — so inject right AFTER the doctype when present.
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) return html.slice(0, doctype[0].length) + tag + html.slice(doctype[0].length);
  return tag + html;
}

/**
 * The WebSocket shim (P14b) — injected into EVERY previewed HTML document, ahead
 * of the app's own scripts, so `new WebSocket(...)` in the previewed app is
 * intercepted before any app code runs.
 *
 * A service worker cannot intercept a WebSocket handshake (no `fetch` event
 * fires for it), so the iframe's `window.WebSocket` is replaced with a shim that
 * tunnels frames over `navigator.serviceWorker.controller.postMessage` → the SW
 * → the page-side `createWsBridge` (ws-bridge.ts) → the in-engine `ws` server.
 * It is a faithful `WebSocket` (EventTarget; CONNECTING/OPEN/CLOSING/CLOSED;
 * `onopen`/`onmessage`/`onclose`/`onerror` + addEventListener; `send` of
 * string/ArrayBuffer/TypedArray; `binaryType` arraybuffer|blob; `close(code,
 * reason)`). It is ALWAYS injected (independent of the replaceable preview
 * script) because HMR (P14c) depends on it. `socketId` is namespaced per shim
 * instance (`NS-seq`) so two preview iframes never collide in the SW's map.
 */
export const WEBSOCKET_SHIM = `(function(){
  if (!navigator.serviceWorker) return;
  var NS = Math.random().toString(36).slice(2), seq = 0;
  var sockets = new Map();
  navigator.serviceWorker.addEventListener('message', function(e){
    var m = e.data || {};
    if (typeof m.type !== 'string' || m.type.indexOf('ws:') !== 0) return;
    var s = sockets.get(m.socketId);
    if (s) s.__recv(m);
  });
  // Post to the SW; if it hasn't claimed this client yet, wait for it.
  function toSW(msg){
    var c = navigator.serviceWorker.controller;
    if (c) { c.postMessage(msg); return; }
    navigator.serviceWorker.ready.then(function(r){ if (r.active) r.active.postMessage(msg); });
  }
  var CONNECTING=0, OPEN=1, CLOSING=2, CLOSED=3;
  class FPWebSocket extends EventTarget {
    constructor(url, protocols){
      super();
      this.url = typeof url === 'string' ? url : String(url);
      // The requested subprotocol (e.g. Vite's 'vite-hmr') — forwarded so the
      // in-engine upgrade handshake negotiates the same one the server requires.
      this.__protocol = Array.isArray(protocols) ? (protocols[0] || '') : (protocols || '');
      this.protocol = ''; this.extensions = ''; this.bufferedAmount = 0;
      this.binaryType = 'blob';
      this.readyState = CONNECTING;
      this.onopen = this.onmessage = this.onclose = this.onerror = null;
      this.__id = NS + '-' + (seq++);
      sockets.set(this.__id, this);
      // selfHost = the previewed page's own origin. A ws aimed here (Vite's HMR
      // client connects same-origin first) routes to the server backing THIS
      // preview, not the literal host port — so the first attempt succeeds and
      // Vite never logs its "Direct websocket connection fallback" error.
      toSW({ type: 'ws:open', socketId: this.__id, url: this.url, protocol: this.__protocol, selfHost: location.host });
    }
    send(data){
      if (this.readyState !== OPEN) throw new DOMException("Failed to execute 'send' on 'WebSocket': still in CONNECTING state.", 'InvalidStateError');
      var payload;
      if (typeof data === 'string') payload = data;
      else if (data instanceof ArrayBuffer) payload = new Uint8Array(data.slice(0));
      else if (ArrayBuffer.isView(data)) payload = new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
      else throw new TypeError('FoundryNodeEngine WebSocket: send accepts string | ArrayBuffer | TypedArray only');
      toSW({ type: 'ws:send', socketId: this.__id, data: payload });
    }
    close(code, reason){
      if (this.readyState === CLOSED || this.readyState === CLOSING) return;
      this.readyState = CLOSING;
      toSW({ type: 'ws:close', socketId: this.__id, code: code || 1000, reason: reason || '' });
    }
    __recv(m){
      if (m.type === 'ws:open-ack') { this.readyState = OPEN; this.__fire('open', Event, {}); }
      else if (m.type === 'ws:message') { this.__fire('message', MessageEvent, { data: this.__decode(m.data) }); }
      else if (m.type === 'ws:close') { this.__terminate(m.code, m.reason, true); }
      else if (m.type === 'ws:error') { this.__fire('error', Event, {}); this.__terminate(1006, m.message, false); }
    }
    __decode(data){
      if (typeof data === 'string') return data;
      var u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
      if (this.binaryType === 'arraybuffer') return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
      return new Blob([u8]);
    }
    __terminate(code, reason, wasClean){
      if (this.readyState === CLOSED) return;
      this.readyState = CLOSED;
      sockets.delete(this.__id);
      this.__fire('close', (typeof CloseEvent !== 'undefined' ? CloseEvent : Event), { code: code, reason: reason || '', wasClean: wasClean });
    }
    __fire(type, Ctor, init){
      var ev;
      try { ev = new Ctor(type, init); } catch (_e) { ev = new Event(type); }
      var on = this['on' + type];
      if (typeof on === 'function') on.call(this, ev);
      this.dispatchEvent(ev);
    }
  }
  FPWebSocket.CONNECTING = CONNECTING; FPWebSocket.OPEN = OPEN; FPWebSocket.CLOSING = CLOSING; FPWebSocket.CLOSED = CLOSED;
  FPWebSocket.prototype.CONNECTING = CONNECTING; FPWebSocket.prototype.OPEN = OPEN; FPWebSocket.prototype.CLOSING = CLOSING; FPWebSocket.prototype.CLOSED = CLOSED;
  window.WebSocket = FPWebSocket;
})();`;

/**
 * The default live-preview client script — injected into served HTML so the
 * IDE shell can track navigation/errors/console inside the preview iframe. It
 * posts structured messages to the parent window; the IDE listens for them.
 */
export const PREVIEW_CLIENT_SCRIPT = `(function(){
  function post(m){ try { parent.postMessage(Object.assign({ __fp: true }, m), "*"); } catch(e){} }
  post({ type: "navigation", url: location.href });
  window.addEventListener("error", function(e){ post({ type: "error", message: String(e.message), stack: e.error && e.error.stack }); });
  window.addEventListener("unhandledrejection", function(e){ post({ type: "error", message: "unhandledrejection: " + String(e.reason) }); });
  ["log","warn","error","info"].forEach(function(level){
    var orig = console[level].bind(console);
    console[level] = function(){ post({ type: "console", level: level, args: Array.prototype.map.call(arguments, String) }); orig.apply(null, arguments); };
  });
})();`;

export interface RequestProxyOptions {
  /** Resolve the `ServerRegistry` for a port (the SDK maps port→engine). */
  resolveRegistry: (port: number) => ServerRegistry | undefined;
  /** Hostnames the previewed app may fetch externally (default: none). */
  allowedFetchDomains?: string[];
  /** The script injected into served HTML (default: `PREVIEW_CLIENT_SCRIPT`). */
  previewScript?: string;
  /** Transport for the CORS proxy (default: platform `fetch`). */
  fetchImpl?: typeof fetch;
}

function errorResponse(code: number, message: string): ProxyResponse {
  return { statusCode: code, statusMessage: message, headers: { "content-type": "text/plain" }, body: streamFromBytes(enc.encode(message)) };
}

/**
 * Stamp the cross-origin-isolation headers a previewed-iframe response MUST carry.
 * The studio page is cross-origin isolated (COEP `require-corp`, needed for
 * SharedArrayBuffer), so the browser hard-blocks any embedded frame whose response
 * lacks COEP — even an error page (Firefox: `NS_ERROR_BLOCKED_BY_POLICY`). Applying
 * this to EVERY preview response (success and error alike) means a 502/504 shows
 * as readable text and the iframe can reload to recover, instead of going opaque.
 */
function isolatePreview(res: ProxyResponse): ProxyResponse {
  res.headers["cross-origin-resource-policy"] = "cross-origin";
  res.headers["cross-origin-embedder-policy"] = "require-corp";
  return res;
}

/** Does this request look like a top-level document navigation (the iframe load)?
 *  Such requests accept HTML / declare `sec-fetch-dest: document|iframe`; a JS/CSS
 *  subresource or XHR does not. Only documents get the auto-reloading wait page. */
function isDocumentRequest(headers: Record<string, string>): boolean {
  const h = (k: string) => (headers[k] ?? headers[k.toLowerCase()] ?? "").toLowerCase();
  const dest = h("sec-fetch-dest");
  if (dest) return dest === "document" || dest === "iframe" || dest === "frame";
  return /text\/html/.test(h("accept"));
}

/**
 * A "dev server is starting" page for the gap where no server is bound to `port`
 * yet — a Vite/Next dev server commonly RESTARTS once during boot (config resolve
 * / first dep-optimize), briefly unregistering its port. A bare 502 there is wrong:
 * the server is coming up, not absent. This page (COEP-stamped so it renders in the
 * isolated iframe) polls by reloading, bounded so a genuinely-dead port stops.
 */
function previewWaitingPage(port: number): ProxyResponse {
  const html = `<!doctype html><html><head><meta charset="utf-8">
<title>FoundryNodeEngine — starting :${port}</title>
<style>body{font-family:ui-monospace,monospace;background:#10131a;color:#8aa;padding:32px;line-height:1.6}b{color:#7cf}</style></head>
<body><p>Waiting for the dev server on <b>:${port}</b> to come up… <span id="n"></span></p>
<script>(function(){var k='fp:wait:${port}',n=(+sessionStorage.getItem(k)||0)+1;
if(n>40){document.body.innerHTML='<p>Dev server on :${port} did not come up after '+(n-1)+' tries — check the parent page log.</p>';sessionStorage.removeItem(k);return;}
sessionStorage.setItem(k,n);document.getElementById('n').textContent='(attempt '+n+')';
setTimeout(function(){location.reload();},800);})();</script></body></html>`;
  return isolatePreview({
    statusCode: 503,
    statusMessage: "Starting",
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    body: streamFromBytes(enc.encode(html)),
  });
}

export class RequestProxy {
  private allow: string[];
  private previewScript: string;

  constructor(private opts: RequestProxyOptions) {
    this.allow = opts.allowedFetchDomains ?? [];
    this.previewScript = opts.previewScript ?? PREVIEW_CLIENT_SCRIPT;
  }

  /** The SDK's `setPreviewScript(src)`: replace the script injected into served
   *  HTML (e.g. a HMR client). Applies to subsequent preview responses. */
  setPreviewScript(script: string): void {
    this.previewScript = script;
  }

  /** The hostnames the previewed app may fetch externally (SDK read-back). */
  get allowedFetchDomains(): readonly string[] {
    return this.allow;
  }

  /** Classify + route one forwarded request. */
  async handle(req: ProxyRequest): Promise<ProxyResponse> {
    const cors = parseCors(req.url);
    if (cors !== null) return this.handleCors(cors, req);
    const preview = parsePreview(req.url);
    if (preview) return this.handlePreview(preview.port, preview.path, req);
    return errorResponse(404, `FoundryNodeEngine proxy: not a preview/cors route: ${req.url}`);
  }

  /** Dispatch to the server on `port`; inject the client script into HTML. */
  private async handlePreview(port: number, path: string, req: ProxyRequest): Promise<ProxyResponse> {
    const registry = this.opts.resolveRegistry(port);
    if (!registry || !registry.hasHttp(port)) {
      // No server bound yet. For the iframe's document load, show a self-reloading
      // "starting" page (handles the dev-server restart gap); a subresource/XHR
      // gets a fast, readable, COEP-carrying 502 — the document reload re-fetches it.
      return isDocumentRequest(req.headers)
        ? previewWaitingPage(port)
        : isolatePreview(errorResponse(502, `FoundryNodeEngine preview: no server listening on port ${port}`));
    }
    let res: VirtualResponse;
    try {
      res = await registry.dispatch(port, { method: req.method, url: path, headers: req.headers, body: req.body });
    } catch (e) {
      return isolatePreview(errorResponse(502, `FoundryNodeEngine preview: ${(e as Error).message}`));
    }
    const headers = { ...res.headers };
    // Strip framing guards so the preview iframe can display the page. Apps (Nuxt
    // ships secure defaults) send `X-Frame-Options: DENY` and/or a CSP
    // `frame-ancestors` directive; both hard-block embedding, so the iframe shows
    // "Firefox can't open this page" / an X-Frame-Options error instead of the app.
    for (const k of Object.keys(headers)) {
      const lk = k.toLowerCase();
      if (lk === "x-frame-options") delete headers[k];
      else if (lk === "content-security-policy" || lk === "content-security-policy-report-only") {
        const stripped = headers[k].replace(/frame-ancestors[^;]*;?/gi, "").replace(/;\s*;/g, ";").trim().replace(/^;|;$/g, "");
        if (stripped) headers[k] = stripped;
        else delete headers[k];
      }
    }
    const ct = headers["content-type"] ?? headers["Content-Type"] ?? "";
    let body: ReadableStream<Uint8Array>;
    if (/text\/html/i.test(ct)) {
      // HTML is a document, not a stream: drain it fully, inject the client
      // scripts, and re-emit as a single-chunk stream. The WebSocket shim
      // (P14b) is ALWAYS injected (HMR depends on it), ahead of the replaceable
      // preview script, so `window.WebSocket` is hijacked before app code runs.
      const full = await collectStream(res.body);
      // Clear any "starting" wait-counter now that a real document has loaded, so a
      // later dev-server restart gets a fresh 40-attempt budget. RAW JS (no <script>
      // tags) — injectPreviewScript wraps the whole blob in one <script>, so a
      // nested </script> here would close it early and leak the shim into the DOM.
      const resetWait = `try{for(var i=sessionStorage.length-1;i>=0;i--){var k=sessionStorage.key(i);if(k&&k.indexOf('fp:wait:')===0)sessionStorage.removeItem(k);}}catch(e){}`;
      const script = `${resetWait}\n${WEBSOCKET_SHIM}\n${this.previewScript}`;
      body = streamFromBytes(enc.encode(injectPreviewScript(dec.decode(full), script)));
      delete headers["content-length"]; // length changed by the injection
    } else {
      // Everything else (JSON, SSE, chunked, binary) streams straight through —
      // no buffering, so an SSE response reaches the iframe event-by-event.
      body = res.body;
    }
    // Every preview response (here AND the error paths above) carries the
    // cross-origin-isolation headers via isolatePreview — without them the
    // browser hard-blocks the embedded frame. See isolatePreview's doc comment.
    return isolatePreview({ statusCode: res.statusCode, statusMessage: res.statusMessage, headers, body });
  }

  /** Proxy an external fetch the previewed app made (allowlist-gated). */
  private async handleCors(target: string, req: ProxyRequest): Promise<ProxyResponse> {
    let host: string;
    try {
      host = new URL(target).hostname;
    } catch {
      return errorResponse(400, `FoundryNodeEngine cors: invalid target url '${target}'`);
    }
    if (!hostAllowed(host, this.allow)) {
      return errorResponse(403, `FoundryNodeEngine cors: '${host}' is not in allowedFetchDomains`);
    }
    let fetchImpl: typeof fetch;
    try {
      fetchImpl = resolveFetch(this.opts.fetchImpl); // bound — safe to call detached
    } catch {
      return errorResponse(500, "FoundryNodeEngine cors: no fetch transport available");
    }

    // Drop hop-by-hop / preview headers before the upstream call.
    const upstreamHeaders = { ...req.headers };
    delete upstreamHeaders.host;
    const resp = await fetchImpl(target, {
      method: req.method,
      headers: upstreamHeaders,
      body: req.body.length ? (req.body as unknown as BodyInit) : undefined,
    });
    const headers: Record<string, string> = {};
    resp.headers.forEach((v, k) => (headers[k] = v));
    // Make the proxied response embeddable + CORS-readable in the iframe.
    headers["access-control-allow-origin"] = "*";
    headers["cross-origin-resource-policy"] = "cross-origin";
    // Pass the upstream body stream straight through (a streaming external
    // endpoint stays streaming); a body-less response gets an empty stream.
    return { statusCode: resp.status, statusMessage: resp.statusText, headers, body: resp.body ?? emptyStream() };
  }

  /** The SDK's `request(port, …)`: dispatch directly to a port's server. */
  async request(port: number, init: { method?: string; path?: string; headers?: Record<string, string>; body?: Uint8Array } = {}): Promise<ProxyResponse> {
    return this.handlePreview(port, init.path ?? "/", {
      method: init.method ?? "GET",
      url: previewUrl(port, init.path ?? "/"),
      headers: init.headers ?? {},
      body: init.body ?? new Uint8Array(0),
    });
  }
}

/** Convenience: a proxy backed by a single engine's registry. */
export function proxyForRegistry(registry: ServerRegistry, opts: Omit<RequestProxyOptions, "resolveRegistry"> = {}): RequestProxy {
  return new RequestProxy({ ...opts, resolveRegistry: () => registry });
}

/**
 * service-worker — the preview service worker source + its page-side bridge.
 * ===========================================================================
 *
 * The browser half of the preview pipeline. A service worker registered for the
 * studio scope intercepts the preview iframe's requests and forwards them to the
 * runtime (which lives on the page) over a `MessagePort`; the runtime answers
 * via `RequestProxy.handle` (see `request-proxy.ts`) and the SW turns the
 * `ProxyResponse` back into a `Response`.
 *
 * Routing rules (the only SW-specific logic — everything else is classified
 * runtime-side):
 *   - a request already under `/__fp__/…` is forwarded as-is;
 *   - any other in-scope request is rewritten to the **active port** of the
 *     client that made it (recorded when that client navigated to a
 *     `/__fp__/p/<port>/…` document — this is what makes an app's absolute-path
 *     requests like `/api/x` reach its server);
 *   - a request from a client with no active port passes through to the network.
 *
 * `resolveFetchTarget` + `parsePortFromNavigation` are real, unit-tested
 * functions; `buildServiceWorker()` embeds their source verbatim into the SW
 * script (one implementation, no drift). The Next `/__sw__.js` route (P13)
 * serves `buildServiceWorker()`.
 *
 * STREAMING (P14a): the bridge↔SW protocol carries the response body in pieces
 * over the `MessagePort` — a `head` message (status + headers) the moment the
 * runtime flushes headers, then a `chunk` message per body chunk, then `end`.
 * The SW reassembles those into a `ReadableStream` it hands to `new Response`,
 * so SSE / chunked responses stream to the preview iframe instead of buffering.
 *
 * LIVENESS (P14c): service workers are EPHEMERAL — the browser terminates an idle
 * SW and restarts it for the next event, resetting every module-global. The runtime
 * `MessagePort` is transferred once and dies with the worker, so a long gap between
 * bind and first preview request (e.g. a slow Vite boot) leaves the restarted SW
 * with `runtimePort === null`. Rather than try to keep the SW alive, the SW
 * RE-ACQUIRES the port on demand: when a fetch needs the runtime and the port is
 * missing, it posts `fp:need-bind` to its window clients and waits; the page-side
 * binder answers by transferring a FRESH port (`fp:bind`). This makes preview
 * robust across arbitrarily long boots and any number of SW restarts.
 *
 * WEBSOCKETS (P14b): a SW cannot intercept a WebSocket handshake, so the preview
 * iframe's `window.WebSocket` is replaced by a shim (request-proxy.ts
 * `WEBSOCKET_SHIM`) that posts `ws:*` messages to the SW. The SW resolves the
 * target engine port via the same client→port affinity used for fetch
 * (`resolveWsPort`), relays the frames to the page-side `createWsBridge` over the
 * runtime `MessagePort`, and routes the bridge's replies back to the originating
 * iframe client. The SW is a pure relay here — connection/echo/close mechanics
 * live in the in-engine `ws` polyfill (one implementation).
 */

import { FP_PREFIX, PREVIEW_PREFIX } from "./request-proxy";
import type { RequestProxy, ProxyRequest } from "./request-proxy";

/** A message the page-side bridge posts back to the SW for one request `id`:
 *  the headers (`head`), one body chunk (`chunk`), or end-of-body (`end`). */
export type ProxyBridgeMessage =
  | { id: number; type: "head"; res: { statusCode: number; statusMessage: string; headers: Record<string, string> } }
  | { id: number; type: "chunk"; chunk: Uint8Array }
  | { id: number; type: "end" };

/**
 * Decide where an in-scope fetch goes. Returns the target path+query to forward
 * to the runtime, or `null` to pass through to the network.
 *   - already-prefixed (`/__fp__/…`) → forward unchanged.
 *   - otherwise, if the client has an active port → rewrite under that port.
 *   - otherwise → pass through.
 */
export function resolveFetchTarget(pathname: string, search: string, clientPort: number | null): string | null {
  const full = pathname + search;
  if (pathname === FP_PREFIX || pathname.startsWith(FP_PREFIX + "/")) return full;
  if (clientPort !== null) return PREVIEW_PREFIX + "/" + clientPort + full;
  return null;
}

/** If `pathname` is a preview navigation (`/__fp__/p/<port>/…`), the port. */
export function parsePortFromNavigation(pathname: string): number | null {
  if (!pathname.startsWith(PREVIEW_PREFIX + "/")) return null;
  const rest = pathname.slice(PREVIEW_PREFIX.length + 1);
  const portStr = rest.split("/")[0];
  const port = Number(portStr);
  return Number.isInteger(port) && port > 0 ? port : null;
}

/**
 * Resolve the in-engine target port for a previewed iframe's `new WebSocket(url)`
 * (P14b) — the WebSocket analogue of `resolveFetchTarget`'s affinity routing.
 *   - a ws aimed at the iframe's OWN origin (`selfHost`, the studio host:port) →
 *     the client's active preview port. The host port is NOT an engine server
 *     (it's `serve.js`'s real origin), so a literal route there fails. Vite's HMR
 *     client connects same-origin first (→ this case), so resolving it to the
 *     backing dev-server port is what stops the "Direct websocket connection
 *     fallback" error (its first attempt now succeeds instead of erroring);
 *   - otherwise an explicit, DIFFERENT port in the URL (`ws://localhost:3000/x`,
 *     an app's own second server) wins;
 *   - otherwise the client's active preview port (set on its navigation);
 *   - `null` when none is known (the SW then rejects with ws:error — no silent
 *     escape to a real network socket; raw external WS is the Egress Bridge).
 */
export function resolveWsPort(wsUrl: string, clientPort: number | null, selfHost?: string): number | null {
  let url: URL | null = null;
  try {
    url = new URL(wsUrl);
  } catch {
    return clientPort; // relative / unparseable → same-origin → the preview port
  }
  // Same origin as the previewed page → "connect to the server backing me".
  if (selfHost && url.host === selfHost) return clientPort;
  const explicit = Number(url.port) || null;
  return explicit !== null ? explicit : clientPort;
}

/**
 * Generate the service-worker source. It embeds the two routing functions
 * verbatim (their `.toString()`), so there is exactly one implementation shared
 * between the unit tests and the worker.
 */
export function buildServiceWorker(): string {
  return `// FoundryNodeEngine preview service worker — generated by buildServiceWorker().
'use strict';
const FP_PREFIX = ${JSON.stringify(FP_PREFIX)};
const PREVIEW_PREFIX = ${JSON.stringify(PREVIEW_PREFIX)};

${resolveFetchTarget.toString()}
${parsePortFromNavigation.toString()}
${resolveWsPort.toString()}

// The page transfers a MessagePort on activation; all runtime calls go over it.
let runtimePort = null;
let nextId = 1;
const pending = new Map();           // request id → { onHead, onChunk, onEnd }
const clientPort = new Map();        // clientId → active preview port
const wsClients = new Map();         // ws socketId → the iframe Client that owns it

self.addEventListener('install', (e) => { self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'fp:bind' && event.ports && event.ports[0]) {
    runtimePort = event.ports[0];
    runtimePort.onmessage = (ev) => {
      const m = ev.data || {};
      // WebSocket reply (P14b) from the page bridge → route to the iframe client.
      if (typeof m.type === 'string' && m.type.indexOf('ws:') === 0) {
        const client = wsClients.get(m.socketId);
        if (client) client.postMessage(m);
        if (m.type === 'ws:close' || m.type === 'ws:error') wsClients.delete(m.socketId);
        return;
      }
      // HTTP response (P14a) streamed back as head → chunk* → end.
      const entry = pending.get(m.id);
      if (!entry) return;
      if (m.type === 'head') entry.onHead(m.res);
      else if (m.type === 'chunk') entry.onChunk(m.chunk);
      else if (m.type === 'end') { pending.delete(m.id); entry.onEnd(); }
    };
    return;
  }
  // WebSocket frames (P14b) from a previewed iframe's window.WebSocket shim.
  if (typeof data.type === 'string' && data.type.indexOf('ws:') === 0 && event.source) {
    if (!runtimePort) return; // no bridge yet — the shim's open will time out
    if (data.type === 'ws:open') {
      const active = clientPort.has(event.source.id) ? clientPort.get(event.source.id) : null;
      const port = resolveWsPort(data.url, active, data.selfHost);
      if (port === null) {
        // No in-engine server to route to — fail loud, never open a real socket.
        event.source.postMessage({ type: 'ws:error', socketId: data.socketId, message: 'FoundryNodeEngine: no preview port for WebSocket ' + data.url });
        event.source.postMessage({ type: 'ws:close', socketId: data.socketId, code: 1006, reason: 'no route' });
        return;
      }
      wsClients.set(data.socketId, event.source);
      // Carry the original url (Vite's HMR token + path) + subprotocol so the page
      // bridge opens an identical in-engine socket (handshake validates the same).
      runtimePort.postMessage({ type: 'ws:open', socketId: data.socketId, port: port, url: data.url, protocol: data.protocol });
    } else if (data.type === 'ws:send') {
      runtimePort.postMessage({ type: 'ws:send', socketId: data.socketId, data: data.data });
    } else if (data.type === 'ws:close') {
      runtimePort.postMessage({ type: 'ws:close', socketId: data.socketId, code: data.code, reason: data.reason });
    }
  }
});

// Ensure we have a live runtime port, RE-ACQUIRING it if the SW was restarted
// (which nulls the module-global). Asks every window client to rebind a fresh
// port and waits up to ~8s for one to arrive. Resolves null if none does.
let bindRequestedAt = 0;
function ensureRuntimePort() {
  if (runtimePort) return Promise.resolve(runtimePort);
  // Debounce the broadcast — many parallel fetches share one rebind round-trip.
  const now = Date.now();
  if (now - bindRequestedAt > 1000) {
    bindRequestedAt = now;
    self.clients.matchAll({ includeUncontrolled: true, type: 'window' }).then((cs) => {
      for (const c of cs) c.postMessage({ type: 'fp:need-bind' });
    });
  }
  return new Promise((resolve) => {
    const started = Date.now();
    const iv = setInterval(() => {
      if (runtimePort) { clearInterval(iv); resolve(runtimePort); }
      else if (Date.now() - started > 8000) { clearInterval(iv); resolve(null); }
    }, 25);
  });
}

// Send a request to the runtime; resolve once headers arrive with the status +
// a ReadableStream that the chunk/end messages feed (so the body streams).
function callRuntime(req) {
  return ensureRuntimePort().then((port) => new Promise((resolve) => {
    if (!port) { resolve(null); return; }
    const id = nextId++;
    let controller = null;
    const stream = new ReadableStream({ start(c) { controller = c; } });
    pending.set(id, {
      onHead: (res) => resolve({ res: res, stream: stream }),
      onChunk: (chunk) => { if (controller) controller.enqueue(chunk); },
      onEnd: () => { if (controller) controller.close(); },
    });
    port.postMessage({ id: id, req: req });
  }));
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return; // only same-origin, in-scope
  const clientId = event.clientId || event.resultingClientId;

  // Record affinity on a preview navigation so the app's later /paths route.
  if (event.request.mode === 'navigate') {
    const navPort = parsePortFromNavigation(url.pathname);
    if (navPort !== null && clientId) clientPort.set(clientId, navPort);
  }

  let active = clientId && clientPort.has(clientId) ? clientPort.get(clientId) : null;
  // Affinity recovery: a non-navigation fetch (XHR/fetch from the previewed app)
  // whose client has no recorded port — e.g. the worker restarted after the
  // iframe loaded, dropping its in-memory affinity. The iframe document lives at
  // /__fp__/p/<port>/…, sent as the Referer for same-origin subrequests, so parse
  // the port back out of it (and re-record it for this client).
  if (active === null && event.request.referrer) {
    try {
      const refPort = parsePortFromNavigation(new URL(event.request.referrer).pathname);
      if (refPort !== null) {
        active = refPort;
        if (clientId) clientPort.set(clientId, refPort);
      }
    } catch (_e) { /* unparseable referrer — fall through to pass-through */ }
  }
  const target = resolveFetchTarget(url.pathname, url.search, active);
  if (target === null) return; // pass through to the network

  event.respondWith((async () => {
   const COEP = { 'content-type': 'text/plain', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'cross-origin' };
   try {
    const buf = ['GET', 'HEAD'].includes(event.request.method) ? new Uint8Array(0) : new Uint8Array(await event.request.arrayBuffer());
    const headers = {};
    event.request.headers.forEach((v, k) => { headers[k] = v; });
    // Content-Length is a forbidden header name, so it is NOT exposed when
    // iterating request.headers here -- yet body-parser/express.json only parse
    // a request that typeis.hasBody() considers to have a body, which needs
    // either content-length or transfer-encoding. We hold the exact body bytes,
    // so stamp content-length ourselves; otherwise JSON POST bodies arrive as {}.
    if (buf.length && headers['content-length'] === undefined && headers['transfer-encoding'] === undefined) {
      headers['content-length'] = String(buf.length);
    }
    const out = await callRuntime({ method: event.request.method, url: target, headers, body: buf });
    // Every response the SW returns into a previewed iframe MUST carry COEP — the
    // parent is cross-origin-isolated, so a frame without it is blocked outright
    // (even an error page). The happy path already has it (set by the proxy); the
    // fallback declares it too so a not-yet-connected runtime shows a readable
    // message instead of a COEP-blocked blank frame.
    if (!out) {
      // No runtime bound in time — e.g. the page's engine is saturated building
      // (serving a spawned worker's VFS bridge) and couldn't answer fp:need-bind
      // within the window. For a DOCUMENT/navigation, serve a tiny self-reloading
      // page so the iframe retries until the runtime binds + the server is up —
      // rather than a dead "not connected" message that never recovers. A
      // subresource/XHR still gets the readable 503 (the document reload re-fetches).
      if (event.request.mode === 'navigate') {
        var waitHtml = '<!doctype html><html><head><meta charset="utf-8"><title>Starting…</title></head>'
          + '<body style="font:14px system-ui;color:#667;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">'
          + 'Starting FoundryNodeEngine runtime…<script>setTimeout(function(){location.reload();},1200)</script></body></html>';
        return new Response(waitHtml, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-resource-policy': 'cross-origin' } });
      }
      return new Response('FoundryNodeEngine runtime not connected', { status: 503, headers: COEP });
    }
    // Null-body statuses (101/204/205/304) MUST NOT carry a body — the Response
    // constructor throws otherwise, rejecting respondWith (Firefox surfaces it as
    // NS_ERROR_CORRUPTED_CONTENT). Vite serves its immutable .vite/deps/*.js with
    // strong caching, so a revalidating reload gets a 304 here — pass null body.
    var nullBody = out.res.statusCode === 101 || out.res.statusCode === 204 || out.res.statusCode === 205 || out.res.statusCode === 304;
    // Sanitize headers: drop any whose name/value the Headers/Response constructor
    // would reject (a single bad header otherwise throws synchronously and rejects
    // respondWith → opaque "ServiceWorker unexpected error" / NS_ERROR_CORRUPTED).
    const safe = {};
    for (const k in out.res.headers) {
      try { new Headers({ [k]: String(out.res.headers[k]) }); safe[k] = out.res.headers[k]; }
      catch (he) { /* skip the offending header but keep serving */ }
    }
    return new Response(nullBody ? null : out.stream, { status: out.res.statusCode, statusText: out.res.statusMessage, headers: safe });
   } catch (e) {
    // Never let respondWith reject — surface the real reason as a readable,
    // COEP-carrying 500 instead of an opaque browser error in the iframe.
    return new Response('FoundryNodeEngine preview SW error: ' + ((e && (e.stack || e.message)) || e), { status: 500, headers: COEP });
   }
  })());
});
`;
}

/**
 * Page-side bridge: handle one `{ id, req }` message from the service worker by
 * routing it through the `RequestProxy` and streaming the reply back. The page
 * wires this onto its end of the `MessagePort` it transferred to the SW.
 *
 * It posts a `head` message as soon as the runtime flushes headers (which, for a
 * non-HTML response, is BEFORE the body completes), then one `chunk` per body
 * chunk, then `end` — so the SW can reconstruct a streaming `Response`.
 *
 * `end` is posted in a `finally`, so even if the body stream errors mid-flight
 * (e.g. a dev server aborts a 504 "Outdated Optimize Dep" and tears down its
 * response), the SW always sees end-of-body and closes its `ReadableStream`
 * cleanly — the iframe gets the status it was given instead of a hung request
 * (Firefox would otherwise report a SW "unexpected error" / NS_ERROR_CORRUPTED).
 */
export function createProxyBridge(proxy: RequestProxy): (data: { id: number; req: ProxyRequest }, post: (msg: ProxyBridgeMessage) => void) => Promise<void> {
  return async (data, post) => {
    const res = await proxy.handle(data.req);
    post({ id: data.id, type: "head", res: { statusCode: res.statusCode, statusMessage: res.statusMessage, headers: res.headers } });
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        post({ id: data.id, type: "chunk", chunk: value });
      }
    } catch {
      // Body stream errored after headers were sent — stop streaming; the SW
      // still gets `end` below and closes the (possibly partial) response.
    } finally {
      post({ id: data.id, type: "end" });
    }
  };
}

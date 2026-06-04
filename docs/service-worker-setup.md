# Service-worker setup (live preview)

FoundryNodeEngine routes **iframe previews** (and the absolute-path requests an
app makes, like `GET /api/x`) through a service worker. The SW intercepts
same-origin fetches and forwards them to the in-page runtime, which answers via
`RequestProxy.handle`. (Direct, SW-free dispatch is also available — `fp.request(port, …)` — and is all you need for tests/headless use.)

Two browser rules make the SW a **file you must serve**, not bundle:

1. a service worker must be served from the **same origin** as the page, and
2. it must be served with a **JavaScript `Content-Type`** (e.g.
   `text/javascript`). SPA dev servers that fall back to `text/html` for unknown
   routes silently break registration.

So a file has to answer at `/__sw__.js` with a JS content-type. The runtime
*generates* that file's source for you — `buildServiceWorker()` returns it as a
string. Below: how to serve it in each setup, plus the isolation headers.

## The isolation headers (required everywhere)

SharedArrayBuffer needs the document to be cross-origin isolated:

```
Cross-Origin-Embedder-Policy: require-corp   # or 'credentialless' (more lenient)
Cross-Origin-Opener-Policy:   same-origin
```

Scope these to your studio route only — applying them globally breaks
cross-origin images/scripts elsewhere. The package exports helpers:

```ts
import { ISOLATION_HEADERS, studioHeaderRules, SERVICE_WORKER_HEADERS } from "foundry-node-engine";
```

## Vite

```ts
// vite.config.ts
import { defineConfig } from "vite";
import { foundryNodeEngineVite } from "foundry-node-engine";

export default defineConfig({
  plugins: [foundryNodeEngineVite()],  // serves /__sw__.js + sets COEP/COOP on the dev server
});
```

Then boot with the default `swUrl` (`/__sw__.js`), or pass a custom path:
`foundryNodeEngineVite({ path: "/foo/__sw__.js" })` + `FoundryNodeEngine.boot({ swUrl: "/foo/__sw__.js" })`.

## Next.js (App Router)

```ts
// app/__sw__.js/route.ts
import { NextResponse } from "next/server";
import { buildServiceWorker, SERVICE_WORKER_HEADERS } from "foundry-node-engine";

export function GET() {
  return new NextResponse(buildServiceWorker(), { headers: SERVICE_WORKER_HEADERS });
}
```

The folder name is literally `__sw__.js`, so Next matches `GET /__sw__.js`. Scope
the isolation headers to your studio segment in `next.config.ts`:

```ts
import { studioHeaderRules } from "foundry-node-engine";

const nextConfig = {
  async headers() {
    // Applies COEP/COOP to the /vibecode segment only; your global headers stay
    // off it. Pass (isProduction, yourGlobalSecurityHeaders).
    return studioHeaderRules(process.env.NODE_ENV === "production", globalSecurityHeaders);
  },
};
```

## Any custom server (Node http, Express, …)

```js
import { buildServiceWorker, SERVICE_WORKER_HEADERS, ISOLATION_HEADERS } from "foundry-node-engine";

const SW = buildServiceWorker();

server.on("request", (req, res) => {
  if (req.url === "/__sw__.js") {
    res.writeHead(200, SERVICE_WORKER_HEADERS);  // JS content-type + Service-Worker-Allowed:/ + no-store
    return res.end(SW);
  }
  // every studio document also needs the isolation headers:
  for (const [k, v] of Object.entries(ISOLATION_HEADERS)) res.setHeader(k, v);
  // … serve your page …
});
```

There's also a framework-agnostic one-liner — `serveFoundryNodeEngine(request)`
returns a `Response` for `/__sw__.js` (or `null` to fall through) for any
`Request`/`Response` runtime. See [examples/serve.js](../examples/serve.js).

## Wiring the page ↔ SW bridge

The SW forwards each request to the page over a `MessagePort`; the page answers
with a `RequestProxy`:

```js
import { FoundryNodeEngine, proxyForRegistry, createProxyBridge, previewUrl } from "foundry-node-engine";

const fp = await FoundryNodeEngine.boot({ swUrl: "/__sw__.js", files: { /* … */ } });

// 1) a proxy over this runtime's server registry
const proxy = proxyForRegistry(fp.getEngine().getServerRegistry());

// 2) hand the SW a port; answer its requests via the proxy. Bind to the
//    CONTROLLING worker and RE-ARM on controllerchange / fp:need-bind — the SW
//    can update/restart independently, and `controller` may still be null the
//    instant `ready` resolves (e.g. right after an Unregister + reload).
const bridge = createProxyBridge(proxy);
await navigator.serviceWorker.ready;
const bind = () => {
  const sw = navigator.serviceWorker.controller;
  if (!sw) return;                          // not controlled yet — controllerchange will fire
  const channel = new MessageChannel();
  channel.port1.onmessage = (e) => bridge(e.data, (msg) => channel.port1.postMessage(msg));
  sw.postMessage({ type: "fp:bind" }, [channel.port2]);
};
bind();
navigator.serviceWorker.addEventListener("controllerchange", bind);
navigator.serviceWorker.addEventListener("message", (e) => {
  if (e.data?.type === "fp:need-bind") bind();   // SW restarted → re-arm it
});

// 3) point an iframe at the preview URL once the server is listening
fp.run("/app/server.js");                  // listens on, say, 3000
iframe.src = previewUrl(3000, "/");        // → /__fp__/p/3000/
```

The previewed app can issue **`POST`/`PUT` with a request body** and client-side
`fetch`/XHR freely — the SW forwards the method, headers, and body to the
runtime (stamping `Content-Length` itself, since it's a forbidden header the
browser hides from the SW, so `express.json()` and other body parsers see the
body). A relative call like `fetch('/api/x')` from the iframe routes to the
app's own server via the client→port affinity recorded on its navigation (and
recovered from the `Referer` if the SW restarted mid-session).

## Common failure: "ServiceWorker registration failed"

If you see the SW fail to register, or the iframe shows
`FoundryNodeEngine runtime not connected`, check in order:

1. `/__sw__.js` responds with a **JS content-type** (not `text/html`).
2. The document is **cross-origin isolated** (`crossOriginIsolated === true` in
   the console; otherwise the COEP/COOP headers are missing or wrong).
3. The page actually transferred its `MessagePort` via the `fp:bind` message
   **after** `navigator.serviceWorker.ready`.

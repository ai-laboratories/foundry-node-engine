/**
 * request-proxy tests (P12) — URL classification, preview dispatch + HTML
 * injection, and the allowlist-gated CORS proxy.
 */
import { describe, it, expect } from "vitest";
import { ServerRegistry, type VirtualResponse } from "@/polyfills/net/server-registry";
import { streamFromBytes, collectStream } from "@/helpers/web-stream";
import {
  RequestProxy,
  proxyForRegistry,
  previewUrl,
  corsProxyUrl,
  parsePreview,
  parseCors,
  hostAllowed,
  injectPreviewScript,
  PREVIEW_CLIENT_SCRIPT,
  type ProxyRequest,
} from "@/request-proxy";

const enc = (s: string) => new TextEncoder().encode(s);
// Drain a streaming proxy/virtual response body into a string (P14a: bodies are
// ReadableStreams now, not Uint8Arrays).
const text = (res: { body: ReadableStream<Uint8Array> }) => collectStream(res.body).then((b) => new TextDecoder().decode(b));

// A fixed-byte VirtualResponse (body wrapped as a single-chunk stream).
function fixed(statusCode: number, statusMessage: string, headers: Record<string, string>, bytes: Uint8Array): VirtualResponse {
  return { statusCode, statusMessage, headers, body: streamFromBytes(bytes) };
}

const reqFor = (url: string, extra: Partial<ProxyRequest> = {}): ProxyRequest => ({ method: "GET", url, headers: {}, body: new Uint8Array(0), ...extra });

// Register a one-shot HTTP server returning a fixed response.
function registryWith(port: number, response: VirtualResponse): ServerRegistry {
  const reg = new ServerRegistry();
  reg.listenHttp(port, { dispatch: async () => response });
  return reg;
}

describe("url helpers", () => {
  it("previewUrl / parsePreview round-trip + query preservation", () => {
    expect(previewUrl(3000, "/")).toBe("/__fp__/p/3000/");
    expect(parsePreview("/__fp__/p/3000/api/x?q=1")).toEqual({ port: 3000, path: "/api/x?q=1" });
    expect(parsePreview("/__fp__/p/3000")).toEqual({ port: 3000, path: "/" });
    expect(parsePreview("/not/preview")).toBeNull();
    expect(parsePreview("/__fp__/p/notaport/x")).toBeNull();
  });
  it("corsProxyUrl / parseCors round-trip", () => {
    const u = corsProxyUrl("https://api.example.com/data?a=b");
    expect(parseCors(u)).toBe("https://api.example.com/data?a=b");
    expect(parseCors("/__fp__/p/3000/")).toBeNull();
  });
  it("hostAllowed: exact, subdomain, wildcard", () => {
    expect(hostAllowed("api.example.com", ["example.com"])).toBe(true);
    expect(hostAllowed("example.com", ["example.com"])).toBe(true);
    expect(hostAllowed("evil.com", ["example.com"])).toBe(false);
    expect(hostAllowed("anything.io", ["*"])).toBe(true);
  });
  it("injectPreviewScript inserts before </head> / into <body> / prepends", () => {
    expect(injectPreviewScript("<head></head>", "X")).toContain("X</script></head>");
    expect(injectPreviewScript("<body><p>", "X")).toMatch(/<body>.*data-fp-preview/);
    expect(injectPreviewScript("plain", "X")).toMatch(/^<script data-fp-preview>X<\/script>plain/);
  });
  it("injectPreviewScript keeps a leading <!doctype html> FIRST (no Quirks Mode)", () => {
    // A doc with no <head>/<body> but a leading doctype (e.g. the SCSS demo page)
    // must keep the doctype as the very first bytes, with the script AFTER it.
    const out = injectPreviewScript('<!doctype html><meta charset="utf-8"><div>hi</div>', "X");
    expect(out.startsWith("<!doctype html>")).toBe(true); // doctype still first → Standards Mode
    expect(out).toMatch(/^<!doctype html><script data-fp-preview>X<\/script>/i);
  });
});

describe("RequestProxy — preview", () => {
  it("dispatches to the port + injects the client script into HTML", async () => {
    const reg = registryWith(3000, fixed(200, "OK", { "content-type": "text/html" }, enc("<html><head></head><body>hi</body></html>")));
    const proxy = proxyForRegistry(reg);
    const res = await proxy.handle(reqFor(previewUrl(3000, "/")));
    expect(res.statusCode).toBe(200);
    const html = await text(res);
    expect(html).toContain("data-fp-preview");
    expect(html).toContain(PREVIEW_CLIENT_SCRIPT.slice(0, 20));
    expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");
    // Embeddable in a cross-origin-isolated (COEP) studio page — without this the
    // browser blocks the preview iframe ("refused to connect" / blank).
    expect(res.headers["cross-origin-embedder-policy"]).toBe("require-corp");
  });
  it("injects ONE well-formed <script> — the wait-reset code never closes it early", async () => {
    // Regression: the wait-counter reset prepended to the injected blob must be
    // RAW JS. A nested </script> would close the single injected <script data-fp-
    // preview> tag early, leaking the WebSocket shim into the DOM as text (which
    // breaks HMR + throws "expected expression, got '<'" in the iframe).
    const reg = registryWith(3000, fixed(200, "OK", { "content-type": "text/html" }, enc("<html><head></head><body>hi</body></html>")));
    const html = await text(await proxyForRegistry(reg).handle(reqFor(previewUrl(3000, "/"))));
    const open = html.indexOf("<script data-fp-preview>");
    expect(open).toBeGreaterThanOrEqual(0);
    const block = html.slice(open + "<script data-fp-preview>".length);
    const firstClose = block.indexOf("</script>");
    const body = block.slice(0, firstClose);
    // The reset code AND the shim live in the SAME script block (nothing closed it
    // between them) → the shim's `window.WebSocket = FPWebSocket` is reached.
    expect(body).toContain("fp:wait:"); // the wait-reset code
    expect(body).toContain("window.WebSocket = FPWebSocket"); // the shim, same block
  });
  it("leaves non-HTML responses untouched", async () => {
    const reg = registryWith(3000, fixed(200, "OK", { "content-type": "application/json" }, enc('{"ok":true}')));
    const res = await proxyForRegistry(reg).handle(reqFor(previewUrl(3000, "/api")));
    expect(await text(res)).toBe('{"ok":true}');
  });
  it("502 (COEP-carrying) when no server listens — for a subresource/XHR request", async () => {
    // A non-document request (e.g. a JS/CSS subresource) gets a fast, readable 502.
    const res = await proxyForRegistry(new ServerRegistry()).handle(
      reqFor(previewUrl(4000, "/main.js"), { headers: { "sec-fetch-dest": "script" } }),
    );
    expect(res.statusCode).toBe(502);
    // The error MUST be COEP-stamped, else the isolated iframe hard-blocks it
    // (Firefox NS_ERROR_BLOCKED_BY_POLICY) instead of surfacing it / recovering.
    expect(res.headers["cross-origin-embedder-policy"]).toBe("require-corp");
    expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");
  });
  it("serves a self-reloading 'starting' page for a DOCUMENT load when the port isn't up", async () => {
    // The iframe's own navigation (sec-fetch-dest: iframe) hits the dev-server
    // restart gap — show a COEP-stamped wait page that polls, not a bare 502.
    const res = await proxyForRegistry(new ServerRegistry()).handle(
      reqFor(previewUrl(5173, "/"), { headers: { "sec-fetch-dest": "iframe", accept: "text/html" } }),
    );
    expect(res.statusCode).toBe(503); // "starting", distinct from a hard 502
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.headers["cross-origin-embedder-policy"]).toBe("require-corp");
    const html = await text(res);
    expect(html).toContain("Waiting for the dev server");
    expect(html).toContain("location.reload()"); // it polls by reloading
    expect(html).toContain("fp:wait:5173"); // bounded via a per-port attempt counter
  });
  it("404 for an unrecognised route", async () => {
    const res = await proxyForRegistry(new ServerRegistry()).handle(reqFor("/random"));
    expect(res.statusCode).toBe(404);
  });
  it("request(port) dispatches directly", async () => {
    const reg = registryWith(8080, fixed(201, "Created", {}, enc("done")));
    const res = await proxyForRegistry(reg).request(8080, { method: "POST", path: "/x" });
    expect(res.statusCode).toBe(201);
    expect(await text(res)).toBe("done");
  });
});

describe("RequestProxy — CORS proxy", () => {
  const fakeFetch = ((async (url: string, init?: RequestInit) => {
    return new Response(`fetched:${url}:${init?.method}`, { status: 200, headers: { "content-type": "text/plain" } });
  }) as unknown) as typeof fetch;

  it("403 when the host is not in allowedFetchDomains", async () => {
    const proxy = new RequestProxy({ resolveRegistry: () => undefined, allowedFetchDomains: ["example.com"], fetchImpl: fakeFetch });
    const res = await proxy.handle(reqFor(corsProxyUrl("https://evil.com/x")));
    expect(res.statusCode).toBe(403);
  });
  it("proxies an allowed external fetch + adds CORS headers", async () => {
    const proxy = new RequestProxy({ resolveRegistry: () => undefined, allowedFetchDomains: ["example.com"], fetchImpl: fakeFetch });
    const res = await proxy.handle(reqFor(corsProxyUrl("https://api.example.com/data")));
    expect(res.statusCode).toBe(200);
    expect(await text(res)).toContain("fetched:https://api.example.com/data");
    expect(res.headers["access-control-allow-origin"]).toBe("*");
  });
  it("400 on an invalid target url", async () => {
    const proxy = new RequestProxy({ resolveRegistry: () => undefined, allowedFetchDomains: ["*"], fetchImpl: fakeFetch });
    const res = await proxy.handle(reqFor(corsProxyUrl("not-a-url")));
    expect(res.statusCode).toBe(400);
  });
  it("no allowlist ⇒ no external egress (loud 403, never silent)", async () => {
    const proxy = new RequestProxy({ resolveRegistry: () => undefined, fetchImpl: fakeFetch });
    const res = await proxy.handle(reqFor(corsProxyUrl("https://api.example.com/x")));
    expect(res.statusCode).toBe(403);
  });
});

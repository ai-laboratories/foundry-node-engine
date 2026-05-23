/**
 * service-worker tests (P12) — the routing helpers, the generated SW source's
 * shape + syntactic validity, and the page-side proxy bridge.
 */
import { describe, it, expect } from "vitest";
import {
  resolveFetchTarget,
  parsePortFromNavigation,
  buildServiceWorker,
  createProxyBridge,
  type ProxyBridgeMessage,
} from "@/service-worker";
import { RequestProxy, previewUrl, type ProxyRequest } from "@/request-proxy";

describe("resolveFetchTarget", () => {
  it("forwards already-prefixed requests unchanged", () => {
    expect(resolveFetchTarget("/__fp__/p/3000/api", "?q=1", null)).toBe("/__fp__/p/3000/api?q=1");
    expect(resolveFetchTarget("/__fp__/cors", "?url=x", null)).toBe("/__fp__/cors?url=x");
  });
  it("rewrites a bare path to the client's active port", () => {
    expect(resolveFetchTarget("/api/users", "", 3000)).toBe("/__fp__/p/3000/api/users");
  });
  it("passes through when the client has no active port", () => {
    expect(resolveFetchTarget("/api/users", "", null)).toBeNull();
  });
});

describe("parsePortFromNavigation", () => {
  it("extracts the port from a preview navigation", () => {
    expect(parsePortFromNavigation("/__fp__/p/5173/index.html")).toBe(5173);
    expect(parsePortFromNavigation("/__fp__/p/5173")).toBe(5173);
  });
  it("null for non-preview paths", () => {
    expect(parsePortFromNavigation("/about")).toBeNull();
    expect(parsePortFromNavigation("/__fp__/cors")).toBeNull();
  });
});

describe("buildServiceWorker", () => {
  const src = buildServiceWorker();
  it("wires the SW lifecycle + fetch interception", () => {
    expect(src).toContain("self.skipWaiting()");
    expect(src).toContain("self.clients.claim()");
    expect(src).toContain("addEventListener('fetch'");
    expect(src).toContain("addEventListener('message'");
    expect(src).toContain("'fp:bind'");
  });
  it("embeds the routing functions verbatim (single source, no drift)", () => {
    expect(src).toContain("function resolveFetchTarget");
    expect(src).toContain("function parsePortFromNavigation");
    expect(src).toContain('"/__fp__/p"'); // PREVIEW_PREFIX literal baked in
  });
  it("reconstructs a streaming Response from the head/chunk/end protocol (P14a)", () => {
    expect(src).toContain("new ReadableStream"); // body stream rebuilt SW-side
    expect(src).toContain("'head'");
    expect(src).toContain("'chunk'");
    expect(src).toContain("'end'");
    expect(src).toContain("out.stream"); // streamed into new Response
  });
  it("relays WebSocket frames both directions (P14b)", () => {
    expect(src).toContain("function resolveWsPort"); // embedded verbatim
    expect(src).toContain("wsClients"); // socketId → iframe client map
    expect(src).toContain("'ws:open'");
    expect(src).toContain("'ws:send'");
    expect(src).toContain("'ws:error'");
  });
  it("is syntactically valid JavaScript", () => {
    // new Function compiles (but doesn't run) the body — catches syntax errors,
    // incl. the embedded toString'd functions.
    expect(() => new Function(src)).not.toThrow();
  });
});

describe("createProxyBridge", () => {
  it("routes an SW message through the proxy and streams the reply back as head→chunk→end", async () => {
    // A proxy whose registry has no server → a 502 (we only assert the wiring).
    const proxy = new RequestProxy({ resolveRegistry: () => undefined });
    const bridge = createProxyBridge(proxy);
    const posted: ProxyBridgeMessage[] = [];
    const req: ProxyRequest = { method: "GET", url: previewUrl(3000, "/"), headers: {}, body: new Uint8Array(0) };
    await bridge({ id: 7, req }, (msg) => posted.push(msg));
    // Every message carries the request id; the sequence is head, chunk(s), end.
    expect(posted.every((m) => m.id === 7)).toBe(true);
    const head = posted[0];
    expect(head.type).toBe("head");
    if (head.type === "head") expect(head.res.statusCode).toBe(502);
    expect(posted[posted.length - 1].type).toBe("end");
  });
});

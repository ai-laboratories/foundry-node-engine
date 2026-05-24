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
  it("re-acquires the runtime port on demand (lazy rebind, P14c liveness)", () => {
    // A restarted SW has runtimePort === null; it must ask clients to rebind.
    expect(src).toContain("function ensureRuntimePort");
    expect(src).toContain("'fp:need-bind'");
    expect(src).toContain("includeUncontrolled: true"); // reaches the page client
    expect(src).toContain("callRuntime"); // routed through ensureRuntimePort
  });
  it("is syntactically valid JavaScript", () => {
    // new Function compiles (but doesn't run) the body — catches syntax errors,
    // incl. the embedded toString'd functions.
    expect(() => new Function(src)).not.toThrow();
  });
});

describe("service worker liveness — lazy port re-acquisition (P14c)", () => {
  // Evaluate the generated SW in a fake worker scope and drive one fetch through
  // it with NO port bound (simulating a restarted, idle-terminated SW). The SW
  // must broadcast `fp:need-bind`, accept a fresh `fp:bind` port, then serve.
  function loadSw() {
    const listeners: Record<string, ((e: unknown) => void)[]> = {};
    const broadcasts: unknown[] = [];
    const fakeClients = [{ postMessage: (m: unknown) => broadcasts.push(m) }];
    const fakeSelf = {
      location: { origin: "http://localhost" },
      skipWaiting() {},
      clients: { claim() {}, matchAll: async () => fakeClients },
      addEventListener(type: string, fn: (e: unknown) => void) {
        (listeners[type] ||= []).push(fn);
      },
    };
    // Under vitest's SSR transform, the routing functions embedded via
    // `.toString()` reference their imported prefix constants as
    // `__vite_ssr_import_N__.FP_PREFIX` (a TEST-ONLY artifact — the tsup build
    // inlines them cleanly). Stub those names so the source runs here; in
    // production the SW declares the prefixes as literals and these are unused.
    const src = buildServiceWorker();
    const prefixes = { FP_PREFIX: "/__fp__", PREVIEW_PREFIX: "/__fp__/p" };
    const importVars = [...new Set(src.match(/__vite_ssr_import_\d+__/g) || [])];
    const args: unknown[] = [fakeSelf, ...importVars.map(() => prefixes)];
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function("self", ...importVars, src)(...args);
    const fire = (type: string, e: unknown) => (listeners[type] || []).forEach((fn) => fn(e));
    return { fire, broadcasts };
  }

  it("asks clients to rebind, then serves once a fresh port arrives", async () => {
    const { fire, broadcasts } = loadSw();

    // A navigate to a preview URL records the client→port affinity AND triggers
    // the fetch path (target already prefixed → forwarded to the runtime).
    let resolved: Response | null = null;
    const event = {
      clientId: "c1",
      request: {
        url: "http://localhost/__fp__/p/3000/",
        method: "GET",
        mode: "navigate",
        headers: { forEach() {} },
        arrayBuffer: async () => new ArrayBuffer(0),
      },
      respondWith(p: Promise<Response>) {
        p.then((r) => (resolved = r));
      },
    };
    fire("fetch", event);

    // With no port bound, the SW broadcasts fp:need-bind to its window clients.
    await new Promise((r) => setTimeout(r, 30));
    expect(broadcasts).toContainEqual({ type: "fp:need-bind" });

    // The page answers with a fresh port and serves head→end for the request.
    const channel = new MessageChannel();
    channel.port1.onmessage = (e: MessageEvent) => {
      const id = (e.data as { id: number }).id;
      channel.port1.postMessage({ id, type: "head", res: { statusCode: 200, statusMessage: "OK", headers: {} } });
      channel.port1.postMessage({ id, type: "end" });
    };
    fire("message", { data: { type: "fp:bind" }, ports: [channel.port2] });

    // The pending fetch now resolves with the served response (not a 503).
    for (let i = 0; i < 50 && !resolved; i++) await new Promise((r) => setTimeout(r, 20));
    expect(resolved).not.toBeNull();
    expect(resolved!.status).toBe(200);
  });

  it("returns a null-body Response for a 304 (Vite immutable dep revalidation)", async () => {
    // `new Response(<stream>, { status: 304 })` THROWS — 304 is a null-body status.
    // Vite serves .vite/deps/*.js immutable, so a reload revalidates → 304. The SW
    // must pass a null body, else respondWith rejects (NS_ERROR_CORRUPTED_CONTENT).
    const { fire } = loadSw();
    // Bind a port up front; the page answers this request with a bare 304 (no body).
    const channel = new MessageChannel();
    channel.port1.onmessage = (e: MessageEvent) => {
      const id = (e.data as { id: number }).id;
      channel.port1.postMessage({ id, type: "head", res: { statusCode: 304, statusMessage: "Not Modified", headers: {} } });
      channel.port1.postMessage({ id, type: "end" });
    };
    fire("message", { data: { type: "fp:bind" }, ports: [channel.port2] });

    let resolved: Response | null = null;
    let rejected: unknown = null;
    fire("fetch", {
      clientId: "c1",
      request: {
        url: "http://localhost/__fp__/p/3000/deps/react.js",
        method: "GET",
        mode: "navigate", // sets the client→port affinity in one shot
        headers: { forEach() {} },
        arrayBuffer: async () => new ArrayBuffer(0),
      },
      respondWith(p: Promise<Response>) {
        p.then((r) => (resolved = r)).catch((e) => (rejected = e));
      },
    });

    for (let i = 0; i < 50 && !resolved && !rejected; i++) await new Promise((r) => setTimeout(r, 20));
    expect(rejected).toBeNull(); // did NOT throw constructing the Response
    expect(resolved).not.toBeNull();
    expect(resolved!.status).toBe(304);
    expect(resolved!.body).toBeNull(); // null-body, per spec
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

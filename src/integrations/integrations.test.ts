/**
 * integrations tests (P13) — header policy + predicates, the fetch-server, and
 * the Vite plugin. (The Next /__sw__.js route is tested in its own colocated
 * file under src/app.)
 */
import { describe, it, expect } from "vitest";
import {
  SW_PATH,
  ISOLATION_HEADERS,
  SERVICE_WORKER_HEADERS,
  isolationHeaders,
  isolationHeadersConfig,
  sharedArrayBufferAvailable,
  crossOriginIsolationActive,
  canUseSyncChannel,
  VIBECODE_PATH,
  VIBECODE_CSP,
  vibecodeSegmentHeaders,
  studioHeaderRules,
} from "@/integrations/headers";
import { serveFoundryNodeEngine } from "@/integrations/fetch-server";
import { foundryNodeEngineVite } from "@/integrations/vite-plugin";

describe("headers + isolation policy", () => {
  it("COEP/COOP are the values that unlock SharedArrayBuffer", () => {
    expect(ISOLATION_HEADERS["Cross-Origin-Embedder-Policy"]).toBe("require-corp");
    expect(ISOLATION_HEADERS["Cross-Origin-Opener-Policy"]).toBe("same-origin");
  });
  it("the SW headers carry the JS type + broad scope + no-cache", () => {
    expect(SERVICE_WORKER_HEADERS["Content-Type"]).toContain("javascript");
    expect(SERVICE_WORKER_HEADERS["Service-Worker-Allowed"]).toBe("/");
    expect(SERVICE_WORKER_HEADERS["Cache-Control"]).toContain("no-store");
  });
  it("isolationHeaders merges extras (caller wins)", () => {
    expect(isolationHeaders({ "X-A": "1" })).toMatchObject({ "Cross-Origin-Opener-Policy": "same-origin", "X-A": "1" });
  });
  it("isolationHeadersConfig shapes a Next headers() entry for a scoped source", () => {
    const cfg = isolationHeadersConfig("/studio/:path*");
    expect(cfg.source).toBe("/studio/:path*");
    expect(cfg.headers).toContainEqual({ key: "Cross-Origin-Embedder-Policy", value: "require-corp" });
  });
});

describe("studio segment isolation (SAB switch) for /vibecode", () => {
  it("the segment headers turn SAB on (COEP/COOP) + carry the preview CSP", () => {
    const h = Object.fromEntries(vibecodeSegmentHeaders().map((x) => [x.key, x.value]));
    expect(h["Cross-Origin-Embedder-Policy"]).toBe("require-corp");
    expect(h["Cross-Origin-Opener-Policy"]).toBe("same-origin");
    expect(h["Content-Security-Policy"]).toBe(VIBECODE_CSP);
  });
  it("the preview CSP allows blob: workers + wasm-eval + framing the preview, and is NOT frame-ancestors:none", () => {
    expect(VIBECODE_CSP).toContain("worker-src 'self' blob:");
    expect(VIBECODE_CSP).toContain("'wasm-unsafe-eval'");
    expect(VIBECODE_CSP).toContain("frame-src 'self' blob:");
    expect(VIBECODE_CSP).not.toContain("frame-ancestors 'none'");
  });

  it("studioHeaderRules: dev → only the /vibecode isolation entry", () => {
    const rules = studioHeaderRules(false, [{ key: "X-Global", value: "1" }]);
    expect(rules).toHaveLength(1);
    expect(rules[0].source).toBe(`${VIBECODE_PATH}/:path*`);
    expect(rules[0].headers).toContainEqual({ key: "Cross-Origin-Embedder-Policy", value: "require-corp" });
  });
  it("studioHeaderRules: prod → global headers everywhere EXCEPT /vibecode + the isolated /vibecode entry", () => {
    const global = [{ key: "X-Global", value: "1" }];
    const rules = studioHeaderRules(true, global);
    expect(rules).toHaveLength(2);
    // global entry uses a negative lookahead so it never matches /vibecode.
    expect(rules[0].source).toBe("/((?!vibecode(?:/|$)).*)");
    expect(rules[0].headers).toBe(global);
    expect(rules[1].source).toBe(`${VIBECODE_PATH}/:path*`);
    expect(rules[1].headers).toContainEqual({ key: "Cross-Origin-Opener-Policy", value: "same-origin" });
  });
});

describe("capability predicates", () => {
  it("SharedArrayBuffer is available under vitest (node)", () => {
    expect(sharedArrayBufferAvailable()).toBe(true);
  });
  it("crossOriginIsolationActive is false in node (no crossOriginIsolated global)", () => {
    expect(crossOriginIsolationActive()).toBe(false);
  });
  it("canUseSyncChannel is true in node (SAB present, no isolation flag to fail)", () => {
    expect(canUseSyncChannel()).toBe(true);
  });
  it("canUseSyncChannel is false when the browser reports non-isolation", () => {
    const g = globalThis as { crossOriginIsolated?: boolean };
    const prev = g.crossOriginIsolated;
    g.crossOriginIsolated = false;
    try {
      expect(canUseSyncChannel()).toBe(false);
    } finally {
      if (prev === undefined) delete g.crossOriginIsolated;
      else g.crossOriginIsolated = prev;
    }
  });
});

describe("serveFoundryNodeEngine (framework-agnostic)", () => {
  it("serves the worker at /__sw__.js with the right headers + body", async () => {
    const res = serveFoundryNodeEngine(new Request(`https://app.test${SW_PATH}`));
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    expect(res!.headers.get("content-type")).toContain("javascript");
    expect(res!.headers.get("service-worker-allowed")).toBe("/");
    expect(await res!.text()).toContain("addEventListener('fetch'");
  });
  it("returns null for paths it doesn't own", () => {
    expect(serveFoundryNodeEngine(new Request("https://app.test/api/x"))).toBeNull();
  });
});

describe("foundryNodeEngineVite plugin", () => {
  // Simulate Vite's configureServer + middleware chain.
  function run(plugin: ReturnType<typeof foundryNodeEngineVite>, url: string) {
    let handler!: (req: { url?: string }, res: FakeRes, next: () => void) => void;
    plugin.configureServer({ middlewares: { use: (h) => (handler = h as typeof handler) } });
    const res = new FakeRes();
    let nextCalled = false;
    handler({ url }, res, () => (nextCalled = true));
    return { res, nextCalled };
  }
  class FakeRes {
    headers: Record<string, string> = {};
    body: string | undefined;
    ended = false;
    setHeader(k: string, v: string) {
      this.headers[k] = v;
    }
    end(b?: string) {
      this.body = b;
      this.ended = true;
    }
  }

  it("exposes the plugin shape", () => {
    const p = foundryNodeEngineVite();
    expect(p.name).toBe("foundry-node-engine");
    expect(typeof p.configureServer).toBe("function");
  });
  it("serves the worker at /__sw__.js (and stops the chain)", () => {
    const { res, nextCalled } = run(foundryNodeEngineVite(), "/__sw__.js");
    expect(res.ended).toBe(true);
    expect(res.body).toContain("addEventListener('fetch'");
    expect(res.headers["Service-Worker-Allowed"]).toBe("/");
    expect(nextCalled).toBe(false);
  });
  it("sets isolation headers + passes other requests through", () => {
    const { res, nextCalled } = run(foundryNodeEngineVite(), "/index.html");
    expect(res.headers["Cross-Origin-Embedder-Policy"]).toBe("require-corp");
    expect(res.headers["Cross-Origin-Opener-Policy"]).toBe("same-origin");
    expect(nextCalled).toBe(true);
    expect(res.ended).toBe(false);
  });
});

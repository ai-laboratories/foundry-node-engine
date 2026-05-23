/**
 * P12 integration — a server started inside the engine, reached through the
 * proxy exactly as the service worker would route it.
 * =========================================================================
 *
 * Drives the whole preview pipeline minus the (un-runnable-in-node) SW: run a
 * program that starts an http server → build a proxy from the engine's registry
 * → forward requests through the page-side bridge (the same call the SW makes)
 * → assert the HTML came back with the live-preview script injected, and that
 * client-affinity rewriting routes an app's absolute `/api` path to its server.
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";
import { proxyForRegistry, previewUrl, type ProxyRequest } from "@/request-proxy";
import { resolveFetchTarget, createProxyBridge, type ProxyBridgeMessage } from "@/service-worker";
import { collectStream } from "@/helpers/web-stream";

const dec = (b: Uint8Array) => new TextDecoder().decode(b);
// Drain a streaming proxy-response body into text (P14a).
const text = (res: { body: ReadableStream<Uint8Array> }) => collectStream(res.body).then(dec);

// Reassemble the bridge's head→chunk*→end message stream into a status + body
// (exactly what the SW does to build its streaming Response).
function reassemble(posted: ProxyBridgeMessage[]): { statusCode: number; body: string } {
  const head = posted.find((m) => m.type === "head");
  if (!head || head.type !== "head") throw new Error("no head message");
  const chunks = posted.filter((m): m is Extract<ProxyBridgeMessage, { type: "chunk" }> => m.type === "chunk");
  const body = chunks.map((c) => dec(c.chunk)).join("");
  return { statusCode: head.res.statusCode, body };
}

const SERVER = `
  const http = require('http');
  http.createServer((req, res) => {
    if (req.url === '/api/ping') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ pong: true }));
    } else {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><html><head><title>App</title></head><body>Hello</body></html>');
    }
  }).listen(3000);
`;

function bootServer(): ScriptEngine {
  const vol = new MemoryVolume();
  vol.writeFileSync("/app/server.js", SERVER);
  const engine = new ScriptEngine(vol, { cwd: "/app" });
  engine.runFile("/app/server.js");
  return engine;
}

describe("preview round-trip through the proxy", () => {
  it("serves the index HTML with the client script injected", async () => {
    const engine = bootServer();
    expect(engine.getServerRegistry().hasHttp(3000)).toBe(true);

    const proxy = proxyForRegistry(engine.getServerRegistry());
    const res = await proxy.handle({ method: "GET", url: previewUrl(3000, "/"), headers: {}, body: new Uint8Array(0) });
    expect(res.statusCode).toBe(200);
    const html = await text(res);
    expect(html).toContain("<title>App</title>");
    expect(html).toContain("data-fp-preview"); // injected
  });

  it("client-affinity rewriting routes an absolute /api path to the server", async () => {
    const engine = bootServer();
    const proxy = proxyForRegistry(engine.getServerRegistry());

    // The SW would rewrite a bare /api/ping from a client whose active port is 3000.
    const target = resolveFetchTarget("/api/ping", "", 3000);
    expect(target).toBe("/__fp__/p/3000/api/ping");

    const res = await proxy.handle({ method: "GET", url: target!, headers: {}, body: new Uint8Array(0) });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(await text(res))).toEqual({ pong: true });
  });

  it("the page-side bridge streams an SW request message back as head→chunk→end", async () => {
    const engine = bootServer();
    const bridge = createProxyBridge(proxyForRegistry(engine.getServerRegistry()));
    const posted: ProxyBridgeMessage[] = [];
    const req: ProxyRequest = { method: "GET", url: previewUrl(3000, "/api/ping"), headers: {}, body: new Uint8Array(0) };
    await bridge({ id: 1, req }, (m) => posted.push(m));
    // The protocol shape: a head, then ≥1 chunk, then a terminating end.
    expect(posted[0].type).toBe("head");
    expect(posted[posted.length - 1].type).toBe("end");
    const { statusCode, body } = reassemble(posted);
    expect(statusCode).toBe(200);
    expect(JSON.parse(body)).toEqual({ pong: true });
  });
});

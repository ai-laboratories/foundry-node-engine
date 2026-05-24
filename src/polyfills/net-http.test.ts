/**
 * Networking tests (P6) — http / https / net / ws + the stubs, plus an
 * engine integration (a program starts a server; we dispatch a request, the
 * onServerReady signal fires, and the process is kept alive).
 */
import { describe, it, expect, vi } from "vitest";
import { ServerRegistry } from "@/polyfills/net/server-registry";
import { createHttp } from "@/polyfills/http";
import { createHttps } from "@/polyfills/https";
import { createNet } from "@/polyfills/net";
import { createWs } from "@/polyfills/ws";
import { dns, dgram, tls, http2 } from "@/polyfills/net-stubs";
import { collectStream } from "@/helpers/web-stream";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";

const dec = new TextDecoder();
const empty = new Uint8Array();
// Drain a streaming VirtualResponse body into text (P14a: bodies are streams).
const bodyText = async (res: { body: ReadableStream<Uint8Array> }) => dec.decode(await collectStream(res.body));

describe("http", () => {
  it("server dispatch: handler writes a response", async () => {
    const http = createHttp(new ServerRegistry());
    const server = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("hello " + req.url);
    });
    server.listen(3000);
    const resp = await server.dispatch({ method: "GET", url: "/x", headers: {}, body: empty });
    expect(resp.statusCode).toBe(200);
    expect(resp.headers["content-type"]).toBe("text/plain");
    expect(await bodyText(resp)).toBe("hello /x");
  });

  it("http.request to localhost round-trips through the registry", async () => {
    const reg = new ServerRegistry();
    const http = createHttp(reg);
    http
      .createServer((req, res) => {
        res.end("pong:" + req.method);
      })
      .listen(3001);
    const body = await new Promise<string>((resolve) => {
      const req = http.request({ hostname: "localhost", port: 3001, path: "/", method: "GET" }, (res) => {
        res.setEncoding("utf8");
        let acc = "";
        res.on("data", (c) => (acc += c));
        res.on("end", () => resolve(acc));
      });
      req.end();
    });
    expect(body).toBe("pong:GET");
  });

  it("server reads a POST body", async () => {
    const http = createHttp(new ServerRegistry());
    const server = http.createServer((req, res) => {
      let acc = "";
      req.setEncoding("utf8");
      req.on("data", (c) => (acc += c));
      req.on("end", () => res.end("got:" + acc));
    });
    server.listen(3002);
    const resp = await server.dispatch({ method: "POST", url: "/", headers: {}, body: new TextEncoder().encode("payload") });
    expect(await bodyText(resp)).toBe("got:payload");
  });

  it("EADDRINUSE on a taken port; ECONNREFUSED with no server", async () => {
    const reg = new ServerRegistry();
    const http = createHttp(reg);
    http.createServer(() => {}).listen(3003);
    expect(() => http.createServer(() => {}).listen(3003)).toThrow(/EADDRINUSE/);
    await expect(reg.dispatch(9999, { method: "GET", url: "/", headers: {}, body: empty })).rejects.toThrow(/ECONNREFUSED/);
  });

  it("exposes STATUS_CODES + METHODS", () => {
    const http = createHttp(new ServerRegistry());
    expect(http.STATUS_CODES[404]).toBe("Not Found");
    expect(http.METHODS).toContain("POST");
  });
});

describe("https", () => {
  it("createServer((req,res)) ignores TLS options and uses the registry", async () => {
    const reg = new ServerRegistry();
    const https = createHttps(createHttp(reg));
    https.createServer({ cert: "ignored" }, (_req: unknown, res: unknown) => (res as { end(s: string): void }).end("secure")).listen(443);
    const resp = await reg.dispatch(443, { method: "GET", url: "/", headers: {}, body: empty });
    expect(await bodyText(resp)).toBe("secure");
  });
});

describe("net loopback", () => {
  it("client/server echo over a paired socket", async () => {
    const net = createNet(new ServerRegistry());
    const server = net.createServer((sock) => {
      sock.on("data", (d) => sock.write("echo:" + (d as Uint8Array).toString()));
    });
    server.listen(4000);
    const got = await new Promise<string>((resolve) => {
      const client = net.connect(4000);
      client.on("connect", () => client.write("ping"));
      client.on("data", (d) => resolve((d as Uint8Array).toString()));
    });
    expect(got).toBe("echo:ping");
  });

  it("connect to a dead port emits ECONNREFUSED", async () => {
    const net = createNet(new ServerRegistry());
    const err = await new Promise<Error>((resolve) => net.connect(4999).on("error", (e) => resolve(e as Error)));
    expect((err as unknown as { code: string }).code).toBe("ECONNREFUSED");
  });

  it("isIP helpers", () => {
    const net = createNet(new ServerRegistry());
    expect(net.isIP("127.0.0.1")).toBe(4);
    expect(net.isIP("not-ip")).toBe(0);
  });
});

describe("ws loopback", () => {
  it("client ↔ server message exchange", async () => {
    const ws = createWs(new ServerRegistry());
    const serverGot: unknown[] = [];
    const wss = new ws.WebSocketServer({ port: 5000 });
    wss.on("connection", (...a: unknown[]) => {
      const sock = a[0] as { on(e: string, cb: (m: unknown) => void): void; send(d: string): void };
      sock.on("message", (m) => {
        serverGot.push(m);
        sock.send("reply");
      });
    });
    const reply = await new Promise<unknown>((resolve) => {
      const client = new ws.WebSocket("ws://localhost:5000");
      client.on("open", () => client.send("hi"));
      client.on("message", (m) => resolve(m));
    });
    expect(reply).toBe("reply");
    expect(serverGot).toEqual(["hi"]);
  });
});

describe("stubs", () => {
  it("dns resolves everything to loopback", async () => {
    const addr = await new Promise<string>((resolve) => dns.lookup("example.com", (_e: Error | null, a?: string) => resolve(a as string)));
    expect(addr).toBe("127.0.0.1");
    expect(await dns.promises.resolve4()).toEqual(["127.0.0.1"]);
  });
  it("dgram/tls/http2 throw a clear unavailable error (no silent no-op)", () => {
    expect(() => dgram.createSocket()).toThrow(/not available/);
    expect(() => tls.connect()).toThrow(/not available/);
    expect(() => http2.connect()).toThrow(/not available/);
  });
});

describe("integration: a server through the engine", () => {
  it("listen fires onServerReady + keeps the process alive; dispatch reaches the handler", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync(
      "/app/server.js",
      `const http = require('http');
       const server = http.createServer((req, res) => { res.setHeader('x-served-by','foundry-node-engine'); res.end('ok ' + req.url); });
       server.listen(8080);`,
    );
    const ready: number[] = [];
    const engine = new ScriptEngine(vol, { cwd: "/app", onServerReady: (p) => ready.push(p) });
    engine.runFile("/app/server.js");
    expect(ready).toEqual([8080]); // preview signal fired
    expect(engine.getProcess()._activeHandles()).toBe(1); // keep-alive ref held

    const resp = await engine.getServerRegistry().dispatch(8080, { method: "GET", url: "/page", headers: {}, body: empty });
    expect(resp.statusCode).toBe(200);
    expect(resp.headers["x-served-by"]).toBe("foundry-node-engine");
    expect(await bodyText(resp)).toBe("ok /page");
  });

  it("ws upgrades over an http server's `upgrade` event with subprotocol (Vite HMR pattern)", async () => {
    const registry = new ServerRegistry();
    const http = createHttp(registry);
    const ws = createWs(registry);
    // Vite-shaped: an http server + a noServer ws server wired to `upgrade`, which
    // only accepts the 'vite-hmr' subprotocol.
    const server = http.createServer((_q: unknown, r: { end(s: string): void }) => r.end("ok")) as unknown as { listen(p: number): void; on(e: string, cb: (...a: unknown[]) => void): void };
    server.listen(5173);
    const wss = new ws.WebSocketServer({ noServer: true }) as unknown as {
      on(e: string, cb: (...a: unknown[]) => void): void;
      emit(e: string, ...a: unknown[]): void;
      handleUpgrade(req: unknown, sock: unknown, head: unknown, cb: (s: unknown, rq: unknown) => void): void;
    };
    let serverProtocol = "";
    wss.on("connection", (...a: unknown[]) => {
      const sock = a[0] as { protocol: string; on(e: string, cb: (d: unknown) => void): void; send(d: string): void };
      serverProtocol = sock.protocol;
      sock.on("message", (d) => sock.send("echo:" + d));
    });
    server.on("upgrade", (...a: unknown[]) => {
      const [req, socket, head] = a as [{ headers: Record<string, string> }, unknown, unknown];
      if (req.headers["sec-websocket-protocol"] === "vite-hmr") wss.handleUpgrade(req, socket, head, (s, rq) => wss.emit("connection", s, rq));
    });

    const client = new ws.WebSocket("ws://localhost:5173/", "vite-hmr") as unknown as { on(e: string, cb: (d: unknown) => void): void; send(d: string): void };
    const echoed = await new Promise<string>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("no echo")), 2000);
      client.on("open", () => client.send("hi"));
      client.on("message", (d) => (clearTimeout(t), resolve(String(d))));
      client.on("error", (e) => reject(e as Error));
    });
    expect(echoed).toBe("echo:hi");
    expect(serverProtocol).toBe("vite-hmr"); // subprotocol carried through the upgrade
  });

  it("ws upgrade is refused when no `upgrade` handler accepts (wrong/absent subprotocol)", async () => {
    const registry = new ServerRegistry();
    const http = createHttp(registry);
    const ws = createWs(registry);
    const server = http.createServer((_q: unknown, r: { end(s: string): void }) => r.end("ok")) as unknown as { listen(p: number): void; on(e: string, cb: (...a: unknown[]) => void): void };
    server.listen(5173);
    const wss = new ws.WebSocketServer({ noServer: true }) as unknown as { handleUpgrade(req: unknown, s: unknown, h: unknown, cb: (s: unknown, r: unknown) => void): void };
    server.on("upgrade", (...a: unknown[]) => {
      const [req, socket, head] = a as [{ headers: Record<string, string> }, unknown, unknown];
      if (req.headers["sec-websocket-protocol"] === "vite-hmr") wss.handleUpgrade(req, socket, head, () => {});
    });
    const client = new ws.WebSocket("ws://localhost:5173/") as unknown as { on(e: string, cb: (d: unknown) => void): void }; // no subprotocol
    const err = await new Promise<Error>((resolve) => client.on("error", (e) => resolve(e as Error)));
    expect((err as { code?: string }).code).toBe("ECONNREFUSED");
  });

  it("onServerReady fires for HTTP servers only, NOT ws servers (a ws port isn't a previewable page)", async () => {
    const vol = new MemoryVolume();
    vol.writeFileSync(
      "/app/both.js",
      `const http = require('http'); const { WebSocketServer } = require('ws');
       new WebSocketServer({ port: 24678 });            // HMR-style ws — must NOT be previewed
       http.createServer((_q, r) => r.end('ok')).listen(5173); // the app — previewable`,
    );
    const ready: number[] = [];
    const engine = new ScriptEngine(vol, { cwd: "/app", onServerReady: (p) => ready.push(p) });
    engine.runFile("/app/both.js");
    await new Promise((r) => setTimeout(r, 10)); // ws server registers on a microtask
    expect(ready).toEqual([5173]); // only the HTTP port — the ws port (24678) is excluded
  });
});

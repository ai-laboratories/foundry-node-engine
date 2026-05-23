/**
 * P14a — streaming HTTP/SSE + streaming process I/O.
 * ==================================================
 *
 * Stage 3.5's first phase: the in-runtime HTTP response body became a
 * `ReadableStream` and dispatch resolves on headers-flush (not `end()`), so SSE
 * / `Transfer-Encoding: chunked` responses stream chunk-by-chunk instead of
 * hanging until the handler finishes. The same change exposes a streaming
 * `proc.output` (`ReadableStream`) + a writable `proc.input` (WebContainer
 * `WebContainerProcess.output`/`input` parity).
 *
 * Everything here is HEADLESS-verifiable (no service worker / real browser):
 *   - the `http` server layer (`server.dispatch` → streaming body),
 *   - the `RequestProxy` passthrough,
 *   - `FoundryNodeEngine.request()` end-to-end,
 *   - the `ProcessHandle` streaming surface.
 * The WebSocket/HMR phases (P14b/P14c) need a real browser (CRR6); this one
 * lands first precisely because `fp.request()` proves it without one.
 */
import { describe, it, expect } from "vitest";
import { ServerRegistry } from "@/polyfills/net/server-registry";
import { createHttp } from "@/polyfills/http";
import { proxyForRegistry, previewUrl, type ProxyRequest } from "@/request-proxy";
import { ProcessHandle } from "@/threading/process-handle";
import type { InlineWorkerHandle } from "@/threading/inline-worker";
import { FoundryNodeEngine } from "@/sdk/foundry-node-engine";

const dec = (b?: Uint8Array) => new TextDecoder().decode(b);
const reqFor = (url: string): ProxyRequest => ({ method: "GET", url, headers: {}, body: new Uint8Array(0) });

describe("P14a — streaming HTTP / SSE at the http layer", () => {
  it("dispatch resolves on headers-flush (writeHead), BEFORE the handler calls end()", async () => {
    const http = createHttp(new ServerRegistry());
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: first\n\n");
      // end() is intentionally NEVER called — an SSE handler stays open forever.
      // Pre-P14a the dispatch promise resolved only on end(), so this would hang.
    });
    server.listen(3000);
    const resp = await server.dispatch({ method: "GET", url: "/sse", headers: {}, body: new Uint8Array(0) });
    // We have the full response (status + headers + a live body) even though the
    // handler never finished — proof that resolve fires at headers-flush.
    expect(resp.statusCode).toBe(200);
    expect(resp.headers["content-type"]).toBe("text/event-stream");
    // The already-written first event is readable immediately.
    const reader = resp.body.getReader();
    expect(dec((await reader.read()).value)).toBe("data: first\n\n");
  });

  it("SSE body streams events incrementally — a later write() arrives at the reader before end()", async () => {
    const http = createHttp(new ServerRegistry());
    let emitSecond!: () => void;
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: 1\n\n");
      // The second event + close happen only when the test triggers them, proving
      // the first event reached the reader while the stream was still open.
      emitSecond = () => {
        res.write("data: 2\n\n");
        res.end();
      };
    });
    server.listen(3001);
    const resp = await server.dispatch({ method: "GET", url: "/sse", headers: {}, body: new Uint8Array(0) });
    const reader = resp.body.getReader();
    expect(dec((await reader.read()).value)).toBe("data: 1\n\n");
    emitSecond();
    expect(dec((await reader.read()).value)).toBe("data: 2\n\n");
    expect((await reader.read()).done).toBe(true);
  });

  it("a body-less end() still flushes headers and closes the stream (e.g. 204)", async () => {
    const http = createHttp(new ServerRegistry());
    const server = http.createServer((_req, res) => {
      res.writeHead(204);
      res.end();
    });
    server.listen(3002);
    const resp = await server.dispatch({ method: "GET", url: "/", headers: {}, body: new Uint8Array(0) });
    expect(resp.statusCode).toBe(204);
    const reader = resp.body.getReader();
    expect((await reader.read()).done).toBe(true);
  });
});

describe("P14a — RequestProxy streams non-HTML through (no buffering)", () => {
  it("Transfer-Encoding: chunked passes through and streams chunk-by-chunk, header preserved", async () => {
    const reg = new ServerRegistry();
    const http = createHttp(reg);
    let emitSecond!: () => void;
    http
      .createServer((_req, res) => {
        res.writeHead(200, { "content-type": "text/plain", "transfer-encoding": "chunked" });
        res.write("chunk-1;");
        emitSecond = () => {
          res.write("chunk-2;");
          res.end();
        };
      })
      .listen(3100);

    const res = await proxyForRegistry(reg).handle(reqFor(previewUrl(3100, "/")));
    expect(res.statusCode).toBe(200);
    expect(res.headers["transfer-encoding"]).toBe("chunked"); // passed through untouched
    const reader = res.body.getReader();
    expect(dec((await reader.read()).value)).toBe("chunk-1;"); // first chunk before the second exists
    emitSecond();
    expect(dec((await reader.read()).value)).toBe("chunk-2;");
    expect((await reader.read()).done).toBe(true);
  });
});

describe("P14a — fp.request() streams an SSE body end-to-end (headless)", () => {
  it("returns a streaming body whose chunks arrive as separate events", async () => {
    const fp = await FoundryNodeEngine.boot({
      files: {
        "/app/sse.js": `const http = require('http');
          http.createServer((req, res) => {
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.write('data: alpha\\n\\n');
            res.write('data: beta\\n\\n');
            res.end();
          }).listen(7000);`,
      },
    });
    fp.run("/app/sse.js");
    const res = await fp.request(7000, { path: "/events" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/event-stream");
    const reader = res.body.getReader();
    expect(dec((await reader.read()).value)).toBe("data: alpha\n\n");
    expect(dec((await reader.read()).value)).toBe("data: beta\n\n");
    expect((await reader.read()).done).toBe(true);
  });
});

describe("P14a — ProcessHandle streaming I/O (WebContainer parity)", () => {
  it("proc.output streams stdout+stderr chunks incrementally, BEFORE exit, then closes on exit", async () => {
    const handle = new ProcessHandle(1234);
    // stderr is delivered on the 'error' event (the events layer throws on an
    // unhandled one, exactly as child_process binds it) — attach a no-op sink.
    handle.on("error", () => {});
    const reader = handle.output.getReader();
    // Chunks pushed while the process is still running are readable immediately.
    handle.handleMessage({ type: "stdout", data: "line-1\n" });
    expect((await reader.read()).value).toBe("line-1\n");
    handle.handleMessage({ type: "stderr", data: "warn-1\n" }); // stderr merges into output
    expect((await reader.read()).value).toBe("warn-1\n");
    expect(handle.state).not.toBe("exited"); // proven to stream before exit
    // Exit closes the merged output stream.
    handle.handleMessage({ type: "exit", code: 0 });
    expect((await reader.read()).done).toBe(true);
    expect(await handle.completion).toBe(0);
  });

  it("proc.input is a WritableStream whose writes feed the worker's stdin", async () => {
    const handle = new ProcessHandle(1235);
    const posted: unknown[] = [];
    const fakeWorker: InlineWorkerHandle = {
      postMessage: (m) => posted.push(m),
      onMessage: () => {},
      onError: () => {},
      onExit: () => {},
      terminate: async () => {},
    };
    handle.attach(fakeWorker, () => {});
    const writer = handle.input.getWriter();
    await writer.write("echo hi\n");
    expect(posted).toContainEqual({ type: "stdin", data: "echo hi\n" });
  });
});

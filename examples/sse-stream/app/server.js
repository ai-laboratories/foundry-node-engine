// SSE server — a NORMAL source file that streams Server-Sent Events FOREVER.
// =========================================================================
// This is the P14a proof. The `/events` handler sets `text/event-stream`,
// flushes headers, then writes one event per second and NEVER calls res.end().
//
//   - Before P14a the runtime buffered the body and resolved the response only
//     on res.end() — so an SSE handler (which never ends) hung forever and the
//     iframe showed nothing.
//   - With P14a, dispatch resolves on headers-flush and every res.write()
//     streams straight through the request-proxy + service worker, so the
//     iframe's EventSource receives each event live, one per second.
const http = require("http");
const fs = require("fs");

const SHELL =
  '<!doctype html><meta charset="utf-8">' +
  '<body style="font-family:ui-monospace,monospace;background:#0a0d14;color:#a8e6a3;padding:22px;line-height:1.6">' +
  '<h2 style="color:#fff;font-size:15px">Live Server-Sent Events</h2>' +
  '<p style="color:#7a90b0;font-size:13px">Each row below is one <code>res.write()</code> from a Node SSE server running in the parent tab — streamed here through the service worker as it happens (no buffering, no reload).</p>' +
  '<div id="log"></div>' +
  '<script src="/client.js"></script>';

http
  .createServer((req, res) => {
    if (req.url === "/client.js") {
      res.writeHead(200, { "content-type": "text/javascript" });
      return res.end(fs.readFileSync("/app/client.js"));
    }
    if (req.url.startsWith("/events")) {
      // Flush headers immediately (P14a: resolves the response now, not on end).
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      let n = 0;
      const tick = () => {
        n += 1;
        // One SSE event. The blank line terminates the event per the spec.
        res.write("data: " + JSON.stringify({ n: n, at: new Date().toISOString() }) + "\n\n");
      };
      tick(); // first event right away
      setInterval(tick, 1000); // …then one per second, forever (no res.end())
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(SHELL);
  })
  .listen(3000);

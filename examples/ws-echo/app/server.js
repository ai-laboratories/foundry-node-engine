// WebSocket echo server — a NORMAL Node source file running in the browser tab.
// =============================================================================
// This is the P14b proof. It runs TWO in-engine servers:
//   - an HTTP server on :3000 serving the preview document + client.js;
//   - a `ws` WebSocketServer on :3001 that echoes every frame back, prefixed.
//
// The previewed iframe's `new WebSocket('ws://localhost:3001')` is intercepted
// by the injected WEBSOCKET_SHIM (P14b), tunnelled through the service worker to
// the page-side WS bridge, and connected to THIS server — all with no real
// socket anywhere. Before P14b the iframe had no way to reach an in-engine ws
// server (a service worker can't intercept a WebSocket handshake).
const http = require("http");
const fs = require("fs");
const { WebSocketServer } = require("ws");

// The previewed page: shows a live log of frames echoed back over the bridge.
const SHELL =
  '<!doctype html><meta charset="utf-8">' +
  '<body style="font-family:ui-monospace,monospace;background:#0a0d14;color:#a8e6a3;padding:22px;line-height:1.6">' +
  '<h2 style="color:#fff;font-size:15px">Live WebSocket echo</h2>' +
  '<p style="color:#7a90b0;font-size:13px">Each row is a frame this iframe sent over <code>new WebSocket(...)</code> and got echoed back by an in-engine <code>ws</code> server — tunnelled through the service worker (P14b).</p>' +
  '<div id="log"></div>' +
  '<script src="/client.js"></script>';

http
  .createServer((req, res) => {
    if (req.url === "/client.js") {
      res.writeHead(200, { "content-type": "text/javascript" });
      return res.end(fs.readFileSync("/app/client.js"));
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(SHELL);
  })
  .listen(3000);

// The echo server: prefix each text frame, count the connections.
let n = 0;
const wss = new WebSocketServer({ port: 3001 });
wss.on("connection", (socket) => {
  n += 1;
  const id = n;
  socket.send("welcome (connection #" + id + ")");
  socket.on("message", (data) => {
    socket.send("echo[" + id + "]: " + data);
  });
});

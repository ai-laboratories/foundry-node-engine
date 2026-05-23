// A plain Node HTTP server — a NORMAL source file. It serves an HTML shell, a
// small client script (/client.js), and a JSON state endpoint (/api/state).
// The client polls and updates only the numbers, so the page stays live with
// NO full-page reload (no flicker).
const http = require("http");
const fs = require("fs");

const started = Date.now();
let hits = 0;

const SHELL =
  '<!doctype html><meta charset="utf-8">' +
  '<body style="font-family:system-ui;padding:28px;line-height:1.7;background:#0b1020;color:#dfe">' +
  "<h2>Served from inside your browser 🎉</h2>" +
  "<p>Request path: <b>/</b></p>" +
  '<p>Server time: <b id="time">…</b></p>' +
  '<p>Uptime: <b id="uptime">…</b> &middot; requests served: <b id="hits">…</b></p>' +
  '<p style="color:#7a90b0">This page is produced by a Node HTTP server running in the parent tab, routed here by the service worker. It live-updates via fetch (no reload).</p>' +
  '<script src="/client.js"></script>';

http
  .createServer((req, res) => {
    hits++;
    if (req.url === "/client.js") {
      res.writeHead(200, { "content-type": "text/javascript" });
      return res.end(fs.readFileSync("/app/client.js"));
    }
    if (req.url === "/api/state") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(
        JSON.stringify({ now: new Date().toISOString(), uptime: ((Date.now() - started) / 1000).toFixed(1), hits }),
      );
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(SHELL);
  })
  .listen(3000);

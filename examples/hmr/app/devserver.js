// A minimal HMR dev server — a NORMAL Node source file running in the tab.
// =========================================================================
// This is the P14c headline: HMR = a dev server's hot-update messages over the
// P14b WebSocket bridge + the chokidar file-watch. It uses the engine's REAL
// modules (http + chokidar + ws), no framework needed, so the mechanism is
// visible end to end:
//
//   1. http on :5173 serves the page + the current module + an HMR client;
//   2. an HMR `ws` channel on :24678 (Vite uses a dedicated HMR port too);
//   3. chokidar watches /app/src; on a change it broadcasts an `update` over the
//      channel; the HMR client re-imports the changed module — no full reload.
//
// The host page (../index.html) edits /app/src/counter.js once a second through
// `fp.fs`; each edit fires the watcher → an update streams over the bridge →
// the iframe hot-swaps the module and the number updates in place.
const http = require("http");
const fs = require("fs");
const chokidar = require("chokidar");
const { WebSocketServer } = require("ws");

const PAGE =
  '<!doctype html><meta charset="utf-8">' +
  '<body style="font-family:ui-monospace,monospace;background:#0a0d14;color:#a8e6a3;padding:22px;line-height:1.6">' +
  '<h2 style="color:#fff;font-size:15px">Live HMR</h2>' +
  '<p style="color:#7a90b0;font-size:13px">The big number is rendered by <code>/src/counter.js</code>. The parent tab rewrites that file once a second; the dev server pushes a hot-update over the WebSocket bridge and the module is re-imported <b>without a full reload</b> (watch the page — it never flashes/reloads).</p>' +
  '<div id="out" style="font-size:42px;color:#7cf;margin:14px 0">…</div>' +
  '<div id="log" style="font-size:12px;color:#6a7"></div>' +
  // The HMR client: connect to the HMR channel, re-import the module on update.
  '<script type="module">' +
  'const log = (t) => { const d=document.createElement("div"); d.textContent=t; document.getElementById("log").appendChild(d); };' +
  'async function render(){ const m = await import("/src/counter.js?t=" + Date.now()); document.getElementById("out").textContent = m.value; }' +
  'const ws = new WebSocket("ws://localhost:24678");' +
  'ws.onopen = () => log("● HMR connected");' +
  'ws.onmessage = (e) => { const msg = JSON.parse(e.data); if (msg.type === "update") { log("⟳ hot-update " + msg.path); render(); } };' +
  'render();' +
  "</script>";

http
  .createServer((req, res) => {
    if (req.url.startsWith("/src/counter.js")) {
      res.writeHead(200, { "content-type": "text/javascript" });
      return res.end(fs.readFileSync("/app/src/counter.js"));
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(PAGE);
  })
  .listen(5173);

// The HMR ws channel.
const hmr = new WebSocketServer({ port: 24678 });
hmr.on("connection", (ws) => ws.send(JSON.stringify({ type: "connected" })));

// Watch the source dir; broadcast a hot-update on every change.
chokidar.watch("/app/src").on("change", (path) => {
  const msg = JSON.stringify({ type: "update", path: path, ts: Date.now() });
  for (const client of hmr.clients) client.send(msg);
});

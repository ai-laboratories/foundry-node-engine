// A minimal HMR dev server, a NORMAL Node source file running in the tab.
// =========================================================================
// This is the P14c headline: HMR = a dev server's hot-update messages over the
// P14b WebSocket bridge + the chokidar file-watch. It uses the engine's REAL
// modules (http + chokidar + ws), no framework needed, so the mechanism is
// visible end to end:
//
//   1. http on :5173 serves the page + the current module + an HMR client;
//   2. an HMR `ws` channel on :24678 (Vite uses a dedicated HMR port too);
//   3. chokidar watches /app/src; on a change it broadcasts an `update` over the
//      channel; the HMR client re-imports the changed module, no full reload.
//
// The host page (../index.html) edits /app/src/counter.js once a second through
// `fp.fs`; each edit fires the watcher → an update streams over the bridge →
// the iframe hot-swaps the module and the number updates in place.
const http = require("http");
const fs = require("fs");
const chokidar = require("chokidar");
const { WebSocketServer } = require("ws");

// Brand text constants for the served page (text-only wordmark).
const BRAND = { product: "FlowFoundry", systemAbbr: "DIAMS", company: "AI Laboratories" };

const PAGE =
  '<!doctype html>' +
  '<html lang="en"><head><meta charset="utf-8">' +
  '<title>FlowFoundry · Live HMR</title>' +
  '<style>' +
  ':root{--bg:#06070d;--bg1:#0a0c16;--ink:#e9eef7;--dim:#93a0b8;--faint:#5d6a83;--teal:#5eead4;--indigo:#818cf8;--violet:#c084fc;--good:#4ade80;--panel:rgba(255,255,255,.035);--stroke:rgba(255,255,255,.09);--accent:linear-gradient(115deg,var(--teal),var(--indigo) 55%,var(--violet));--mono:ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace;--sans:"Inter",system-ui,-apple-system,"Segoe UI",sans-serif;}' +
  '*{margin:0;padding:0;box-sizing:border-box;}' +
  'html{scroll-behavior:smooth;}' +
  'body{font-family:var(--sans);background:radial-gradient(900px 500px at 10% -5%,rgba(94,234,212,.1),transparent 60%),radial-gradient(800px 600px at 90% 5%,rgba(129,140,248,.13),transparent 58%),linear-gradient(180deg,var(--bg1),var(--bg));color:var(--ink);min-height:100vh;padding:0 0 48px;-webkit-font-smoothing:antialiased;}' +
  '.brand-bar{display:flex;align-items:center;gap:10px;padding:11px 22px;background:var(--panel);border-bottom:1px solid var(--stroke);backdrop-filter:blur(14px);}' +
  '.wordmark{font-weight:700;font-size:14px;background:var(--accent);-webkit-background-clip:text;background-clip:text;color:transparent;}' +
  '.diams{font-size:10px;font-weight:600;letter-spacing:.6px;padding:3px 9px;border-radius:999px;border:1px solid rgba(255,255,255,.16);background:linear-gradient(115deg,rgba(94,234,212,.18),rgba(192,132,252,.18));color:var(--ink);}' +
  '.spacer{flex:1;}' +
  '.meta{font-size:10.5px;color:var(--dim);}' +
  '.wrap{padding:32px 22px 0;max-width:640px;margin:0 auto;}' +
  '.eyebrow{font-size:10.5px;letter-spacing:1.5px;text-transform:uppercase;color:var(--dim);margin-bottom:12px;display:flex;align-items:center;gap:8px;}' +
  '.eyebrow-line{width:22px;height:1px;background:var(--accent);display:inline-block;}' +
  'h1{font-size:clamp(22px,4vw,32px);font-weight:800;line-height:1.06;letter-spacing:-.4px;margin-bottom:10px;background:linear-gradient(180deg,#fff,#b9c4dc);-webkit-background-clip:text;background-clip:text;color:transparent;}' +
  '.grad{background:var(--accent);-webkit-background-clip:text;background-clip:text;color:transparent;}' +
  'p.sub{font-size:13px;color:var(--dim);line-height:1.6;margin-bottom:28px;max-width:60ch;}' +
  'p.sub code{font-family:var(--mono);font-size:11.5px;color:var(--teal);background:rgba(94,234,212,.1);padding:1px 5px;border-radius:5px;}' +
  '.card{background:var(--panel);border:1px solid var(--stroke);border-radius:16px;box-shadow:0 24px 60px -28px rgba(0,0,0,.85);padding:28px 24px;margin-bottom:18px;text-align:center;}' +
  '.count{font-size:72px;font-weight:800;line-height:1;background:var(--accent);-webkit-background-clip:text;background-clip:text;color:transparent;transition:color .2s;}' +
  '.label{font-size:12px;color:var(--faint);margin-top:8px;}' +
  '.status-bar{display:inline-flex;align-items:center;gap:9px;padding:8px 15px;border-radius:999px;border:1px solid var(--stroke);background:var(--panel);font-size:12.5px;color:var(--ink);margin-bottom:18px;}' +
  '.dot{width:9px;height:9px;border-radius:50%;background:var(--good);animation:pulse 1.8s infinite;flex:none;}' +
  '@keyframes pulse{0%{box-shadow:0 0 0 0 rgba(74,222,128,.5)}70%{box-shadow:0 0 0 8px rgba(74,222,128,0)}100%{box-shadow:0 0 0 0 rgba(74,222,128,0)}}' +
  '.log-panel{background:var(--panel);border:1px solid var(--stroke);border-radius:12px;overflow:hidden;}' +
  '.log-head{display:flex;align-items:center;gap:8px;padding:9px 14px;border-bottom:1px solid var(--stroke);font-size:11px;letter-spacing:.5px;text-transform:uppercase;color:var(--dim);}' +
  '.log-body{font-family:var(--mono);font-size:11.5px;line-height:1.6;padding:10px 14px;color:var(--dim);max-height:160px;overflow-y:auto;}' +
  '.log-body div{color:var(--teal);}' +
  '</style>' +
  '</head><body>' +
  '<div class="brand-bar">' +
  '  <span class="wordmark">' + BRAND.product + '</span>' +
  '  <span class="diams">' + BRAND.systemAbbr + '</span>' +
  '  <span class="spacer"></span>' +
  '  <span class="meta">by ' + BRAND.company + '</span>' +
  '</div>' +
  '<div class="wrap">' +
  '  <div class="eyebrow"><span class="eyebrow-line"></span>FoundryNodeEngine · HMR demo</div>' +
  '  <h1>Hot Module <span class="grad">Replacement</span></h1>' +
  '  <p class="sub">The number below is rendered by <code>/src/counter.js</code>. ' +
  '  The parent tab rewrites that file once a second; the dev server pushes a hot-update ' +
  '  over the WebSocket bridge and the module is re-imported <b>without a full reload</b>.</p>' +
  '  <div class="card">' +
  '    <div class="count" id="out">…</div>' +
  '    <div class="label">counter value · updates every ~1 second via HMR</div>' +
  '  </div>' +
  '  <div class="status-bar"><span class="dot"></span><span id="status-txt">connecting…</span></div>' +
  '  <div class="log-panel">' +
  '    <div class="log-head"><span>HMR event log</span></div>' +
  '    <div class="log-body" id="log"></div>' +
  '  </div>' +
  '</div>' +
  // The HMR client: connect to the HMR channel, re-import the module on update.
  '<script type="module">' +
  'const logEl = document.getElementById("log");' +
  'const statusEl = document.getElementById("status-txt");' +
  'const log = (t) => { const d=document.createElement("div"); d.textContent=t; logEl.appendChild(d); logEl.scrollTop=logEl.scrollHeight; };' +
  'async function render(){ const m = await import("/src/counter.js?t=" + Date.now()); document.getElementById("out").textContent = m.value; }' +
  'const ws = new WebSocket("ws://localhost:24678");' +
  'ws.onopen = () => { statusEl.textContent = "HMR connected · watching /src/counter.js"; log("● HMR WebSocket connected"); };' +
  'ws.onmessage = (e) => { const msg = JSON.parse(e.data); if (msg.type === "update") { log("⟳ hot-update " + msg.path + " @ " + new Date().toLocaleTimeString()); render(); } };' +
  'ws.onerror = () => { statusEl.textContent = "WS error"; };' +
  'ws.onclose = () => { statusEl.textContent = "WS disconnected"; };' +
  'render();' +
  '<\/script>' +
  '</body></html>';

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

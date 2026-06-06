// A plain Node HTTP server, a NORMAL source file. Serves an on-brand HTML
// shell, the client polling script (/client.js), and a JSON state endpoint
// (/api/state). The client patches only the dynamic numbers each tick so the
// page stays perfectly smooth with no reload or flicker.
const http = require("http");
const fs = require("fs");

const started = Date.now();
let hits = 0;

// Inline the shell as a template string, this is a .js file (never parsed as
// HTML by the loader), so template literals and backticks are safe to use here.
const SHELL = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>HTTP Preview · FlowFoundry</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap');
  *{margin:0;padding:0;box-sizing:border-box;}
  :root{
    --bg0:#06070d;--bg1:#0a0c16;
    --panel:rgba(255,255,255,0.035);--panel2:rgba(255,255,255,0.055);
    --stroke:rgba(255,255,255,0.09);--stroke2:rgba(255,255,255,0.16);
    --ink:#e9eef7;--dim:#93a0b8;--faint:#5d6a83;
    --teal:#5eead4;--indigo:#818cf8;--violet:#c084fc;
    --good:#4ade80;--warn:#fbbf24;--bad:#fb7185;
    --mono:ui-monospace,"SF Mono","Fira Code",monospace;
    --sans:"Inter",system-ui,sans-serif;
    --r:14px;--r-sm:9px;
  }
  html{height:100%;}
  body{
    font-family:var(--sans);color:var(--ink);
    background:
      radial-gradient(900px 600px at 10% -10%,rgba(94,234,212,0.13),transparent 60%),
      radial-gradient(800px 600px at 90% 5%,rgba(129,140,248,0.14),transparent 58%),
      linear-gradient(180deg,var(--bg1),var(--bg0));
    background-attachment:fixed;min-height:100%;
    -webkit-font-smoothing:antialiased;
    display:flex;flex-direction:column;align-items:center;
    padding:28px 20px 48px;gap:20px;
  }
  /* brand bar */
  .brand{
    display:flex;align-items:center;gap:10px;
    padding:9px 16px;border:1px solid var(--stroke);
    background:var(--panel);backdrop-filter:blur(12px);
    border-radius:999px;font-size:12px;
    width:min(640px,100%);
  }
  .brand-name{
    font-weight:700;font-size:13px;letter-spacing:0.2px;
    background:linear-gradient(115deg,var(--teal),var(--indigo) 55%,var(--violet));
    -webkit-background-clip:text;background-clip:text;color:transparent;
  }
  .brand-sep{color:var(--faint);}
  .pill{
    font-size:10px;font-weight:600;letter-spacing:0.5px;
    padding:3px 9px;border-radius:999px;
    border:1px solid var(--stroke2);
    background:linear-gradient(115deg,rgba(94,234,212,0.15),rgba(192,132,252,0.15));
    color:var(--ink);white-space:nowrap;
  }
  .brand-by{margin-left:auto;color:var(--faint);font-size:10.5px;}
  /* hero */
  .hero{text-align:center;max-width:560px;}
  .hero h1{
    font-size:clamp(22px,4vw,34px);font-weight:800;line-height:1.1;
    letter-spacing:-0.5px;
    background:linear-gradient(180deg,#fff,#b9c4dc);
    -webkit-background-clip:text;background-clip:text;color:transparent;
  }
  .hero h1 span{
    background:linear-gradient(115deg,var(--teal),var(--indigo) 55%,var(--violet));
    -webkit-background-clip:text;background-clip:text;color:transparent;
  }
  .hero p{margin-top:10px;font-size:13.5px;color:var(--dim);line-height:1.6;}
  /* stats grid */
  .stats{
    display:grid;grid-template-columns:repeat(3,1fr);gap:12px;
    width:min(640px,100%);
  }
  .stat{
    background:var(--panel);border:1px solid var(--stroke);
    border-radius:var(--r);padding:16px 18px;
    display:flex;flex-direction:column;gap:4px;
    position:relative;overflow:hidden;
  }
  .stat::before{
    content:"";position:absolute;top:0;left:0;right:0;height:2px;
    background:linear-gradient(90deg,var(--teal),var(--indigo),var(--violet));
    opacity:0.7;
  }
  .stat-label{font-size:10.5px;text-transform:uppercase;letter-spacing:1.2px;color:var(--faint);}
  .stat-value{font-size:22px;font-weight:700;color:var(--ink);font-variant-numeric:tabular-nums;letter-spacing:-0.5px;}
  .stat-unit{font-size:11px;color:var(--dim);}
  /* live dot */
  .live-row{display:flex;align-items:center;gap:8px;width:min(640px,100%);}
  .dot{width:8px;height:8px;border-radius:50%;background:var(--good);flex:none;animation:pulse 2s infinite;}
  @keyframes pulse{0%{box-shadow:0 0 0 0 rgba(74,222,128,0.5);}70%{box-shadow:0 0 0 8px rgba(74,222,128,0);}100%{box-shadow:0 0 0 0 rgba(74,222,128,0);}}
  .live-text{font-size:12px;color:var(--dim);}
  .live-time{font-family:var(--mono);font-size:11.5px;color:var(--teal);margin-left:auto;}
  /* routes card */
  .card{
    background:var(--panel);border:1px solid var(--stroke);
    border-radius:var(--r);padding:0;overflow:hidden;
    width:min(640px,100%);
  }
  .card-head{
    padding:10px 16px;border-bottom:1px solid var(--stroke);
    font-size:10.5px;text-transform:uppercase;letter-spacing:1px;color:var(--faint);
    display:flex;align-items:center;gap:8px;
  }
  .card-head::before{content:"";width:6px;height:6px;border-radius:50%;background:linear-gradient(135deg,var(--teal),var(--indigo));flex:none;}
  .route-list{list-style:none;padding:10px 0;}
  .route-list li{
    display:flex;align-items:center;gap:12px;
    padding:9px 16px;font-size:12.5px;
    border-bottom:1px solid var(--stroke);
    transition:background 0.1s;cursor:default;
  }
  .route-list li:last-child{border-bottom:none;}
  .route-list li:hover{background:var(--panel2);}
  .method{
    font-family:var(--mono);font-size:10.5px;font-weight:700;
    padding:2px 7px;border-radius:5px;background:rgba(94,234,212,0.12);
    color:var(--teal);border:1px solid rgba(94,234,212,0.25);flex:none;
  }
  .path{font-family:var(--mono);color:var(--ink);flex:1;}
  .desc{color:var(--dim);font-size:11.5px;}
  a.try{
    font-family:var(--mono);font-size:10.5px;color:var(--indigo);
    text-decoration:none;border-bottom:1px dotted rgba(129,140,248,0.4);
    transition:color 0.1s;
  }
  a.try:hover{color:var(--violet);}
  /* footer */
  footer{font-size:11px;color:var(--faint);text-align:center;}
</style>
</head>
<body>
  <div class="brand">
    <span class="brand-name">FlowFoundry</span>
    <span class="brand-sep">·</span>
    <span class="pill">DIAMS</span>
    <span class="brand-by">by AI Laboratories</span>
  </div>

  <div class="hero">
    <h1>Served from inside <span>your browser</span></h1>
    <p>This page is produced by a Node <code style="font-family:var(--mono);color:var(--teal)">http</code> server running entirely in the parent tab, routed here by the service worker. Stats update live via fetch polling, no backend, no reload.</p>
  </div>

  <div class="stats">
    <div class="stat">
      <span class="stat-label">Requests served</span>
      <span class="stat-value" id="hits">…</span>
      <span class="stat-unit">total hits</span>
    </div>
    <div class="stat">
      <span class="stat-label">Server uptime</span>
      <span class="stat-value" id="uptime">…</span>
      <span class="stat-unit">seconds</span>
    </div>
    <div class="stat">
      <span class="stat-label">Tick rate</span>
      <span class="stat-value" id="tick">1</span>
      <span class="stat-unit">per second</span>
    </div>
  </div>

  <div class="live-row">
    <span class="dot"></span>
    <span class="live-text">live · polling <code style="font-family:var(--mono);color:var(--teal)">/api/state</code> every second</span>
    <span class="live-time" id="time">…</span>
  </div>

  <div class="card">
    <div class="card-head">Available endpoints</div>
    <ul class="route-list">
      <li>
        <span class="method">GET</span>
        <span class="path">/</span>
        <span class="desc">This page</span>
      </li>
      <li>
        <span class="method">GET</span>
        <span class="path">/api/state</span>
        <span class="desc">Live JSON: uptime, hits, timestamp</span>
        <a class="try" href="/api/state" target="_blank">try ↗</a>
      </li>
      <li>
        <span class="method">GET</span>
        <span class="path">/client.js</span>
        <span class="desc">Polling script served from the VFS</span>
      </li>
    </ul>
  </div>

  <footer>FoundryNodeEngine · FlowFoundry · AI Laboratories</footer>

  <script src="/client.js"></script>
</body>
</html>`;

http
  .createServer((req, res) => {
    hits++;
    if (req.url === "/client.js") {
      res.writeHead(200, { "content-type": "text/javascript" });
      return res.end(fs.readFileSync("/app/client.js"));
    }
    if (req.url === "/api/state") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      return res.end(
        JSON.stringify({ now: new Date().toISOString(), uptime: ((Date.now() - started) / 1000).toFixed(1), hits }),
      );
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(SHELL);
  })
  .listen(3000);

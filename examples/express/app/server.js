// A real Express app, a normal source file. Installed from npm into the
// in-browser FS, then run by the runtime; the service worker routes the iframe's
// requests here. (Template literals are fine, this is a real .js file, never
// parsed as HTML by the loader, so there's nothing to escape.)
const express = require("express");

const app = express();
const started = Date.now();
let totalRequests = 0;

app.use((_req, _res, next) => { totalRequests++; next(); });

// Serve the branded home page
app.get("/", (req, res) => {
  const uptime = ((Date.now() - started) / 1000).toFixed(1);
  res.type("html").send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Express · FlowFoundry</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap');
  @import url('https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500&display=swap');
  *{margin:0;padding:0;box-sizing:border-box;}
  :root{
    --bg0:#06070d;--bg1:#0a0c16;
    --panel:rgba(255,255,255,0.035);--panel2:rgba(255,255,255,0.055);
    --stroke:rgba(255,255,255,0.09);--stroke2:rgba(255,255,255,0.16);
    --ink:#e9eef7;--dim:#93a0b8;--faint:#5d6a83;
    --teal:#5eead4;--indigo:#818cf8;--violet:#c084fc;
    --good:#4ade80;--warn:#fbbf24;--bad:#fb7185;
    --mono:"JetBrains Mono",ui-monospace,"SF Mono",monospace;
    --sans:"Inter",system-ui,sans-serif;--r:14px;
  }
  html,body{height:100%;}
  body{
    font-family:var(--sans);color:var(--ink);
    background:
      radial-gradient(800px 600px at 8% -8%,rgba(94,234,212,0.11),transparent 60%),
      radial-gradient(700px 500px at 92% 8%,rgba(129,140,248,0.13),transparent 58%),
      radial-gradient(600px 600px at 70% 110%,rgba(192,132,252,0.10),transparent 60%),
      linear-gradient(180deg,var(--bg1),var(--bg0));
    background-attachment:fixed;
    display:flex;flex-direction:column;align-items:center;
    padding:28px 20px 44px;gap:20px;
    -webkit-font-smoothing:antialiased;
  }
  .brand{
    display:flex;align-items:center;gap:10px;
    padding:8px 16px;border:1px solid var(--stroke);
    background:var(--panel);backdrop-filter:blur(12px);
    border-radius:999px;font-size:12px;width:min(680px,100%);
  }
  .brand-name{
    font-weight:700;font-size:13px;
    background:linear-gradient(115deg,var(--teal),var(--indigo) 55%,var(--violet));
    -webkit-background-clip:text;background-clip:text;color:transparent;
  }
  .pill{
    font-size:9.5px;font-weight:600;letter-spacing:0.5px;
    padding:2px 8px;border-radius:999px;
    border:1px solid var(--stroke2);
    background:linear-gradient(115deg,rgba(94,234,212,0.12),rgba(192,132,252,0.12));
    color:var(--ink);
  }
  .brand-by{margin-left:auto;color:var(--faint);font-size:10.5px;}
  .hero{text-align:center;max-width:560px;}
  h1{
    font-size:clamp(22px,4vw,36px);font-weight:800;line-height:1.1;letter-spacing:-0.5px;
    background:linear-gradient(180deg,#fff,#b9c4dc);
    -webkit-background-clip:text;background-clip:text;color:transparent;
  }
  h1 span{background:linear-gradient(115deg,var(--teal),var(--indigo) 55%,var(--violet));-webkit-background-clip:text;background-clip:text;color:transparent;}
  .hero p{margin-top:10px;font-size:13.5px;color:var(--dim);line-height:1.6;}
  code{font-family:var(--mono);font-size:11.5px;color:var(--teal);background:rgba(94,234,212,0.1);padding:1px 5px;border-radius:4px;}
  .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;width:min(680px,100%);}
  .stat{
    background:var(--panel);border:1px solid var(--stroke);border-radius:var(--r);
    padding:14px 16px;display:flex;flex-direction:column;gap:3px;
    position:relative;overflow:hidden;
  }
  .stat::before{content:"";position:absolute;top:0;left:0;right:0;height:2px;
    background:linear-gradient(90deg,var(--teal),var(--indigo),var(--violet));opacity:0.65;}
  .stat-val{font-size:20px;font-weight:700;font-variant-numeric:tabular-nums;}
  .stat-lbl{font-size:10px;text-transform:uppercase;letter-spacing:1px;color:var(--faint);}
  .card{
    background:var(--panel);border:1px solid var(--stroke);border-radius:var(--r);
    overflow:hidden;width:min(680px,100%);
  }
  .card-head{
    padding:9px 16px;border-bottom:1px solid var(--stroke);
    font-size:10px;text-transform:uppercase;letter-spacing:1px;color:var(--faint);
    display:flex;align-items:center;gap:8px;
  }
  .card-head::before{content:"";width:6px;height:6px;border-radius:50%;background:linear-gradient(135deg,var(--teal),var(--indigo));flex:none;}
  .route-list{list-style:none;padding:8px 0;}
  .route-list li{
    display:flex;align-items:center;gap:12px;
    padding:8px 16px;font-size:12px;
    border-bottom:1px solid var(--stroke);
  }
  .route-list li:last-child{border-bottom:none;}
  .route-list li:hover{background:var(--panel2);}
  .method{
    font-family:var(--mono);font-size:10px;font-weight:700;
    padding:2px 7px;border-radius:5px;background:rgba(94,234,212,0.1);
    color:var(--teal);border:1px solid rgba(94,234,212,0.22);flex:none;
  }
  .path-col{font-family:var(--mono);color:var(--ink);flex:1;}
  .desc-col{color:var(--dim);font-size:11px;}
  a.try{
    font-family:var(--mono);font-size:10px;color:var(--indigo);
    text-decoration:none;border-bottom:1px dotted rgba(129,140,248,0.35);
  }
  a.try:hover{color:var(--violet);}
  .req-info{
    background:var(--panel);border:1px solid var(--stroke);border-radius:var(--r);
    padding:14px 16px;width:min(680px,100%);
    font-family:var(--mono);font-size:12px;
  }
  .req-info .label{font-size:10px;text-transform:uppercase;letter-spacing:1px;color:var(--faint);margin-bottom:8px;}
  .req-info .kv{display:flex;gap:10px;margin:3px 0;}
  .req-info .k{color:var(--dim);min-width:90px;}
  .req-info .v{color:var(--teal);}
  footer{font-size:11px;color:var(--faint);}
</style>
</head>
<body>
  <div class="brand">
    <span class="brand-name">FlowFoundry</span>
    <span style="color:var(--faint)">·</span>
    <span class="pill">DIAMS</span>
    <span class="brand-by">by AI Laboratories</span>
  </div>

  <div class="hero">
    <h1>Hello from <span>Express</span></h1>
    <p>The real <code>express</code> package, installed via npm and running on FoundryNodeEngine inside your browser tab. No backend. No Docker. No cloud.</p>
  </div>

  <div class="stats">
    <div class="stat">
      <span class="stat-val" style="color:var(--teal)">${uptime}s</span>
      <span class="stat-lbl">Uptime</span>
    </div>
    <div class="stat">
      <span class="stat-val" style="color:var(--indigo)">${totalRequests}</span>
      <span class="stat-lbl">Requests served</span>
    </div>
    <div class="stat">
      <span class="stat-val" style="color:var(--violet)">${req.method}</span>
      <span class="stat-lbl">This request</span>
    </div>
  </div>

  <div class="req-info">
    <div class="label">Request details</div>
    <div class="kv"><span class="k">method</span><span class="v">${req.method}</span></div>
    <div class="kv"><span class="k">path</span><span class="v">${req.path}</span></div>
    <div class="kv"><span class="k">host</span><span class="v">${req.headers.host || "localhost:3000"}</span></div>
    <div class="kv"><span class="k">at</span><span class="v">${new Date().toISOString()}</span></div>
  </div>

  <div class="card">
    <div class="card-head">Available routes</div>
    <ul class="route-list">
      <li>
        <span class="method">GET</span>
        <span class="path-col">/</span>
        <span class="desc-col">This page (auto-refreshes every 3s)</span>
      </li>
      <li>
        <span class="method">GET</span>
        <span class="path-col">/api/hello</span>
        <span class="desc-col">JSON greeting</span>
        <a class="try" href="/api/hello" target="_blank">try ↗</a>
      </li>
      <li>
        <span class="method">GET</span>
        <span class="path-col">/api/status</span>
        <span class="desc-col">Server status JSON</span>
        <a class="try" href="/api/status" target="_blank">try ↗</a>
      </li>
      <li>
        <span class="method">GET</span>
        <span class="path-col">/api/echo/:msg</span>
        <span class="desc-col">Echo a message back as JSON</span>
        <a class="try" href="/api/echo/hello-flowfoundry" target="_blank">try ↗</a>
      </li>
    </ul>
  </div>

  <footer>FoundryNodeEngine · FlowFoundry · AI Laboratories</footer>

  <script>
    // Auto-refresh every 3s so uptime + request count stay live
    setTimeout(() => location.reload(), 3000);
  </script>
</body>
</html>`);
});

app.get("/api/hello", (req, res) => {
  res.json({ hello: "world", framework: "express", at: new Date().toISOString(), engine: "FoundryNodeEngine" });
});

app.get("/api/status", (req, res) => {
  res.json({
    uptime: ((Date.now() - started) / 1000).toFixed(2),
    requests: totalRequests,
    framework: "express",
    product: "FlowFoundry",
    engine: "FoundryNodeEngine",
    at: new Date().toISOString(),
  });
});

app.get("/api/echo/:msg", (req, res) => {
  res.json({ echo: req.params.msg, at: new Date().toISOString() });
});

app.listen(3000);

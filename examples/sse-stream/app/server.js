// SSE server, a NORMAL source file that streams Server-Sent Events FOREVER.
// =========================================================================
// This is the P14a proof. The `/events` handler sets `text/event-stream`,
// flushes headers, then writes one event per second and NEVER calls res.end().
//
//   - Before P14a the runtime buffered the body and resolved the response only
//     on res.end(), so an SSE handler (which never ends) hung forever and the
//     iframe showed nothing.
//   - With P14a, dispatch resolves on headers-flush and every res.write()
//     streams straight through the request-proxy + service worker, so the
//     iframe's EventSource receives each event live, one per second.
const http = require("http");
const fs = require("fs");

const started = Date.now();

const SHELL = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>SSE Stream · FlowFoundry</title>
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
    --sans:"Inter",system-ui,sans-serif;
    --r:14px;
  }
  html,body{height:100%;}
  body{
    font-family:var(--sans);color:var(--ink);
    background:
      radial-gradient(800px 500px at 5% -5%,rgba(94,234,212,0.11),transparent 60%),
      radial-gradient(700px 600px at 95% 10%,rgba(129,140,248,0.13),transparent 58%),
      linear-gradient(180deg,var(--bg1),var(--bg0));
    background-attachment:fixed;
    display:flex;flex-direction:column;
    padding:24px 20px 36px;gap:16px;
    -webkit-font-smoothing:antialiased;
  }
  /* brand */
  .brand{
    display:flex;align-items:center;gap:10px;
    font-size:12px;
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
  /* hero */
  h1{
    font-size:clamp(18px,3vw,26px);font-weight:800;line-height:1.1;letter-spacing:-0.4px;
    background:linear-gradient(180deg,#fff,#b9c4dc);
    -webkit-background-clip:text;background-clip:text;color:transparent;
  }
  h1 span{background:linear-gradient(115deg,var(--teal),var(--indigo));-webkit-background-clip:text;background-clip:text;color:transparent;}
  .sub{font-size:12.5px;color:var(--dim);max-width:60ch;line-height:1.55;}
  code{font-family:var(--mono);font-size:11.5px;color:var(--teal);background:rgba(94,234,212,0.1);padding:1px 5px;border-radius:4px;}
  /* counters row */
  .counters{display:flex;gap:10px;}
  .ctr{
    background:var(--panel);border:1px solid var(--stroke);border-radius:10px;
    padding:10px 14px;flex:1;display:flex;flex-direction:column;gap:2px;
    position:relative;overflow:hidden;
  }
  .ctr::before{content:"";position:absolute;top:0;left:0;right:0;height:2px;
    background:linear-gradient(90deg,var(--teal),var(--indigo),var(--violet));opacity:0.6;}
  .ctr-val{font-size:20px;font-weight:700;font-variant-numeric:tabular-nums;}
  .ctr-lbl{font-size:10px;text-transform:uppercase;letter-spacing:1px;color:var(--faint);}
  /* feed */
  .feed-wrap{
    flex:1;background:var(--panel);border:1px solid var(--stroke);border-radius:var(--r);
    display:flex;flex-direction:column;overflow:hidden;min-height:200px;
  }
  .feed-head{
    padding:9px 14px;border-bottom:1px solid var(--stroke);
    display:flex;align-items:center;gap:8px;
    font-size:10px;text-transform:uppercase;letter-spacing:1px;color:var(--faint);
  }
  .live-dot{width:7px;height:7px;border-radius:50%;background:var(--good);flex:none;animation:pulse 2s infinite;}
  @keyframes pulse{0%{box-shadow:0 0 0 0 rgba(74,222,128,0.5);}70%{box-shadow:0 0 0 7px rgba(74,222,128,0);}100%{box-shadow:0 0 0 0 rgba(74,222,128,0);}}
  .feed-head .spacer{flex:1;}
  .conn-badge{
    font-size:9.5px;padding:1px 8px;border-radius:999px;
    border:1px solid rgba(74,222,128,0.3);background:rgba(74,222,128,0.08);color:var(--good);
  }
  #feed{
    flex:1;overflow-y:auto;padding:8px 0;
    font-family:var(--mono);font-size:12px;line-height:1.55;
  }
  #feed::-webkit-scrollbar{width:8px;}
  #feed::-webkit-scrollbar-thumb{background:var(--stroke2);border-radius:6px;border:2px solid transparent;background-clip:padding-box;}
  .event-row{
    display:grid;grid-template-columns:38px 1fr auto;gap:0 12px;
    padding:5px 14px;border-bottom:1px solid rgba(255,255,255,0.04);
    align-items:center;transition:background 0.1s;
  }
  .event-row:hover{background:rgba(255,255,255,0.025);}
  .event-row:last-child{border-bottom:none;}
  .ev-n{color:var(--indigo);font-weight:600;}
  .ev-data{color:var(--teal);}
  .ev-time{color:var(--faint);font-size:10.5px;text-align:right;}
  .empty{color:var(--faint);text-align:center;padding:32px;font-size:13px;}
  /* error */
  .err-row{padding:8px 14px;color:var(--bad);font-family:var(--mono);font-size:12px;}
  /* footer */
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

  <div>
    <h1>Live <span>Server-Sent Events</span></h1>
    <p class="sub">Each row is one <code>res.write()</code> from a Node SSE server running in the parent tab, streamed through the service worker as it happens (P14a). No buffering, no reload.</p>
  </div>

  <div class="counters">
    <div class="ctr">
      <span class="ctr-val" id="evt-count" style="color:var(--teal)">0</span>
      <span class="ctr-lbl">Events received</span>
    </div>
    <div class="ctr">
      <span class="ctr-val" id="uptime" style="color:var(--indigo)">0</span>
      <span class="ctr-lbl">Uptime (seconds)</span>
    </div>
    <div class="ctr">
      <span class="ctr-val" id="rate" style="color:var(--violet)">1</span>
      <span class="ctr-lbl">Events / sec</span>
    </div>
  </div>

  <div class="feed-wrap">
    <div class="feed-head">
      <span class="live-dot"></span>
      <span>Event feed, /events</span>
      <span class="spacer"></span>
      <span class="conn-badge" id="conn-badge">connecting…</span>
    </div>
    <div id="feed"><div class="empty">Waiting for the first event…</div></div>
  </div>

  <footer>FoundryNodeEngine · FlowFoundry · AI Laboratories</footer>

  <script src="/client.js"></script>
</body>
</html>`;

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
        const uptime = ((Date.now() - started) / 1000).toFixed(1);
        // One SSE event. The blank line terminates the event per the spec.
        res.write("data: " + JSON.stringify({ n, at: new Date().toISOString(), uptime }) + "\n\n");
      };
      tick(); // first event right away
      setInterval(tick, 1000); // …then one per second, forever (no res.end())
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(SHELL);
  })
  .listen(3000);

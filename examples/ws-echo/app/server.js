// WebSocket echo server, a NORMAL Node source file running in the browser tab.
// =============================================================================
// This is the P14b proof. It runs TWO in-engine servers:
//   - an HTTP server on :3000 serving the preview document + client.js;
//   - a `ws` WebSocketServer on :3001 that echoes every frame back, prefixed.
//
// The previewed iframe's `new WebSocket('ws://localhost:3001')` is intercepted
// by the injected WEBSOCKET_SHIM (P14b), tunnelled through the service worker to
// the page-side WS bridge, and connected to THIS server, all with no real
// socket anywhere. Before P14b the iframe had no way to reach an in-engine ws
// server (a service worker can't intercept a WebSocket handshake).
const http = require("http");
const fs = require("fs");
const { WebSocketServer } = require("ws");

const started = Date.now();
let totalFrames = 0;
let totalConnections = 0;

const SHELL = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>WS Echo · FlowFoundry</title>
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
      radial-gradient(800px 500px at 5% -5%,rgba(94,234,212,0.10),transparent 60%),
      radial-gradient(700px 600px at 95% 15%,rgba(129,140,248,0.13),transparent 58%),
      linear-gradient(180deg,var(--bg1),var(--bg0));
    background-attachment:fixed;
    display:flex;flex-direction:column;
    padding:20px 18px 32px;gap:14px;
    -webkit-font-smoothing:antialiased;
  }
  /* brand */
  .brand{display:flex;align-items:center;gap:10px;font-size:12px;}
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
    font-size:clamp(16px,3vw,24px);font-weight:800;letter-spacing:-0.4px;
    background:linear-gradient(180deg,#fff,#b9c4dc);
    -webkit-background-clip:text;background-clip:text;color:transparent;
  }
  h1 span{background:linear-gradient(115deg,var(--teal),var(--indigo));-webkit-background-clip:text;background-clip:text;color:transparent;}
  .sub{font-size:12px;color:var(--dim);max-width:60ch;line-height:1.5;margin-top:6px;}
  code{font-family:var(--mono);font-size:11px;color:var(--teal);background:rgba(94,234,212,0.1);padding:1px 5px;border-radius:4px;}
  /* stats */
  .stats{display:flex;gap:10px;}
  .stat{
    background:var(--panel);border:1px solid var(--stroke);border-radius:10px;
    padding:10px 14px;flex:1;display:flex;flex-direction:column;gap:2px;
    position:relative;overflow:hidden;
  }
  .stat::before{content:"";position:absolute;top:0;left:0;right:0;height:2px;
    background:linear-gradient(90deg,var(--teal),var(--indigo),var(--violet));opacity:0.6;}
  .stat-val{font-size:20px;font-weight:700;font-variant-numeric:tabular-nums;}
  .stat-lbl{font-size:10px;text-transform:uppercase;letter-spacing:1px;color:var(--faint);}
  /* send box */
  .send-row{display:flex;gap:8px;}
  .send-input{
    flex:1;font-family:var(--mono);font-size:12.5px;
    padding:9px 12px;border-radius:9px;
    border:1px solid var(--stroke2);background:rgba(0,0,0,0.3);color:var(--ink);
    outline:none;transition:border-color 0.15s;
  }
  .send-input:focus{border-color:rgba(129,140,248,0.6);}
  .send-btn{
    font-family:var(--sans);font-size:12px;font-weight:600;
    padding:9px 16px;border-radius:9px;border:none;cursor:pointer;
    background:linear-gradient(115deg,var(--teal),var(--indigo) 55%,var(--violet));
    color:#07101a;transition:filter 0.12s,transform 0.12s;white-space:nowrap;
  }
  .send-btn:hover{filter:brightness(1.1);}
  .send-btn:active{transform:scale(0.97);}
  .send-btn:disabled{opacity:0.45;cursor:not-allowed;filter:none;}
  /* chat feed */
  .chat-wrap{
    flex:1;background:var(--panel);border:1px solid var(--stroke);border-radius:var(--r);
    display:flex;flex-direction:column;overflow:hidden;min-height:160px;
  }
  .chat-head{
    padding:9px 14px;border-bottom:1px solid var(--stroke);
    display:flex;align-items:center;gap:8px;
    font-size:10px;text-transform:uppercase;letter-spacing:1px;color:var(--faint);
  }
  .ws-dot{width:7px;height:7px;border-radius:50%;background:var(--warn);flex:none;}
  .ws-dot.open{background:var(--good);animation:pulse 2s infinite;}
  .ws-dot.err{background:var(--bad);}
  @keyframes pulse{0%{box-shadow:0 0 0 0 rgba(74,222,128,.5);}70%{box-shadow:0 0 0 7px rgba(74,222,128,0);}100%{box-shadow:0 0 0 0 rgba(74,222,128,0);}}
  #chat{
    flex:1;overflow-y:auto;padding:8px 0;
    font-family:var(--mono);font-size:11.5px;line-height:1.5;
  }
  #chat::-webkit-scrollbar{width:8px;}
  #chat::-webkit-scrollbar-thumb{background:var(--stroke2);border-radius:6px;border:2px solid transparent;background-clip:padding-box;}
  .msg{
    display:flex;align-items:baseline;gap:10px;
    padding:5px 14px;border-bottom:1px solid rgba(255,255,255,0.04);
  }
  .msg:hover{background:rgba(255,255,255,0.02);}
  .msg:last-child{border-bottom:none;}
  .msg-dir{font-size:10px;flex:none;width:22px;text-align:center;}
  .msg-txt{flex:1;word-break:break-word;}
  .msg-ts{font-size:10px;color:var(--faint);flex:none;}
  .msg.sent .msg-txt{color:var(--indigo);}
  .msg.recv .msg-txt{color:var(--teal);}
  .msg.sys .msg-txt{color:var(--dim);font-style:italic;}
  .msg.err-msg .msg-txt{color:var(--bad);}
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
    <h1><span>WebSocket</span> Echo Bridge</h1>
    <p class="sub">Each frame below is sent over <code>new WebSocket('ws://localhost:3001')</code> and echoed back by an in-engine <code>ws</code> server tunnelled through the service worker (P14b). Type a message or watch the auto-pings.</p>
  </div>

  <div class="stats">
    <div class="stat">
      <span class="stat-val" id="frame-count" style="color:var(--teal)">0</span>
      <span class="stat-lbl">Frames sent</span>
    </div>
    <div class="stat">
      <span class="stat-val" id="echo-count" style="color:var(--indigo)">0</span>
      <span class="stat-lbl">Echoes received</span>
    </div>
    <div class="stat">
      <span class="stat-val" id="conn-count" style="color:var(--violet)">0</span>
      <span class="stat-lbl">Connections</span>
    </div>
  </div>

  <div class="send-row">
    <input class="send-input" id="msg-input" placeholder="Type a message and press Send or Enter…" disabled/>
    <button class="send-btn" id="send-btn" disabled>Send</button>
  </div>

  <div class="chat-wrap">
    <div class="chat-head">
      <span class="ws-dot" id="ws-dot"></span>
      <span id="ws-status">connecting to ws://localhost:3001…</span>
    </div>
    <div id="chat"></div>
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
    res.writeHead(200, { "content-type": "text/html" });
    res.end(SHELL);
  })
  .listen(3000);

// The echo server: prefix each text frame, count the connections.
let n = 0;
const wss = new WebSocketServer({ port: 3001 });
wss.on("connection", (socket) => {
  totalConnections += 1;
  n += 1;
  const id = n;
  socket.send(JSON.stringify({ type: "welcome", id, totalConnections }));
  socket.on("message", (data) => {
    totalFrames += 1;
    socket.send(JSON.stringify({ type: "echo", id, frame: totalFrames, text: data.toString() }));
  });
});

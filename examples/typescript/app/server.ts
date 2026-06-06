// A real Node HTTP server written in TypeScript. The engine strips the types on
// the fly (esbuild, in this worker) and runs it — no `tsc`, no build step. The
// service worker forwards the preview iframe's requests here, so the page you
// see in the frame is rendered by this typed server.
import http from "http";
import { people, greet, sorted, Role, type Person } from "./people";

const started = Date.now();
let hits = 0;

function roleBadge(role: Role): string {
  const cls = role === Role.Admin ? "admin" : "user";
  return `<span class="role ${cls}">${role}</span>`;
}

function row(p: Person): string {
  return `<li>
    <span class="who">${p.name}</span>
    ${roleBadge(p.role)}
    <span class="greet">${greet(p)}</span>
  </li>`;
}

function page(): string {
  const uptime = ((Date.now() - started) / 1000).toFixed(1);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>TypeScript · FlowFoundry</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap');
  *{margin:0;padding:0;box-sizing:border-box;}
  :root{
    --bg0:#06070d;--bg1:#0a0c16;
    --panel:rgba(255,255,255,0.035);--panel2:rgba(255,255,255,0.06);
    --stroke:rgba(255,255,255,0.09);--stroke2:rgba(255,255,255,0.16);
    --ink:#e9eef7;--dim:#93a0b8;--faint:#5d6a83;
    --teal:#5eead4;--indigo:#818cf8;--violet:#c084fc;
    --good:#4ade80;--warn:#fbbf24;
    --mono:ui-monospace,"SF Mono","Fira Code",monospace;
    --sans:"Inter",system-ui,sans-serif;--r:14px;
  }
  html{height:100%;}
  body{
    font-family:var(--sans);color:var(--ink);
    background:
      radial-gradient(900px 600px at 12% -10%,rgba(94,234,212,0.13),transparent 60%),
      radial-gradient(800px 600px at 90% 5%,rgba(129,140,248,0.14),transparent 58%),
      linear-gradient(180deg,var(--bg1),var(--bg0));
    background-attachment:fixed;min-height:100%;
    -webkit-font-smoothing:antialiased;
    display:flex;flex-direction:column;align-items:center;
    padding:28px 20px 48px;gap:20px;
  }
  .brand{
    display:flex;align-items:center;gap:10px;
    padding:9px 16px;border:1px solid var(--stroke);background:var(--panel);
    backdrop-filter:blur(12px);border-radius:999px;font-size:12px;width:min(620px,100%);
  }
  .brand-name{
    font-weight:700;font-size:13px;letter-spacing:0.2px;
    background:linear-gradient(115deg,var(--teal),var(--indigo) 55%,var(--violet));
    -webkit-background-clip:text;background-clip:text;color:transparent;
  }
  .brand-sep{color:var(--faint);}
  .pill{
    font-size:10px;font-weight:600;letter-spacing:0.5px;padding:3px 9px;border-radius:999px;
    border:1px solid var(--stroke2);
    background:linear-gradient(115deg,rgba(94,234,212,0.15),rgba(192,132,252,0.15));white-space:nowrap;
  }
  .brand-by{margin-left:auto;color:var(--faint);font-size:10.5px;}
  .hero{text-align:center;max-width:560px;}
  .hero h1{
    font-size:clamp(22px,4vw,32px);font-weight:800;line-height:1.12;letter-spacing:-0.5px;
    background:linear-gradient(180deg,#fff,#b9c4dc);-webkit-background-clip:text;background-clip:text;color:transparent;
  }
  .hero h1 span{
    background:linear-gradient(115deg,var(--teal),var(--indigo) 55%,var(--violet));
    -webkit-background-clip:text;background-clip:text;color:transparent;
  }
  .hero p{margin-top:10px;font-size:13.5px;color:var(--dim);line-height:1.6;}
  .hero code{font-family:var(--mono);color:var(--teal);}
  .card{
    background:var(--panel);border:1px solid var(--stroke);border-radius:var(--r);
    overflow:hidden;width:min(620px,100%);
  }
  .card-head{
    padding:10px 16px;border-bottom:1px solid var(--stroke);
    font-size:10.5px;text-transform:uppercase;letter-spacing:1px;color:var(--faint);
    display:flex;align-items:center;gap:8px;
  }
  .card-head::before{content:"";width:6px;height:6px;border-radius:50%;background:linear-gradient(135deg,var(--teal),var(--indigo));flex:none;}
  .people{list-style:none;padding:6px 0;}
  .people li{
    display:flex;align-items:center;gap:12px;padding:11px 16px;font-size:13px;
    border-bottom:1px solid var(--stroke);
  }
  .people li:last-child{border-bottom:none;}
  .who{font-weight:600;min-width:70px;}
  .role{
    font-family:var(--mono);font-size:10.5px;font-weight:700;padding:2px 8px;border-radius:5px;flex:none;
  }
  .role.admin{background:rgba(192,132,252,0.14);color:var(--violet);border:1px solid rgba(192,132,252,0.3);}
  .role.user{background:rgba(94,234,212,0.12);color:var(--teal);border:1px solid rgba(94,234,212,0.25);}
  .greet{margin-left:auto;font-family:var(--mono);font-size:12px;color:var(--dim);}
  .sorted{
    width:min(620px,100%);background:var(--panel);border:1px solid var(--stroke);border-radius:var(--r);
    padding:14px 16px;font-size:13px;color:var(--dim);display:flex;align-items:center;gap:10px;
  }
  .sorted b{font-family:var(--mono);color:var(--ink);font-weight:600;}
  .meta{display:flex;gap:16px;width:min(620px,100%);font-size:11.5px;color:var(--faint);}
  .meta .dot{width:7px;height:7px;border-radius:50%;background:var(--good);align-self:center;}
  .meta code{font-family:var(--mono);color:var(--teal);}
  footer{font-size:11px;color:var(--faint);text-align:center;}
</style>
</head>
<body>
  <div class="brand">
    <span class="brand-name">FlowFoundry</span>
    <span class="brand-sep">·</span>
    <span class="pill">TypeScript · no build step</span>
    <span class="brand-by">by AI Laboratories</span>
  </div>

  <div class="hero">
    <h1>Rendered by a <span>TypeScript</span> server</h1>
    <p>This page is produced by <code>server.ts</code> running inside your browser tab. Its <code>enum</code>, <code>interface</code> and generic <code>greet&lt;T&gt;</code> were stripped on the fly by esbuild — no <code>tsc</code>, no build, no config.</p>
  </div>

  <div class="card">
    <div class="card-head">people: Person[] · greet&lt;T extends Person&gt;()</div>
    <ul class="people">
      ${people.map(row).join("")}
    </ul>
  </div>

  <div class="sorted">
    <span>const nums = [3, 1, 2] as const  →  sorted: number[] =</span>
    <b>${sorted.join(", ")}</b>
  </div>

  <div class="meta">
    <span class="dot"></span>
    <span>served live by <code>node server.ts</code> · uptime ${uptime}s · request #${hits}</span>
  </div>

  <footer>FoundryNodeEngine · FlowFoundry · AI Laboratories</footer>
</body>
</html>`;
}

http
  .createServer((req, res) => {
    hits++;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(page());
  })
  .listen(3000, () => console.log("TypeScript HTTP server listening on :3000 (types erased on load)"));

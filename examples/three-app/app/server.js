// Static server for the three.js app, a normal source file. It serves the HTML
// shell, the /main.js module, and three's ESM build from the in-browser FS.
// The shell's <script src="/main.js"> tag sits in a STRING in this .js file
// (never parsed as HTML here), so there's nothing to escape.
const http = require("http");
const fs = require("fs");

const SHELL =
  '<!doctype html><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<style>' +
  '*{margin:0;padding:0;box-sizing:border-box}' +
  'body{overflow:hidden;background:#06070d}' +
  '#c{width:100vw;height:100vh;display:block;touch-action:none}' +
  // brand overlay
  '#ff-overlay{' +
    'position:fixed;top:0;left:0;right:0;z-index:10;' +
    'display:flex;align-items:center;gap:14px;' +
    'padding:11px 18px;' +
    'background:rgba(6,7,13,.65);' +
    'backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);' +
    'border-bottom:1px solid rgba(255,255,255,.08);' +
    'pointer-events:none;' +
  '}' +
  '.ff-wordmark{' +
    'font-family:system-ui,-apple-system,sans-serif;' +
    'font-weight:800;font-size:14px;letter-spacing:.15px;' +
    'background:linear-gradient(115deg,#5eead4,#818cf8 55%,#c084fc);' +
    '-webkit-background-clip:text;background-clip:text;color:transparent;' +
  '}' +
  '.ff-divider{width:1px;height:16px;background:rgba(255,255,255,.1);}' +
  '.ff-pill{' +
    'font-family:system-ui,-apple-system,sans-serif;' +
    'font-size:9.5px;font-weight:700;letter-spacing:.8px;' +
    'padding:3px 9px;border-radius:999px;' +
    'border:1px solid rgba(255,255,255,.15);' +
    'background:linear-gradient(115deg,rgba(94,234,212,.18),rgba(192,132,252,.18));' +
    'color:#e9eef7;' +
  '}' +
  '.ff-spacer{flex:1;}' +
  '.ff-caption{' +
    'font-family:system-ui,-apple-system,sans-serif;' +
    'font-size:10.5px;color:rgba(147,160,184,.7);letter-spacing:.1px;' +
  '}' +
  // corner hint
  '#ff-hint{' +
    'position:fixed;bottom:14px;left:50%;transform:translateX(-50%);' +
    'font-family:system-ui,-apple-system,sans-serif;' +
    'font-size:11px;color:rgba(147,160,184,.55);letter-spacing:.1px;' +
    'pointer-events:none;' +
    'padding:5px 14px;border-radius:999px;' +
    'background:rgba(6,7,13,.5);border:1px solid rgba(255,255,255,.07);' +
  '}' +
  '</style>' +
  '<div id="ff-overlay">' +
    '<span class="ff-wordmark">FlowFoundry</span>' +
    '<div class="ff-divider"></div>' +
    '<span class="ff-pill">DIAMS</span>' +
    '<div class="ff-spacer"></div>' +
    '<span class="ff-caption">FoundryNodeEngine &nbsp;&middot;&nbsp; three.js &nbsp;&middot;&nbsp; AI Laboratories</span>' +
  '</div>' +
  '<div id="ff-hint">Drag to orbit &nbsp;&middot;&nbsp; Scroll to zoom</div>' +
  '<canvas id="c"></canvas>' +
  '<script type="module" src="/main.js"></script>';

http
  .createServer((req, res) => {
    if (req.url === "/main.js") {
      res.writeHead(200, { "content-type": "text/javascript" });
      return res.end(fs.readFileSync("/app/main.js"));
    }
    if (req.url.startsWith("/node_modules/")) {
      try {
        res.writeHead(200, { "content-type": "text/javascript" });
        return res.end(fs.readFileSync("/app" + req.url));
      } catch {
        res.writeHead(404);
        return res.end("not found");
      }
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(SHELL);
  })
  .listen(5173);

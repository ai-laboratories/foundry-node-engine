// Static server for the three.js app — a normal source file. It serves the HTML
// shell, the /main.js module, and three's ESM build from the in-browser FS.
// The shell's <script src="/main.js"> tag sits in a STRING in this .js file
// (never parsed as HTML here), so there's nothing to escape.
const http = require("http");
const fs = require("fs");

const SHELL =
  '<!doctype html><meta charset="utf-8">' +
  '<body style="margin:0;overflow:hidden;background:#000">' +
  '<canvas id="c" style="width:100vw;height:100vh;display:block"></canvas>' +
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

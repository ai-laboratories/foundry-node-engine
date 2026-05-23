// Static file server for the built dist/ — a normal source file.
const http = require("http");
const fs = require("fs");
const path = require("path");
const ROOT = "/app/dist";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };
http.createServer((req, res) => {
  let p = req.url.split("?")[0];
  if (p === "/" || p.endsWith("/")) p += "index.html";
  try {
    const body = fs.readFileSync(ROOT + p);
    res.writeHead(200, { "content-type": TYPES[path.extname(p)] || "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found: " + p);
  }
}).listen(4000);

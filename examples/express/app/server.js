// A real Express app — a normal source file. Installed from npm into the
// in-browser FS, then run by the runtime; the service worker routes the iframe's
// requests here. (Template literals are fine — this is a real .js file, never
// parsed as HTML, so there's nothing to escape.)
const express = require("express");

const app = express();
const started = Date.now();

app.get("/", (req, res) => {
  const uptime = ((Date.now() - started) / 1000).toFixed(1);
  res.send(`<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="2">
    <body style="font-family:system-ui;padding:28px;line-height:1.7;background:#0b1020;color:#dfe">
      <h2>Hello from Express — in your browser tab</h2>
      <p>Method <b>${req.method}</b> &middot; path <b>${req.path}</b></p>
      <p>Uptime: <b>${uptime}s</b></p>
      <p>Try the JSON route: <a style="color:#7cf" href="/api/hello">/api/hello</a></p>
      <p style="color:#7a90b0">This is the real <code>express</code> package, installed via npm and running on FoundryNodeEngine's http server.</p>`);
});

app.get("/api/hello", (req, res) => {
  res.json({ hello: "world", framework: "express", at: new Date().toISOString() });
});

app.listen(3000);

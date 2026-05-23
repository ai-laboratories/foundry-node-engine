// Boot Next's dev server programmatically. Next normally loads native @next/swc;
// in FNE it must fall back to @next/swc-wasm (the long-pole edge this surfaces).
const http = require("http");
const next = require("next");
const app = next({ dev: true, dir: "/app" });
app
  .prepare()
  .then(() => {
    const handle = app.getRequestHandler();
    http.createServer((req, res) => handle(req, res)).listen(3000, () => console.log("[next] listening on :3000"));
  })
  .catch((e) => console.error("[next] boot failed: " + ((e && e.stack) || e)));

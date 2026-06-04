// Worker 1 — Vite's dev server (React + HMR), booted programmatically.
// Spawned on its own thread; step-logged so the boot is visible in the page log.
const log = (m) => console.log("[vite] " + m);
log("require('vite')…");
const { createServer } = require("vite");
log("createServer({ root: '/app' })…");
createServer({ root: "/app" })
  .then((s) => {
    log("created — listen()…");
    return s.listen();
  })
  .then((s) => log("listening on :" + s.config.server.port))
  .catch((e) => console.error("[vite] boot failed: " + ((e && e.stack) || e)));

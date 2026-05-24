// Boot Vite's dev server programmatically (require('vite') → CJS createServer).
// Step-logged so the spawned worker surfaces exactly how far the boot reaches.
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

const { createServer } = require("vite");
createServer({ root: "/app" })
  .then((s) => s.listen())
  .then((s) => console.log("[vite] listening on :" + s.config.server.port))
  .catch((e) => console.error("[vite] boot failed: " + ((e && e.stack) || e)));

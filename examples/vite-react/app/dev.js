// Boot Vite's dev server programmatically inside FoundryNodeEngine (run via
// fp.run so it lives on the main engine — visible to the preview proxy + the
// HMR WebSocket bridge). require('rollup/parseAst') is served by FNE's
// acorn-backed shim (P14c), so Vite's parser loads without Rollup's missing
// native binding.
const { createServer } = require("vite");
createServer({ root: "/app", logLevel: "info" })
  .then((server) => server.listen())
  .then((server) => console.log("[vite] listening on", server.config.server.port))
  .catch((e) => console.error("[vite] boot failed:", (e && e.stack) || e));

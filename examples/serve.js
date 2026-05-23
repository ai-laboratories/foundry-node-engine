// Dev server for the examples.
// =============================
// Serves the example pages with the cross-origin-isolation headers
// SharedArrayBuffer needs, the built runtime bundle at /dist, and a generated
// service worker at /__sw__.js (JS content-type, root scope).
//
//   pnpm build && node examples/serve.js   →   http://localhost:4400
//
// COEP is set to 'credentialless' (rather than 'require-corp') so the example
// pages can pull xterm/etc. from a CDN without those responses needing CORP
// headers. Either value yields `crossOriginIsolated === true` ⇒ SAB works.

import { createServer } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { buildServiceWorker } from "../dist/index.js";

const root = fileURLToPath(new URL("..", import.meta.url)); // project root
const port = Number(process.env.PORT) || 4400;
const SW = buildServiceWorker();

const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".map": "application/json",
};

// A tiny landing page listing the examples.
const EXAMPLES = [
  "basic",
  "terminal",
  "custom-commands",
  "npm-install",
  "express",
  "http-preview",
  "sse-stream",
  "ws-echo",
  "hmr",
  "scss",
  "react",
  "vue",
  "next",
  "nuxt",
  "three-app",
  "child-process",
  "process-stream",
  "worker-threads",
  "multi-boot",
  "snapshot-persistence",
];
const INDEX = `<!doctype html><meta charset="utf-8"><title>FoundryNodeEngine examples</title>
<body style="font-family:monospace;background:#10131a;color:#dfe;padding:32px">
<h1 style="color:#fff">FoundryNodeEngine — examples</h1>
<p style="color:#8aa">Each runs real Node.js in your browser tab. Open DevTools for logs.</p>
<ul style="line-height:2">${EXAMPLES.map((e) => `<li><a style="color:#7cf" href="/${e}/">${e}</a></li>`).join("")}</ul>
</body>`;

function isolation(headers) {
  headers["Cross-Origin-Opener-Policy"] = "same-origin";
  headers["Cross-Origin-Embedder-Policy"] = "credentialless";
  headers["Cache-Control"] = "no-store";
  return headers;
}

createServer((req, res) => {
  let url = req.url.split("?")[0];

  // The service worker — generated, served at root scope with a JS content-type.
  if (url === "/__sw__.js") {
    res.writeHead(200, { "Content-Type": "text/javascript", "Service-Worker-Allowed": "/", "Cache-Control": "no-store" });
    return res.end(SW);
  }

  if (url === "/" || url === "/index.html") {
    res.writeHead(200, isolation({ "Content-Type": "text/html" }));
    return res.end(INDEX);
  }

  if (url.endsWith("/")) url += "index.html";
  // /<example>/... → examples/<example>/...; /dist/... → dist/...
  const file = url.startsWith("/dist/") ? url : join("/examples", url);
  const abs = join(root, file);

  if (!existsSync(abs) || !statSync(abs).isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    return res.end(`404 — ${url}`);
  }
  res.writeHead(200, isolation({ "Content-Type": TYPES[extname(abs)] || "application/octet-stream" }));
  res.end(readFileSync(abs));
}).listen(port, () => {
  console.log(`FoundryNodeEngine examples → http://localhost:${port}`);
  console.log(`(build first: pnpm build)`);
});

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
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { buildServiceWorker } from "../dist/index.js";

const root = fileURLToPath(new URL("..", import.meta.url)); // project root
const port = Number(process.env.PORT) || 4400;
const SW = buildServiceWorker();

// esbuild-wasm is left external from the browser bundle (a large, lazy peer), so
// the framework examples load it same-origin: its browser-ESM build (via an
// import map → `/vendor/esbuild-wasm.js`) and its wasm binary (passed to
// `configureBrowserTransform({ wasmUrl: '/vendor/esbuild.wasm' })`). Same-origin
// keeps it clear of the cross-origin-isolation (COEP) restrictions.
const require = createRequire(import.meta.url);
const EBW_PKG = join(dirname(require.resolve("esbuild-wasm")), ".."); // → …/esbuild-wasm
const VENDOR = {
  "/vendor/esbuild-wasm.js": { file: join(EBW_PKG, "esm", "browser.min.js"), type: "text/javascript" },
  "/vendor/esbuild.wasm": { file: join(EBW_PKG, "esbuild.wasm"), type: "application/wasm" },
};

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
  "html+express+sqlite",
  "vite+react+express+sqlite",
  "vite+vue+express+sqlite",
  "http-preview",
  "sse-stream",
  "ws-echo",
  "hmr",
  "scss",
  "react",
  "vue",
  "shadcn",
  "nuxt",
  "three-app",
  "child-process",
  "process-stream",
  "worker-threads",
  "multi-boot",
  "sqlite-wasm",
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

  // esbuild-wasm browser build + wasm binary (same-origin) for the framework
  // examples — see the VENDOR note above.
  if (VENDOR[url]) {
    const { file, type } = VENDOR[url];
    if (!existsSync(file)) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      return res.end(`esbuild-wasm asset missing: ${file} (run pnpm install)`);
    }
    res.writeHead(200, isolation({ "Content-Type": type }));
    return res.end(readFileSync(file));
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
    // Carry the isolation headers even on 404 — if a previewed-iframe request
    // ever falls through to the network (e.g. the SW isn't controlling it yet),
    // the frame still has COEP and isn't blocked outright by the isolated parent.
    res.writeHead(404, isolation({ "Content-Type": "text/plain" }));
    return res.end(`404 — ${url}`);
  }
  res.writeHead(200, isolation({ "Content-Type": TYPES[extname(abs)] || "application/octet-stream" }));
  res.end(readFileSync(abs));
}).listen(port, () => {
  console.log(`FoundryNodeEngine examples → http://localhost:${port}`);
  console.log(`(build first: pnpm build)`);
});

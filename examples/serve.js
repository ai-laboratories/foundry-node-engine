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
import { BRAND, BRAND_TEXT } from "./lib/brand.js";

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
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

// The example gallery, grouped, with metadata for the branded landing page.
const GALLERY = [
  {
    group: "Core runtime",
    items: [
      { slug: "basic", icon: "📦", title: "Basic", desc: "Boot the runtime, write files into the virtual FS, and run a Node script.", tags: ["VFS", "require()", "stdout"] },
      { slug: "terminal", icon: "⌨️", title: "Terminal", desc: "A real interactive shell (xterm): coreutils + node + npm + git, pipes and redirects — plus a custom `ping` that hits any website or a spawned Express worker.", tags: ["xterm", "shell", "ping", "spawn worker", "Express"] },
      { slug: "os-terminal", icon: "🐧", title: "Linux (RISC-V) terminal", desc: "Boot a real STOCK riscv64 Linux + BusyBox inside a worker on FoundryOS — a clean-room RV64 emulator compiled to WASM — and run shell commands. (Provide a kernel Image + initramfs; see the README.)", tags: ["Linux", "RISC-V", "WASM", "busybox", "OS-in-worker"] },
      { slug: "dual-terminal", icon: "🔀", title: "Dual model — Node + Linux", desc: "One xterm, two runtimes: the FoundryNodeEngine Node.js shell AND a riscv64 Linux VM (FoundryOS), each in its own worker. Type `os` to boot Linux and attach; Ctrl-] to detach back to Node. (Uses the os-terminal kernel image.)", tags: ["dual model", "Node", "Linux", "one terminal"] },
      { slug: "two-vms", icon: "🕸️", title: "Two VMs + a virtual router", desc: "Two riscv64 Linux VMs, each in its own worker (its own CPU core), on one in-browser virtual router (a NAT gateway: DHCP/DNS/NAT + L2 switching). Distinct DHCP IPs (10.0.2.15/.16); they ping/serve each other + reach the internet through the router's NAT. (Uses the os-terminal kernel image.)", tags: ["multi-VM", "virtual LAN", "DHCP", "2 cores"] },
      { slug: "custom-commands", icon: "🛠️", title: "Custom commands", desc: "Register your own CLI commands the in-tab shell can execute.", tags: ["shell", "CLI"] },
      { slug: "npm-install", icon: "📥", title: "npm install", desc: "Install real packages from the npm registry into the in-browser FS.", tags: ["npm", "registry"] },
      { slug: "git", icon: "🔱", title: "git, in the tab", desc: "A clean-room git running on the in-browser VFS: init, add, commit, diff and log, no backend.", tags: ["git", "VFS", "version control"] },
      { slug: "child-process", icon: "🧬", title: "Child process", desc: "Spawn child processes and pipe their output back to the page.", tags: ["child_process", "spawn"] },
      { slug: "process-stream", icon: "🌊", title: "Process streams", desc: "Stream stdout/stderr live from a long-running process.", tags: ["streams", "process"] },
      { slug: "worker-threads", icon: "🧵", title: "Worker threads", desc: "Real worker_threads with SharedArrayBuffer messaging.", tags: ["workers", "SAB"] },
      { slug: "multi-boot", icon: "🧩", title: "Multi-boot", desc: "Run several independent runtime instances side by side.", tags: ["multi-instance"] },
      { slug: "typescript", icon: "🟦", title: "TypeScript", desc: "A real .ts HTTP server, types stripped by esbuild in a worker, previewed live, no build step.", tags: ["TypeScript", "esbuild", "preview"] },
      { slug: "napi-argon2", icon: "🦀", title: "napi-rs addon (argon2)", desc: "A real Rust crate as a napi-rs wasm32-wasi addon: argon2 password hashing in-tab.", tags: ["napi-rs", "WASM", "Rust"] },
    ],
  },
  {
    group: "Servers & networking",
    items: [
      { slug: "express", icon: "🚂", title: "Express", desc: "An Express server running in a worker thread, previewed live.", tags: ["Express", "HTTP", "worker"] },
      { slug: "http-preview", icon: "🌐", title: "HTTP preview", desc: "Spin up an HTTP server and preview its responses in an iframe.", tags: ["HTTP", "preview"] },
      { slug: "sse-stream", icon: "📡", title: "SSE stream", desc: "Server-Sent Events streamed from an in-tab server to the page.", tags: ["SSE", "streaming"] },
      { slug: "ws-echo", icon: "🔌", title: "WebSocket echo", desc: "A WebSocket echo server bridged into the previewed iframe.", tags: ["WebSocket", "bridge"] },
    ],
  },
  {
    group: "Frameworks & build",
    items: [
      { slug: "react", icon: "⚛️", title: "React + Vite", desc: "Vite 7 + React dev server, installed from npm and previewed live with HMR.", tags: ["React", "Vite", "HMR"] },
      { slug: "vue", icon: "🟢", title: "Vue + Vite", desc: "Vite + Vue dev server, installed and previewed live in-tab.", tags: ["Vue", "Vite"] },
      { slug: "svelte", icon: "🔶", title: "Svelte + Vite", desc: "Vite + Svelte 5 dev server — runes, bindings and scoped styles, the .svelte compiler running on-device, previewed live with HMR.", tags: ["Svelte 5", "Vite", "runes", "HMR"] },
      { slug: "react-vite-tailwind-radix-shadcn", icon: "🎨", title: "React + Vite + Tailwind + RadixUI + Shadcn", desc: "One page, three styling stacks: a pure-Tailwind layout plus 10 pure-Tailwind, 10 Radix UI and 10 shadcn/ui components, compiled on-device.", tags: ["Tailwind v3", "Radix UI", "shadcn/ui", "React", "JIT"] },
      { slug: "react-vite-material-ui", icon: "🧩", title: "React + Vite + Material UI", desc: "A polished dark page built entirely with Material UI (MUI + Emotion) — 12 components, installed from npm and compiled on-device.", tags: ["Material UI", "Emotion", "React", "Vite", "dark theme"] },
      { slug: "nuxt", icon: "⛰️", title: "Nuxt 4", desc: "The heaviest target, a full Nuxt 4 app built (Nitro + Vite) and served.", tags: ["Nuxt", "Nitro", "SSR"] },
      { slug: "three-app", icon: "🧊", title: "three.js", desc: "A live three.js scene rendered on the GPU, drag to orbit, scroll to zoom.", tags: ["three.js", "WebGL"] },
      { slug: "scss", icon: "🎨", title: "SCSS", desc: "Compile SCSS to CSS on-device with the real Sass toolchain.", tags: ["Sass", "build"] },
      { slug: "hmr", icon: "🔥", title: "Hot reload (HMR)", desc: "Edit source from the host and watch it hot-swap with no reload.", tags: ["HMR", "Vite"] },
      { slug: "vite-build", icon: "📦", title: "Vite build", desc: "Build a Vite app on-device, then serve the production bundle.", tags: ["Vite 7", "build", "preview"] },
    ],
  },
  {
    group: "Full-stack & data",
    items: [
      { slug: "html+express+sqlite", icon: "🗄️", title: "HTML + Express + SQLite", desc: "Full-stack: an Express + SQLite API serving a styled HTML app.", tags: ["Express", "SQLite", "full-stack"] },
      { slug: "vite+react+express+sqlite", icon: "⚛️", title: "React + Express + SQLite", desc: "A Vite + React front-end talking to an Express + SQLite API.", tags: ["React", "Express", "SQLite"] },
      { slug: "vite+vue+express+sqlite", icon: "🟢", title: "Vue + Express + SQLite", desc: "A Vite + Vue front-end on an Express + SQLite API.", tags: ["Vue", "Express", "SQLite"] },
      { slug: "sqlite-wasm", icon: "🗃️", title: "SQLite (WASM)", desc: "SQLite (sql.js / WASM) running queries entirely in-tab.", tags: ["SQLite", "WASM"] },
      { slug: "snapshot-persistence", icon: "💾", title: "Snapshot & restore", desc: "Snapshot the whole VFS and restore it across reloads.", tags: ["snapshot", "persistence"] },
      { slug: "workspace-export", icon: "📤", title: "Workspace export", desc: "Export the whole VFS as a .zip or JSON, snapshot/restore, and save to IndexedDB.", tags: ["export", ".zip", "snapshot"] },
    ],
  },
];

const card = (it) =>
  `<a class="ff-card" href="/${it.slug}/">
     <span class="ff-card-icon">${it.icon}</span>
     <span class="ff-card-title">${it.title}</span>
     <span class="ff-card-desc">${it.desc}</span>
     <span class="ff-card-tags">${it.tags.map((t) => `<span>${t}</span>`).join("")}</span>
   </a>`;

const INDEX = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${BRAND.engine}, Examples · ${BRAND.product}</title>
<link rel="icon" href="${BRAND.logo}" />
<link rel="stylesheet" href="/lib/theme.css" />
</head>
<body><div class="ff-app">
  <header class="ff-header">
    <img class="ff-logo" src="${BRAND.logo}" alt="${BRAND.companyShort}" />
    <div class="ff-brand-divider"></div>
    <div class="ff-brand">
      <span class="ff-brand-product">${BRAND.product}</span>
      <span class="ff-brand-sub">${BRAND.editions.join(" · ")}</span>
    </div>
    <div class="ff-header-spacer"></div>
    <div class="ff-header-meta"><b>${BRAND.company}</b><br>${BRAND.owner} · ${BRAND.location}</div>
  </header>

  <section class="ff-hero">
    <div class="ff-eyebrow">${BRAND.engine} · example gallery</div>
    <h1 class="ff-title">Real Node.js, <span class="grad">in the browser tab</span></h1>
    <p class="ff-subtitle">${BRAND.blurb} Each example below runs it live in your tab. Open DevTools for full logs.</p>
    <div class="ff-tags"><span class="ff-tag">on-device</span><span class="ff-tag">no backend</span><span class="ff-tag">npm install in-tab</span><span class="ff-tag">live preview</span></div>
  </section>

  ${GALLERY.map((g) => `<div class="ff-section-label">${g.group}</div><div class="ff-grid">${g.items.map(card).join("")}</div>`).join("")}

  <footer class="ff-footer">
    <div>${BRAND_TEXT.copyright}</div>
    <div class="powered"><span>${BRAND_TEXT.systemFull}</span> · powered by <b>${BRAND.engine}</b></div>
  </footer>
</div></body></html>`;

function isolation(headers) {
  headers["Cross-Origin-Opener-Policy"] = "same-origin";
  headers["Cross-Origin-Embedder-Policy"] = "credentialless";
  headers["Cache-Control"] = "no-store";
  return headers;
}

createServer((req, res) => {
  let url = req.url.split("?")[0];

  // Same-origin CORS proxy for the `os-terminal` example's guest networking: the
  // in-tab NAT can't read cross-origin responses (no CORS headers), so it routes
  // HTTP egress through here — `/__net__?url=<encoded>` — and we fetch server-side.
  if (url === "/__net__") {
    const target = new URL(req.url, "http://localhost").searchParams.get("url");
    if (!target) {
      res.writeHead(400, isolation({ "Content-Type": "text/plain" }));
      return res.end("missing ?url=");
    }
    fetch(target, { redirect: "follow" })
      .then(async (r) => {
        const body = Buffer.from(await r.arrayBuffer());
        res.writeHead(r.status, isolation({ "Content-Type": r.headers.get("content-type") || "application/octet-stream" }));
        res.end(body);
      })
      .catch((e) => {
        res.writeHead(502, isolation({ "Content-Type": "text/plain" }));
        res.end("proxy error: " + (e?.message || e));
      });
    return;
  }

  // The service worker, generated, served at root scope with a JS content-type.
  if (url === "/__sw__.js") {
    res.writeHead(200, { "Content-Type": "text/javascript", "Service-Worker-Allowed": "/", "Cache-Control": "no-store" });
    return res.end(SW);
  }

  // esbuild-wasm browser build + wasm binary (same-origin) for the framework
  // examples, see the VENDOR note above.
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
    // Carry the isolation headers even on 404, if a previewed-iframe request
    // ever falls through to the network (e.g. the SW isn't controlling it yet),
    // the frame still has COEP and isn't blocked outright by the isolated parent.
    res.writeHead(404, isolation({ "Content-Type": "text/plain" }));
    return res.end(`404, ${url}`);
  }
  res.writeHead(200, isolation({ "Content-Type": TYPES[extname(abs)] || "application/octet-stream" }));
  res.end(readFileSync(abs));
}).listen(port, () => {
  console.log(`FoundryNodeEngine examples → http://localhost:${port}`);
  console.log(`(build first: pnpm build)`);
});

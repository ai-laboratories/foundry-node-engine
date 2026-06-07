import { defineConfig } from "tsup";
import { polyfillNode } from "esbuild-plugin-polyfill-node";
import { fileURLToPath } from "node:url";

// Stub for `brotli` in the browser bundle (its Emscripten build breaks at load).
const brotliStub = fileURLToPath(new URL("./browser-shims/brotli.js", import.meta.url));

/**
 * Two builds:
 *
 *  1. `dist/index.js` (+ `.d.ts`) — the **library** build. Runtime deps stay
 *     EXTERNAL (the consumer's bundler — Next/webpack/vite — installs +
 *     resolves them); `esbuild-wasm` is an optional, dynamically-imported peer.
 *     This is what `package.json` `main`/`exports` point at.
 *
 *  2. `dist/browser.js` — a **self-contained** ESM bundle with every npm dep
 *     inlined, for loading directly in a browser `<script type="module">` with
 *     no bundler / import-map (e.g. the examples). Only `node:` builtins (used
 *     solely in Node-guarded branches) and the heavy, lazily-loaded
 *     `esbuild-wasm` stay external.
 */

const NPM_DEPS = [
  "acorn",
  "brotli",
  "create-hash",
  "create-hmac",
  "@noble/ciphers",
  "@noble/curves",
  "@noble/hashes",
  "pako",
  "pbkdf2",
  "randombytes",
  "resolve.exports",
];

export default defineConfig([
  {
    entry: ["src/index.ts"],
    format: ["esm"],
    target: "es2022",
    platform: "neutral",
    dts: true,
    clean: true,
    sourcemap: true,
    treeshake: true,
    external: [/^node:/, "esbuild-wasm"],
  },
  {
    entry: {
      browser: "src/index.ts", // → dist/browser.js (the SDK + everything)
      "engine-worker": "src/threading/engine-worker.ts", // → child_process.spawn('node') workers
      "worker-thread": "src/threading/worker-thread-entry.ts", // → worker_threads.Worker
      "os-worker": "src/os/os-worker.ts", // → FoundryOS machine worker (boots the OS backend)
    },
    format: ["esm"],
    target: "es2022",
    platform: "browser",
    dts: false,
    clean: false, // don't wipe the library build above
    sourcemap: true,
    treeshake: true,
    // Each entry must be SELF-CONTAINED: the worker entries are loaded as blob
    // workers, which can't resolve a relative `./chunk-*.js` split file.
    splitting: false,
    external: [/^node:/, "esbuild-wasm"], // node: branches are Node-only; esbuild-wasm is lazy
    noExternal: NPM_DEPS, // inline every dependency for direct-in-browser use
    // The bundled crypto deps (create-hash/cipher-base/…) require Node's
    // `buffer`/`stream`/etc.; provide browser shims for those bare specifiers.
    esbuildPlugins: [polyfillNode({ globals: { buffer: true, process: true } })],
    // Some bundled deps (randombytes/browser.js) reference a free `global`.
    // Define it as a top-level binding (NOT an esbuild `define`, which would
    // also rewrite the engine's legitimate local `global` vars, e.g. `npm -g`).
    esbuildOptions(options) {
      options.banner = { js: "globalThis.global=globalThis;" };
      options.alias = { ...options.alias, brotli: brotliStub };
    },
  },
]);

# How FoundryNodeEngine works

FoundryNodeEngine runs **real Node.js code inside a browser tab** — no server, no
container, no remote execution. This document explains the pieces and how they
fit together. (For the public API, see the [README](../README.md); for the live
preview pipeline, see [service-worker-setup.md](./service-worker-setup.md).)

## The 30-second version

```ts
import { FoundryNodeEngine } from "foundry-node-engine";

const fp = await FoundryNodeEngine.boot({
  files: { "/app/server.js": `require('http').createServer((_, r) => r.end('hi')).listen(3000);` },
});
fp.run("/app/server.js");                       // start a server in the runtime
const res = await fp.request(3000, { path: "/" }); // hit it (→ "hi")
```

`boot()` must run in a **cross-origin-isolated** context (so `SharedArrayBuffer`
is available); it throws a clear error otherwise.

## Architecture at a glance

```
┌──────────────────────────────────────────────────────────────────────┐
│  FoundryNodeEngine SDK  (boot → fs/run/spawn/install/request/        │
│                          snapshot/export/createTerminal/…)           │
├───────────────┬──────────────────┬───────────────┬───────────────────┤
│ ScriptEngine  │ Shell            │ PackageInstaller│ RequestProxy      │
│ (CJS/ESM,     │ (parser +        │ (npm registry + │ (+ service        │
│  resolver,    │ interpreter +    │  semver +       │  worker → live    │
│  Node polyfills│ git + npm cmds) │  tar + bundler) │  preview)         │
│  + stubs)     │                  │                 │                   │
├───────────────┴──────────────────┴───────────────┴───────────────────┤
│ MemoryVolume (VFS)   │   threading: ProcessManager + sync-channel     │
│ files/dirs/symlinks  │   (Web Workers + SharedArrayBuffer)            │
└────────────────────────────────────────────────────────────────────────┘
```

## The pieces

### MemoryVolume — the virtual filesystem
An in-memory tree of files, directories, and symlinks with the full Node `fs`
surface (stat, modes, mtimes, recursive ops, `ENOENT`/`EEXIST`/… `SystemError`
codes, binary + utf8), a change feed (for `chokidar`/watch), and a portable,
versioned **snapshot** format (`fp.snapshot()` / `restore()`). All `npm install`
output, generated files, and edits live here.

### ScriptEngine — the module system
Executes everything as CommonJS through one synchronous executor:
1. **Resolve** a specifier the Node way — core builtins, relative/absolute with
   extension + index + directory `main`, and bare `node_modules` walks honouring
   `package.json` `exports` (via `resolve.exports`).
2. **Transform** — `.json` parsed; `.ts/.tsx/.jsx` via esbuild; ES-module JS via
   an acorn-based ESM→CJS rewrite; plain CJS runs as-is.
3. **Wrap** in the CJS scope (`require`/`module`/`exports`/`__filename`/
   `__dirname`/`process`) and run, caching by resolved filename.

The core Node built-ins are reimplemented as real adapters (`fs`, `http(s)`,
`net`, `stream`, `crypto`, `zlib`, `events`, `buffer`, `path`, `util`, `os`,
`process`, `child_process`, `worker_threads`, `readline`, `vm`, `wasi`, …) over
the VFS + browser primitives. Less-common modules (`dns`, `dgram`, `tls`,
`http2`, `cluster`, `node:sqlite`, …) are registered as **stubs** so
`require`/`import` resolves without throwing but are not full implementations.
For SQLite, the real path is `sql.js` (WASM) installed via `fp.install`.

### Threading — Web Workers + SharedArrayBuffer
A spawned process (`fp.spawn('node', ['x.js'])`) runs the engine in a **real Web
Worker** over the *same* VFS. Because the files live on the main thread, the
worker reaches them **synchronously** through a `SharedArrayBuffer` sync-channel
(the worker blocks on `Atomics.wait`; the main thread serves file ops with
`Atomics.waitAsync`). The same mechanism powers `worker_threads.Worker`, napi-rs
WASM addons (shared `WebAssembly.Memory`), synchronous TS transforms, and
`child_process.execSync` of async commands. **This is why SAB — and cross-origin
isolation — are required.**

### Shell — a real bash-ish interpreter
A tokenizer → parser → interpreter with pipes, redirects, `&&`/`||`, subshells,
command substitution, and a broad command set: file-ops (`ls`/`cat`/`cp`/`stat`/
`du`/`tree`/…), text + data (`grep`/`sed`/`sort`/`diff`/`base64`/`gzip`/…),
search (`find`/`which`), system (`clear`/`date`/`help`/…), `node`, the
`npm`/`pnpm`/`yarn`/`bun` front-ends, and a **clean-room git** implementation —
real SHA-1 object store,
packfiles, the smart-HTTP protocol, and full porcelain: `init` · `add` · `commit`
· `status` · `log` · `diff` · `branch` · `checkout` · `tag` · `reset` · `merge`
· `rev-parse` · `cat-file` · `hash-object`, plus `clone` / `fetch` / `push` over
HTTP. Everything runs on the VFS. `createTerminal()` binds this to an xterm in
the UI; the programmatic `GitRepo`, packfile, and remote helpers are also
exported from the package root. Full command list: [commands.md](./commands.md).

### Native / WASM addons
The engine runs **napi-rs native addons compiled to `wasm32-wasi`** through an
emnapi + wasi-threads host (e.g. `@node-rs/argon2-wasm32-wasi`). The installer
auto-resolves a package's native binary to its `*-wasm32-wasi` optional
dependency, silently skipping the platform `.node` builds it can't load — so
Rust-backed npm packages work on-device without any extra configuration. Addons
that use worker threads require a `workerThreadFactory` at boot.

### Build toolchain
**esbuild-wasm** (TypeScript/JSX transforms), **Rollup** (`@rollup/browser` +
`rollupParseAst`), and **Lightning CSS** are wired into the engine, so packages
that expect them (Vite, PostCSS, Tailwind, Sass) resolve to the in-engine
versions. This is what lets real framework **dev servers and production builds**
run entirely on-device: Vite 7, Nuxt 4 (Nitro + Vite), React, Vue, Tailwind 4,
Sass — all compile and serve without a remote build step.

### PackageInstaller — npm in the browser
`fp.install(['react'])` (or `npm install` in the shell) fetches packuments +
tarballs from the npm registry, resolves semver, extracts the `.tgz` (gzip via
pako + ustar), and writes the tree into the VFS `node_modules` — after which the
ScriptEngine resolver `require()`s it like Node would. It walks the graph one
**level at a time with bounded concurrency** (≤12 in-flight resolves/downloads)
and requests npm's **abbreviated packuments** (install-only metadata, far smaller
than the full doc), so big trees install fast; the hoist/nest layout stays
identical to a serial install. **npm aliases** (`"x": "npm:real@range"`) resolve
the real package under the alias directory.

### RequestProxy + service worker — live preview
When the app calls `server.listen(3000)`, the server registers in the engine's
`ServerRegistry`. `fp.request(port, …)` dispatches to it directly; for an
**iframe preview**, a service worker intercepts the iframe's requests and
forwards them to the runtime over a `MessagePort` (see
[service-worker-setup.md](./service-worker-setup.md)).

### The SDK — `FoundryNodeEngine.boot()`
The public façade that composes all of the above. Key methods: `fs.*`, `run`,
`spawn`, `install`, `request`, `port`/`ports`, `snapshot`/`restore`,
`save`/`load` (IndexedDB + LRU), `export` (json/binary/zip), `createTerminal`,
`reloadPreview`, `deliverPreviewMessage`, `setPreviewScript`; events
`output` / `error` / `server-ready` / `port` / `preview-message` / `exit`.

## Why cross-origin isolation is non-negotiable

The synchronous cross-thread machinery needs `SharedArrayBuffer`, which the
browser only grants a document served with:

```
Cross-Origin-Embedder-Policy: require-corp   (or: credentialless)
Cross-Origin-Opener-Policy:   same-origin
```

`boot()` checks `canUseSyncChannel()` and throws loudly if isolation is missing —
there is no degraded non-SAB mode. The package exports `studioHeaderRules`,
`ISOLATION_HEADERS`, and the `canUseSyncChannel()` guard to help you wire this.

## Where it runs best

`boot()` is designed to run **inside a Web Worker** (the "runtime worker"): the
isolated page spawns it, and because it's already off the main thread, the
engine's blocking sync-channel is legal there.

A long-running server can run **two ways**: in the runtime engine itself
(`fp.run` — simple, in-process, fine for a plain server like the `express`
example), **or in a spawned worker** (`fp.spawn('node', ['dev.js'])`) when it
needs its own event loop and must not contend with the page — e.g. a **framework
dev server (Vite + React/Vue)**. A server hosted in a spawned worker
is exposed back to the preview pipeline by the **cross-thread bridges**: the
worker announces its HTTP/WebSocket servers, the main thread mirrors remote
proxies in its registry, and requests/frames stream across the worker boundary
(file-change events are forwarded too, so the dev server's watcher drives HMR).
So `fp.spawn` is not only for one-shot sub-processes — it's also how a real dev
server runs off the main thread. (See the engine's P14c work.)

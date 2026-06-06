# FoundryNodeEngine — API reference

The complete public API of `foundry-node-engine`: the `FoundryNodeEngine` SDK
façade, its boot options, methods and events, the WebContainer-parity surface
(P14d), the dev-server worker-spawn workflow (P14c), and the lower-level
building blocks exported from the package root.

- Architecture overview: [how-it-works.md](./how-it-works.md)
- Preview/service-worker wiring: [service-worker-setup.md](./service-worker-setup.md)
- Quick start: [README.md](../README.md)

> **Cross-origin isolation is mandatory.** `boot()` throws unless the document
> is cross-origin isolated (`SharedArrayBuffer` available). See
> [§ Cross-origin isolation](#cross-origin-isolation). There is **no** degraded
> no-SAB mode.

---

## Contents

1. [Boot](#1-boot)
2. [Boot options](#2-boot-options)
3. [SDK methods](#3-sdk-methods)
   - [Filesystem](#filesystem--fpfs)
   - [Run & spawn](#run--spawn)
   - [npm install](#npm-install)
   - [Preview & ports](#preview--ports)
   - [WebContainer-parity API (P14d)](#webcontainer-parity-api-p14d)
   - [Snapshot & persistence](#snapshot--persistence)
   - [Terminal](#terminal)
   - [Lifecycle](#lifecycle)
4. [Events](#4-events)
5. [Running a framework dev server + production builds (P14c)](#5-running-a-framework-dev-server-worker-spawn-p14c)
6. [Shell, git & native addons](#6-shell-git--native-addons)
7. [Node built-in modules](#7-node-built-in-modules)
8. [Cross-origin isolation](#cross-origin-isolation)
9. [Host integrations](#9-host-integrations)
10. [Lower-level exports](#10-lower-level-exports)

---

## 1. Boot

```ts
import { FoundryNodeEngine } from "foundry-node-engine";

const fp = await FoundryNodeEngine.boot({
  files: {
    "/app/server.js": `require('http').createServer((_, r) => r.end('hi')).listen(3000);`,
  },
});
```

`FoundryNodeEngine.boot(opts?)` → `Promise<FoundryNodeEngine>`.

- Validates cross-origin isolation (`canUseSyncChannel()`); **throws** with an
  actionable message if `SharedArrayBuffer` is unavailable.
- Seeds the VFS from `snapshot` (if given) then `files`.
- Registers the preview service worker when `swUrl` is set (browser only;
  throws if `navigator.serviceWorker` is missing).
- Auto-wires a `window` `message` listener that re-emits `__fp`-tagged
  messages from a previewed iframe as the [`preview-message`](#4-events) event.

---

## 2. Boot options

`FoundryNodeEngineBootOptions` — every field is optional.

| Option | Type | Default | Purpose |
|---|---|---|---|
| `files` | `Record<string, string \| Uint8Array>` | — | Seed the VFS (path → text or bytes). |
| `workdir` | `string` | `/app` | CWD for the shell + spawned processes. |
| `env` | `Record<string, string>` | `{}` | `process.env` + shell environment. |
| `swUrl` | `string` | — | Service-worker URL to register for preview routing (browser only). |
| `onServerReady` | `(port: number) => void` | — | Called when an in-runtime server starts listening. (Also fired as the [`server-ready`](#4-events) event.) |
| `allowedFetchDomains` | `string[]` | — | Hostnames the previewed app may fetch externally (CORS-proxy allowlist). |
| `previewScript` | `string` | the HMR/error client | Script injected into served preview HTML. |
| `registry` | `string` | public npm | npm registry base URL for the installer. |
| `fetchImpl` | `typeof fetch` | global `fetch` | Transport override (installer + CORS proxy). |
| `engineWorkerFactory` | `EngineWorkerFactory` | — | Factory for spawned `node` process workers. **Required for `spawn`.** |
| `workerThreadFactory` | `EngineWorkerFactory` | — | Factory for `worker_threads.Worker` (napi addons / user threads). |
| `snapshotStore` | `SnapshotStore` | LRU-over-IndexedDB (or in-memory in Node) | Backing store for `save`/`load`. |
| `snapshot` | `VolumeSnapshot` | — | Restore the VFS from this snapshot at boot. |

---

## 3. SDK methods

### Filesystem — `fp.fs`

`fp.fs` is the full Node `fs` surface bound to the VFS (`readFileSync`,
`writeFileSync`, `mkdirSync`, `statSync`, `watch`, async variants, …). `fp.vol`
is the underlying `MemoryVolume` for advanced use.

```ts
fp.fs.writeFileSync("/app/src/App.jsx", source);
const text = fp.fs.readFileSync("/app/src/App.jsx", "utf8");
```

### Run & spawn

```ts
fp.run(entry: string): unknown
```
Run an entry file **in the runtime engine itself** (in-process). Long-running
servers it starts register in the same `ServerRegistry` `request()` reads, so the
preview is immediately reachable. Right for a plain server (e.g. the `express`
example). Synchronous machinery is legal because `boot()` is designed to run
inside the runtime worker.

> Two gotchas. (1) `run()` goes through the CJS **module cache**, keyed by path —
> re-running the *same* entry path returns the cached module **without
> re-executing** it. To run an updated script, write it to a fresh path (or use
> `fp.spawn`). (2) `run()` executes on the **calling thread**: a CPU-heavy or
> request-serving program blocks it. For anything that should stay off the page's
> main thread (or run in parallel), prefer `fp.spawn` — each spawn gets its own
> worker.

```ts
fp.spawn(command: string, args?: string[], opts?: { cwd?; env? }): ProcessHandle
```
Spawn a **real sub-process** (`node <args>`) on its own Web Worker over the
*shared* VFS. Returns a `ProcessHandle` that emits `output`/`error`/`exit` and
resolves a `completion` promise. **Requires `engineWorkerFactory` at boot**
(throws `ENOWORKER` otherwise). This is also how a framework **dev server** runs
off the main thread — see [§5](#5-running-a-framework-dev-server-worker-spawn-p14c).

### npm install

```ts
await fp.install(packages: string[], opts?: { dev?: boolean }):
  Promise<{ stdout: string; stderr: string; exitCode: number }>
```
In-browser `npm install` (network + extract into the VFS `node_modules`). Check
`exitCode === 0`. The same installer backs `npm install` in the shell, so any
package — `vite`, `react`, `vue`, `express`, `nuxt` — installs the same way.

The resolver walks the dependency graph **a level at a time, with up to 12
concurrent** packument resolves + tarball downloads, and fetches npm's
**abbreviated packuments** (only the install-relevant metadata, often 10–50×
smaller than the full doc) — so heavy trees (Nuxt, Next) install much faster. The
hoist/nest decision stays sequential, so the `node_modules` layout is identical
to a serial install. **npm aliases** are supported: a dependency value like
`"wrap-ansi-cjs": "npm:wrap-ansi@^7.0.0"` resolves the real package under the
alias directory (the pattern `cliui`/`yargs` use, required by many tools).

### Preview & ports

```ts
fp.request(port, init?): Promise<ProxyResponse>
// init: { method?, path?, headers?, body?: Uint8Array }
```
Send a request straight to the server listening on `port`.

```ts
fp.port(): number | undefined   // most-recent server-ready port
fp.ports(): number[]            // all listening ports
fp.setPreviewScript(script: string): void  // swap the injected preview/HMR client
```

### WebContainer-parity API (P14d)

```ts
fp.export(opts?: { format?: "json" | "binary" | "zip"; exclude?: string[] }):
  string | Uint8Array
```
Export the workspace (`node_modules` excluded by default):
- `"json"` → the portable snapshot as a JSON **string**.
- `"binary"` → that JSON `pako`-deflated **`Uint8Array`** (round-trips via inflate+parse).
- `"zip"` → a real **`.zip`** `Uint8Array` (opens in any unzip tool).

```ts
fp.reloadPreview(iframe): void
```
Re-navigate a preview iframe so the SW re-fetches from the runtime
(`location.reload()` when reachable, else re-assigns `src`).

```ts
fp.deliverPreviewMessage(data: unknown): void
```
Forward a `postMessage` from a previewed iframe as a [`preview-message`](#4-events)
event. Auto-wired on-page by `boot()` for `__fp`-tagged messages; call it
manually when the runtime lives in a worker and the page relays messages.

### Snapshot & persistence

```ts
fp.snapshot(opts?: { exclude?: string[] }): VolumeSnapshot   // portable CR9 format
fp.restore(snapshot): void                                   // replace workspace + clear module cache
await fp.save(key, opts?: { exclude? }): Promise<void>       // persist (IndexedDB + LRU)
await fp.load(key): Promise<boolean>                         // restore by key (false if none)
```
`node_modules` (root and under `workdir`) is excluded by default — it's
re-installable and keeps snapshots small.

### Terminal

```ts
fp.createTerminal(opts?: TerminalOptions): TerminalSession
```
A new xterm-bindable terminal with its own shell (independent CWD), sharing this
runtime's volume + installer.

### Lifecycle

```ts
fp.getEngine(): ScriptEngine   // advanced: direct runFile/registry/ws access
fp.dispose(): void             // kill processes, dispose terminals, emit 'exit'
```

---

## 4. Events

`FoundryNodeEngine` is an `EventEmitter`. `FoundryNodeEngineEvent`:

| Event | Args | Fires when |
|---|---|---|
| `output` | `(text: string)` | Main-engine stdout. |
| `error` | `(text: string)` | Main-engine stderr. **Always attach a listener** — unhandled `error` throws. |
| `server-ready` | `(port: number, url: string)` | An HTTP server starts listening (previewable). |
| `port` | `(port: number, type: "open" \| "close", url: string)` | Any server opened/closed — the WebContainer-style superset of `server-ready`. |
| `preview-message` | `(data: unknown)` | A `postMessage` arrives from inside a previewed iframe (console/errors via the injected client). |
| `exit` | `(code: number)` | The runtime was disposed. |

```ts
fp.on("error", (t) => console.error(t));          // required
fp.on("server-ready", (port, url) => open(url));
fp.on("port", (port, kind) => log(`${kind} :${port}`));
fp.on("preview-message", (d) => console.log("preview:", d));
```

---

## 5. Running a framework dev server (worker-spawn, P14c)

A Vite + React/Vue/Svelte dev server must run on **its own thread** (not in-process —
the optimizer + server would contend with the page and churn "504 Outdated
Optimize Dep"). The same flow drives the `react`, `vue`, `svelte`,
`react-vite-tailwind-radix-shadcn`, `react-vite-material-ui` and `nuxt` examples —
each just installs a different stack:

```ts
const fp = await FoundryNodeEngine.boot({
  swUrl: "/__sw__.js",
  files: devServerFiles,
  engineWorkerFactory: () => createInlineWorker(engineWorkerSrc), // required for spawn
});

await fp.install(["vite", "@vitejs/plugin-react", "react", "react-dom"]);

// Wire BOTH transports onto the SW MessagePort (HTTP proxy + WS/HMR bridge),
// reading the MAIN registry — where the worker-hosted server is mirrored.
const proxyBridge = createProxyBridge(proxyForRegistry(fp.getEngine().getServerRegistry()));
const wsBridge = createWsBridge(fp.getEngine().getWsModule());
// …bind these to the controlling service worker…

// Spawn the dev server in a worker. A worker realm has no import map, so pass
// absolute esbuild-wasm URLs in env (Vite's config/dep-optimize/JSX transforms).
const proc = fp.spawn("node", ["/app/dev.js"], {
  env: {
    FP_ESBUILD_WASM_URL: location.origin + "/vendor/esbuild.wasm",
    FP_ESBUILD_MODULE_URL: location.origin + "/vendor/esbuild-wasm.js",
  },
});

fp.on("server-ready", (port) => {
  if (port === 5173) iframe.src = previewUrl(port, "/");
});
```

How it works: the worker announces its `listen(port)` across the thread
boundary (cross-thread server bridge); FNE mirrors it into the **main**
`ServerRegistry`, fires `server-ready` / `port`, and the SW proxy previews it.
The main-thread VFS change feed is forwarded to the worker, so the dev server's
file watcher drives **HMR** over the bridged WebSocket.

> A dev server may open more than one HTTP server (Vite's HMR ws rides its own
> http+upgrade server). Wait for the **app's** port specifically — previewing
> the HMR port loads a `426 Upgrade Required`.

A complete, runnable version of this flow lives in the standalone repo's
`examples/lib/framework-harness.js` (react / vue / react-vite-tailwind-radix-shadcn).

### Styling & component libraries (Tailwind · Radix · shadcn · MUI · Svelte)

CSS toolchains run **on-device** too — nothing native is in the path. Three
styling models all work, each proven by a runnable example:

| Model | Stack | Runs because… | Example |
|---|---|---|---|
| **Utility CSS / PostCSS** | Tailwind v3 + autoprefixer | Tailwind's JIT is 100% JS; Vite runs `postcss.config.js` in the worker | `react-vite-tailwind-radix-shadcn` |
| **Headless + tokens** | Radix UI + shadcn/ui (`class-variance-authority` + `clsx` + `tailwind-merge`) | pure React/JS; classes resolve to the same Tailwind pipeline | `react-vite-tailwind-radix-shadcn` |
| **CSS-in-JS** | Material UI + Emotion | pure JS; Emotion injects `<style>` at runtime **in the browser** — the engine only resolves + bundles it | `react-vite-material-ui` |
| **Compiler SFCs** | Svelte 5 (scoped `<style>`) | `svelte/compiler` is 100% JS; `vite-plugin-svelte` transforms `.svelte` in the worker | `svelte` |

A Vite dev server picks up `postcss.config.js` and runs its plugins over your CSS
inside the worker, so **Tailwind v3** + **autoprefixer** generate utilities live
in the tab. Radix UI and the shadcn/ui stack are pure React/JS, so they
`npm install` and compile the same way — `fp.install([...])` then spawn the dev
server exactly as above.

> **MUI / Emotion:** install `@mui/material @emotion/react @emotion/styled`, no
> PostCSS config needed — Emotion is CSS-in-JS and paints in the browser iframe (a
> DOM is present there). **Svelte:** install `svelte @sveltejs/vite-plugin-svelte@^6`
> (the `@6` line peers on Vite 7) and add a stock `vite.config.js` with the svelte
> plugin.

```js
// postcss.config.js — Vite auto-loads this. Point Tailwind at its config
// EXPLICITLY: the runtime's cwd-based auto-resolution doesn't discover a config
// file inside the VFS.
export default {
  plugins: {
    tailwindcss: { config: "/app/tailwind.config.cjs" },
    autoprefixer: {},
  },
};

// tailwind.config.cjs — content globs are ABSOLUTE VFS paths; the JIT scans them
// for class names and emits only the utilities you actually use.
module.exports = { content: ["/app/index.html", "/app/src/**/*.{js,jsx}"] };
```

> **Use Tailwind v3, not v4.** v4's Oxide scanner + lightningcss are native (wasm)
> modules; v3 is pure JS, so the whole PostCSS pipeline runs in the engine. shadcn
> components are *copied* into `src/` (not installed) and reference the design
> tokens (`hsl(var(--token))`) you declare in your CSS `:root`.

Vite discovers the config through `postcss-load-config`, which loads it (and each
plugin) via dynamic `import()`. The engine returns a **Node-shaped Module namespace**
from `import()` — `.default` is the module's `module.exports`, plus the named
exports — so plugin resolution works the same as under Node, no shimming required.
(Before this interop landed, `.default` came back undefined and `postcss-load-config`
loaded zero plugins, so Tailwind silently produced no utilities.)

Runnable: `examples/react-vite-tailwind-radix-shadcn` (Tailwind + Radix + shadcn),
`examples/react-vite-material-ui` (MUI + Emotion), `examples/svelte` (Svelte 5).

### Multiple servers / multiple workers

Each long-running `fp.spawn` runs in its **own** worker, so a full-stack app can
split a frontend and a backend across threads — e.g. a Vite dev server and an
Express + SQLite API:

```ts
const web = fp.spawn("node", ["/app/dev-vite.js"], { env: esbuildEnv }); // worker 1 → :5173
const api = fp.spawn("node", ["/app/server.js"]);                        // worker 2 → :3000

const want = new Set([5173, 3000]);
fp.on("server-ready", (port) => { want.delete(port); if (!want.size) iframe.src = previewUrl(5173, "/"); });
```

Both workers mirror their `listen()` into the **main** registry, so the SW can
preview either. **Cross-worker note:** the two servers have *separate* engines +
registries, so an in-process call (e.g. Vite's `server.proxy` → `localhost:3000`)
won't cross the thread boundary. Have the frontend reach the API through the
engine's preview path instead — the SW dispatches `/__fp__/p/<port>/…` straight
to that port's (mirrored) server regardless of client affinity:

```js
// in the React/Vue app previewed on :5173 — call the API worker on :3000
fetch("/__fp__/p/3000/api/projects")
```

Runnable: `examples/html+express+sqlite` (single server) and
`examples/vite+react+express+sqlite` (two workers + cross-thread fetch).

### Production builds

Production builds run the same way — spawn the build, then serve its output. A
`vite build` (Rollup via `@rollup/browser`) or a full Nuxt build (Nitro + Vite)
runs in a worker and writes the bundle to the VFS; serve the result with a tiny
static server (or the framework's own):

```ts
fp.fs.writeFileSync("/app/build.cjs",
  `require('vite').build({ root: '/app' }).then(() => console.log('BUILD_DONE'))`);
const proc = fp.spawn("node", ["/app/build.cjs"], { env: esbuildEnv });
proc.on("output", (t) => { if (t.includes("BUILD_DONE")) fp.run("/app/serve-dist.js"); });
```

Runnable: `examples/vite-build` (Vite 7 production build) and `examples/nuxt`
(Nuxt 4 — Nitro + Vite — built and served on-device).

---

## 6. Shell, git & native addons

### Shell & terminals

Every runtime carries a real **shell** — a bash-ish parser/interpreter (pipes,
redirects, globs, env-vars, subshells) with a broad command set: file ops
(`ls cat cp mv rm mkdir ln chmod stat du truncate cmp tee tree …`), text + data
(`grep sed head tail wc sort uniq cut tr nl rev tac diff base64 gzip gunzip seq`),
search (`find which basename dirname`), system (`clear date whoami hostname help`),
plus `node`, the package managers and **git**. `fp.createTerminal()` returns an
xterm-bindable session over it:

```ts
const term = fp.createTerminal({ prompt: "$ " });
term.onData((chunk) => xterm.write(chunk));   // engine → xterm
xterm.onData((d) => term.write(d));           // keystrokes → engine
```

Add your own commands to a session — they compose with the built-ins (pipes,
redirects, `$(...)`), and the handler may be **async** (e.g. it can `await` a
`fetch` or `fp.request`):

```ts
// a `ping` that hits a website over HTTP, or a server running in the engine
term.registerCommand("ping", async (argv) => {
  const t0 = performance.now();
  const res = await fp.request(3000, { path: "/api/ping" }); // → a spawned worker's server
  const ms = (performance.now() - t0).toFixed(1);
  return { stdout: `pong from :3000 — ${res.status} in ${ms} ms\n`, stderr: "", exitCode: 0 };
});
```

One-shot runs go through the shell directly:

```ts
const { stdout, exitCode } = await fp.getEngine().getShell().exec("ls -la && node -v");
```

> **Full command reference:** every command with a one-line description is in
> **[commands.md](./commands.md)** — or run `help` in any terminal.

### git

The engine ships a **clean-room git** (object store, packfiles, the smart-HTTP
protocol, porcelain), so it runs on the VFS like the real thing —
`init` · `add` · `commit` · `status` · `log` · `diff` · `branch` · `checkout` ·
`tag` · `reset` · `merge` · `rev-parse` · `cat-file` · `hash-object`, plus
`clone` / `fetch` / `push` over HTTP:

```ts
const sh = fp.getEngine().getShell();
await sh.exec("git init && git add -A && git commit -m 'init'");
await sh.exec("git log --oneline");
```

Or use the programmatic API exported from the package root:

```ts
import { GitRepo } from "foundry-node-engine";
const repo = new GitRepo(fp.vol, "/app");
await repo.init();
// …stage + commit + walk history via the object store…
```

> `clone` / `fetch` / `push` talk to a real git server over HTTP, so the remote
> must be reachable from the browser — route hosts that don't send permissive
> CORS headers through the engine's proxy (`allowedFetchDomains`).

### Native / WASM addons (napi-rs, WASI)

The engine runs **napi-rs native addons compiled to `wasm32-wasi`** through an
emnapi + wasi-threads host. The installer auto-resolves a package's native binary
to its `*-wasm32-wasi` optional dependency (skipping the platform `.node` builds
it can't load). Addons that use worker threads need a `workerThreadFactory` at
boot:

```ts
const fp = await FoundryNodeEngine.boot({
  workerThreadFactory: () => createInlineWorker(engineWorkerSrc),
});
await fp.install(["@node-rs/argon2-wasm32-wasi"]);     // a real Rust → WASM addon
fp.run("/app/hash.js");  // require('@node-rs/argon2-wasm32-wasi').hashSync('pw')
```

Raw WASI modules can be hosted directly via `createWasi` / `createNapiHost`
(root exports). The build toolchain — esbuild (TS/JSX), Rollup (`@rollup/browser`,
`rollupParseAst`) and Lightning CSS — is wired so packages that expect them
(Vite, PostCSS, Tailwind, Sass) resolve to the in-engine versions.

---

## 7. Node built-in modules

`require('node:fs')` / `import 'http'` (bare or `node:` form) resolve to in-engine
implementations. The **core modules are real**, VFS- and registry-backed:

`assert` · `async_hooks` · `buffer` · `child_process` · `console` · `constants` ·
`crypto` · `events` · `fs` (+ `fs/promises`) · `http` · `https` · `module` ·
`net` · `os` · `path` · `perf_hooks` · `process` · `punycode` · `querystring` ·
`readline` (+ `/promises`) · `repl` · `stream` · `string_decoder` · `timers`
(+ `/promises`) · `tty` · `url` · `util` · `vm` · `wasi` · `worker_threads` ·
`zlib`

…plus third-party essentials many tools assume: `ws`, `chokidar`, `fsevents`,
`readdirp`, `rollup` (`@rollup/browser`), `lightningcss`.

Less-common or environment-specific modules — `dns`, `dgram`, `tls`, `http2`,
`cluster`, `inspector`, `domain`, `diagnostics_channel`, `v8`, `node:test`,
`node:sqlite`, … — are registered as **stubs** so `require`/`import` resolves
without throwing, but are not full implementations. Register or override any
module yourself:

```ts
import { registerCoreModule, coreModuleNames } from "foundry-node-engine";
registerCoreModule("dns", myDnsShim);
coreModuleNames();   // every module name the engine resolves
```

> For SQLite, install **`sql.js`** (WASM) — `fp.install(["sql.js"])`, see the
> `sqlite-wasm` and `*+express+sqlite` examples — rather than `node:sqlite`,
> which is a stub.

---

## Cross-origin isolation

The synchronous cross-thread machinery (VFS bridge, sync TS transform,
`execSync`, napi threads) needs `SharedArrayBuffer`, which the browser grants
only to a cross-origin-isolated document. Serve the hosting route with:

```
Cross-Origin-Embedder-Policy: require-corp   (or: credentialless)
Cross-Origin-Opener-Policy:   same-origin
```

`boot()` calls `canUseSyncChannel()` and throws loudly when isolation is
missing. Helpers exported for wiring this: `ISOLATION_HEADERS`,
`isolationHeaders()`, `studioHeaderRules`, `canUseSyncChannel()`,
`crossOriginIsolationActive()`, `sharedArrayBufferAvailable()`.

---

## 9. Host integrations

Exported from the package root to mount the runtime in a host app:

| Export | Purpose |
|---|---|
| `serveFoundryNodeEngine(...)` | Framework-agnostic fetch-server for the SW + assets. |
| `foundryNodeEngineVite(...)` | Vite plugin that wires the isolation headers + SW route. |
| `ISOLATION_HEADERS`, `SERVICE_WORKER_HEADERS`, `isolationHeaders()`, `isolationHeadersConfig()` | Header policy. |
| `studioHeaderRules`, `vibecodeSegmentHeaders`, `VIBECODE_CSP`, `VIBECODE_PATH`, `SW_PATH` | Studio/vibecode segment policy. |
| `buildServiceWorker(...)`, `createProxyBridge`, `createWsBridge` | Service-worker source + page-side bridges. |
| `proxyForRegistry`, `previewUrl`, `RequestProxy`, `injectPreviewScript`, `PREVIEW_CLIENT_SCRIPT`, `WEBSOCKET_SHIM` | Preview routing. |

---

## 10. Lower-level exports

Every subsystem's public surface is re-exported from the package root for
advanced use (all stable, all reachable in tests):

- **VFS:** `MemoryVolume`, `FSWatcher`, `makeSystemError`, snapshot types.
- **Module system:** `ScriptEngine`, `executeCode`, `transform`/`transformSync`,
  `configureBrowserTransform`, `esmToCjs`, `isEsModule`, `path`.
- **Polyfills:** `EventEmitter`, `Buffer`, streams (`Readable`/`Writable`/…),
  `createFs`, `crypto`, `zlib`, `vm`, `createChildProcess`, `createInterface`,
  `createWasi`, `createNapiHost`, and the core-module `registry` helpers.
- **Threading:** `ProcessManager`, `ProcessHandle`, `WorkerPool`,
  `createInlineWorker`, `startVfsServer`/`VfsClient`, `createSyncChannel`.
- **Networking:** `ServerRegistry`, `createHttp`/`createHttps`/`createNet`/`createWs`.
- **Shell + git:** `Shell`, `parseShell`, `registerShellCommands`, `GitRepo`,
  `GitObjectStore`, packfile/remote helpers, `makeGit`, `unifiedDiff`.
- **Packages:** `PackageInstaller`, `RegistryClient`, semver helpers,
  `extractTarball`, `bundle`.
- **SDK:** `FoundryNodeEngine`, `TerminalSession`, persistence stores
  (`MemorySnapshotStore`, `IndexedDbSnapshotStore`, `cachedSnapshotStore`,
  `defaultSnapshotStore`).

See [src/index.ts](../src/index.ts) for the exhaustive, authoritative list.

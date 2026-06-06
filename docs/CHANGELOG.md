# Changelog

Notable engine changes. The package is pre-1.0 (currently `0.1.2`), so this
tracks work by theme rather than released versions. Newest first.

## Unreleased — UI-framework matrix, styling pipelines & terminal networking

This cycle broadened what compiles and renders on-device: a **styled-component
matrix** (Tailwind v3, Radix UI, shadcn/ui, Material UI + Emotion), a **Svelte 5**
dev server, and a **terminal that does real networking** (ping any website, plus a
spawned Express worker reached through the engine). One engine correctness fix
underneath made the CSS-in-JS / PostCSS toolchains load their plugins the way Node
does.

### Added

- **`TerminalSession.registerCommand(name, handler)` / `registerCommands({…})`.**
  Add custom commands to a terminal session's shell. They compose with the
  built-ins (pipes `|`, redirects `> <`, `$(...)`) exactly like native commands,
  and the handler may be **async** — so a command can `await` a `fetch` or
  `fp.request` (`src/sdk/terminal.ts`). This is what the `terminal` example's new
  `ping` command is built on.

### Fixed

- **Dynamic `import()` now yields a Node-shaped Module namespace.** The engine
  runs everything as CommonJS; `import(x)` used to resolve to the raw
  `module.exports`, leaving `.default` undefined. It now returns
  `{ …namedExports, default: module.exports }` — exactly Node's CJS→ESM interop —
  so consumers that read `.default` work. The visible casualty was Vite's
  `postcss-load-config`, whose `.js`/`.cjs` loader does `(await import(cfg)).default`:
  with the old shape it loaded **zero** PostCSS plugins, so Tailwind never ran and a
  Tailwind/MUI app rendered unstyled. Guarded by
  `src/dynamic-import-namespace.test.ts` (`src/script-engine.ts` `toDynamicImportNamespace`,
  `src/syntax-transforms.ts`).

### Examples

- **New framework + styling demos.** `react-vite-tailwind-radix-shadcn` (a
  pure-Tailwind layout + 10 pure-Tailwind, 10 Radix UI and 10 shadcn/ui
  components), `react-vite-material-ui` (a dark page built entirely with Material
  UI + Emotion), and `svelte` (Svelte 5 runes, bindings and scoped styles). Each
  installs its real npm stack in-tab and compiles on-device; `vite-plugin-svelte@6`
  is the line that peers on Vite 7.
- **`terminal` gains `ping`.** Ping any website over HTTP (`fetch`, reachability +
  latency), or a real **Express server spawned on its own worker thread**
  (`fp.spawn`), reached through the engine via `fp.request(port, { path })` at an
  API endpoint.
- **Preview chrome.** Every preview iframe gets a **fullscreen toggle** (CSS
  maximize + best-effort native Fullscreen API, Esc to exit) and a **black
  pre-load background** (no white flash before content paints), both in the shared
  example shell (`examples/lib/shell.js`, `examples/lib/theme.css`).

---

## Unreleased — Nuxt 4 bring-up & module-system hardening

This cycle was driven by getting the heaviest real-world target — a full **Nuxt 4**
app (Nitro + Vite) — to build and serve entirely in the browser, plus the
hardening that surfaced along the way. Most of it is correctness work in the
module system, the npm/build pipeline, and the cross-thread machinery.

### Added

- **In-browser production builds (Rollup over the VFS).** A `createRollup`
  adapter wires `@rollup/browser` with a VFS plugin that resolves/loads/writes
  through the engine's filesystem, so `vite build` and the Nuxt build run and emit
  their bundle on-device (`src/polyfills/rollup.ts`). A native-free `rollupParseAst`
  (acorn) lets Vite's dev server parse modules without Rollup's missing wasm32
  native binding.
- **napi-rs WASM addons.** Native Node addons compiled to `wasm32-wasi` run
  through an emnapi + wasi-threads host; the installer auto-resolves a package's
  native binary to its `*-wasm32-wasi` optional dependency and skips the platform
  `.node` builds it can't load (`src/packages/installer.ts`,
  `src/polyfills/napi-wasm.ts`). Conformance gate: the real `@node-rs/argon2`
  (`hashSync` / `verifySync`) — see `src/p14-napi-argon2.test.ts`.
- **WebContainer-parity SDK surface.** `fp.export({ format: 'json' | 'binary' |
  'zip' })`, `fp.reloadPreview(iframe)`, `fp.deliverPreviewMessage(data)`, and the
  `port` / `preview-message` events, alongside typed `on`/`once` overloads
  (`src/sdk/foundry-node-engine.ts`).
- **More shell commands.** The command set grew: file ops `stat` / `du` /
  `truncate` / `cmp` / `tee` / `tree`, text `nl` / `base64`, and a new misc/data
  group `clear` / `date` / `whoami` / `hostname` / `seq` / `help` / `diff` /
  `gzip` / `gunzip` — `diff` over the git engine's `unifiedDiff`, `gzip`/`gunzip`
  over the `zlib` polyfill (`src/shell/commands/{file-ops,text,misc}.ts`).

### Improved

- **Module resolution fidelity.** `require`/`import` now honour the correct
  **export conditions** (the `require` vs `import` condition), and packages
  resolve to a **single instance** (canonicalised) so React/Vue and friends aren't
  duplicated across a dependency graph (`src/script-engine.ts`). This is what makes
  Vite/Nuxt dependency optimization behave like Node.
- **ESM ↔ CJS interop.** `esmToCjs` gained live-binding semantics, more complete
  dynamic-`import()` handling, and broader edge-case coverage so ESM-only packages
  (much of the Nuxt/Vite ecosystem) load correctly (`src/syntax-transforms.ts`).
- **npm installer.** Tarball **integrity** is verified against the registry
  metadata, abbreviated packuments cut download size, and the dependency walk runs
  with bounded concurrency (`src/packages/registry-client.ts`,
  `src/packages/installer.ts`).
- **`zlib`.** Rounded out gzip/deflate paths used by npm tarball extraction and
  git packfiles (`src/polyfills/zlib.ts`).
- **Server lifecycle.** `listen()` argument forms are normalized across `http` /
  `net`, the server registry tracks open/close, and a socket stub fills the gaps
  some servers poke at (`src/polyfills/http.ts`, `src/polyfills/net.ts`,
  `src/polyfills/net/server-registry.ts`).

### Fixed

- **Chrome ⁄ Firefox `pathToFileURL` divergence.** A URL-encoding difference made
  Nuxt resolve modules in Firefox but not Chrome; `pathToFileURL` now produces a
  consistent, spec-correct file URL on both (`src/polyfills/url.ts`).
- **Preview iframe framing.** The request proxy strips `X-Frame-Options` /
  framing-restrictive CSP from previewed responses so the app renders in the
  preview iframe (`src/request-proxy.ts`), and the service worker handles
  navigation/self-reload cleanly (`src/service-worker.ts`).
- **napi-rs argon2 async path.** The async multi-worker pool fails *upstream* (in
  real Node v24 too) for the wasm32-wasi CJS build — the wasm exports
  `emnapi_async_worker_create` but imports no `thread-spawn`. The engine now
  faithfully reproduces Node's behaviour (rather than diverging by resolving the
  ESM build); `hashSync`/`verifySync` are the conformance path. Documented inline
  in `src/p14-napi-argon2.test.ts`.

### Hardened (cross-thread machinery)

- **Sync-channel integrity.** The `SharedArrayBuffer` sync channel now carries a
  per-frame HASH/ECHO so a torn or mis-sized message is caught instead of silently
  corrupting a VFS read/transform (`src/threading/sync-channel.ts`).
- **VFS bridge.** Read paths retry around transient cross-thread races so a worker
  never observes a half-written file (`src/threading/vfs-bridge.ts`).

---

For the full public API see [api.md](./api.md); for the architecture see
[how-it-works.md](./how-it-works.md).

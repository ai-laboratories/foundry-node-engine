# foundry-node-engine

**FoundryNodeEngine** — a clean-room, browser-native **Node.js runtime**. It runs
real Node.js code (and a real npm/git shell) entirely inside a browser tab: an
in-memory virtual filesystem, a CJS/ESM script engine, ~53 Node built-in
polyfills, `SharedArrayBuffer`-backed worker threading (incl. `worker_threads`
and napi-rs WASM addons), an in-browser npm installer, and a service-worker
request proxy for live preview.

It is FlowFoundry's own implementation, written from a behavioural spec — **not**
a fork of any Commons-Clause project. It is the engine under **Studio Workbench**
(the vibecode IDE) and the preview runtime for vibecode-studio apps.

> **License at a glance:** the source is public and free for **noncommercial**
> use (personal projects, study, research, evaluation) under the
> [PolyForm Noncommercial 1.0.0](./LICENSE) license. **Commercial use requires a
> separate license** — contact FlowFoundry. See [License](#license) below.

## Install

```bash
pnpm add foundry-node-engine
# optional, for in-browser TS/JSX transforms:
pnpm add esbuild-wasm
```

## Quick start

```ts
import { FoundryNodeEngine } from "foundry-node-engine";

// Must run in a cross-origin-isolated context (COEP: require-corp + COOP:
// same-origin) so SharedArrayBuffer is available — boot() throws loudly otherwise.
const fp = await FoundryNodeEngine.boot({
  files: {
    "/app/server.js": `require('http').createServer((_, res) => res.end('hi')).listen(3000);`,
  },
});

await fp.install(["left-pad"]);   // in-browser npm install
fp.run("/app/server.js");          // start a server in the runtime
const res = await fp.request(3000, { path: "/" });  // hit it through the proxy
await fp.save("my-workspace");     // persist (IndexedDB + LRU)
```

### SDK surface

`FoundryNodeEngine.boot({ files, workdir, env, swUrl, onServerReady, allowedFetchDomains, registry, fetchImpl, engineWorkerFactory, workerThreadFactory, previewScript, snapshotStore, snapshot })`

- `fp.fs.*` — read/write the VFS
- `fp.run(entry)` — run an entry in the runtime engine, in-process (simple long-running servers)
- `fp.spawn('node', [args])` — a real sub-process (worker + shared VFS) → `ProcessHandle`; a server it hosts is exposed to the preview via the cross-thread bridges (how framework **dev servers** run off the main thread)
- `fp.install(['pkg'], { dev })` — in-browser npm install
- `fp.request(port, { path, … })` / `fp.port()` / `fp.ports()` — preview routing
- `fp.snapshot()` / `fp.restore(snap)` — the portable workspace format
- `fp.save(key)` / `fp.load(key)` — IndexedDB + LRU persistence
- `fp.createTerminal({ prompt, history })` — an xterm-bindable terminal session
- `fp.export({ format: 'json'|'binary'|'zip' })` · `fp.reloadPreview(iframe)` · `fp.deliverPreviewMessage(data)` — WebContainer-parity surface (P14d)
- events: `output` · `error` · `server-ready` · `port` · `preview-message` · `exit`

Lower-level building blocks (`MemoryVolume`, `ScriptEngine`, `Shell`,
`ProcessManager`, `RequestProxy`, the polyfills, the git/npm engine, the
isolation header helpers) are all exported from the package root.

## Cross-origin isolation

The runtime's synchronous cross-thread machinery needs `SharedArrayBuffer`,
which the browser only grants a **cross-origin-isolated** document. Serve the
hosting route with:

```
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Opener-Policy: same-origin
```

The package exports `studioHeaderRules`, `ISOLATION_HEADERS`, the
`canUseSyncChannel()` guard, the `serveFoundryNodeEngine()` fetch-server, and a Vite
plugin to wire this up.

## Build

```bash
pnpm build      # tsup → dist/ (ESM + .d.ts)
pnpm test       # vitest
pnpm typecheck  # tsc --noEmit
```

## Documentation & examples

- [docs/api.md](./docs/api.md) — **full API reference**: every method, boot option, event, the WebContainer-parity API (P14d), and the framework dev-server (worker-spawn) workflow.
- [docs/how-it-works.md](./docs/how-it-works.md) — architecture (VFS, engine, threading, shell, npm, preview).
- [docs/service-worker-setup.md](./docs/service-worker-setup.md) — serving `/__sw__.js` + cross-origin isolation (Vite / Next / custom) + the page↔SW preview bridge.
- [examples/](./examples/) — runnable browser demos: `basic`, `terminal` (xterm), `npm-install`, `http-preview` (live iframe), `three-app` (live WebGL), `snapshot-persistence`, and full-stack data apps — `html+express+sqlite` (form → Express → parameterized SQLite) and `vite+react+express+sqlite` / `vite+vue+express+sqlite` (React or Vue + Express/SQLite across **two worker threads**). Run with:

  ```bash
  pnpm build && node examples/serve.js   # → http://localhost:4400
  ```

## License

[**PolyForm Noncommercial License 1.0.0**](./LICENSE) — © FlowFoundry.

The source is public: you may read, download, modify, and use it for any
**noncommercial** purpose (personal projects, study, research, evaluation,
nonprofit/educational use). **Any commercial use requires a separate commercial
license** from FlowFoundry — reach out to arrange one.

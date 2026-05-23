# Examples

Runnable, browser-native demos of FoundryNodeEngine. Each one runs **real
Node.js in your browser tab** — installing packages, running servers, rendering
3D — with nothing executing on a server.

## Run them

```bash
pnpm install      # installs deps + builds dist/ (via the prepare hook)
pnpm build        # (re)build the runtime bundle the examples import
node examples/serve.js
# → open http://localhost:4400
```

The dev server ([serve.js](./serve.js)) sets the cross-origin-isolation headers
SharedArrayBuffer requires, serves the built runtime at `/dist/index.js`, and
generates the preview service worker at `/__sw__.js`. **Use a Chromium-based
browser** for the widest support (SAB + WebGL + service worker).

## The demos

| Example | Shows | Verified |
|---|---|---|
| [basic](./basic/) | `boot()` → write files → `run()` a script → stream `output`/`error` events | ✅ headless |
| [terminal](./terminal/) | `createTerminal()` bound to xterm.js — a real shell (`ls`, `cat`, pipes, `node`) | browser |
| [custom-commands](./custom-commands/) | register your own shell command + use it in pipes/redirects | ✅ headless |
| [npm-install](./npm-install/) | `fp.install(['…'])` from the real npm registry, then `require()` it | ✅ headless |
| [express](./express/) | `npm install express` → run a real Express server → live preview | browser¹ |
| [http-preview](./http-preview/) | run an HTTP server in the runtime → live **iframe preview** via the service worker | browser |
| [three-app](./three-app/) | `npm install three` → an interactive 3D scene (drag/zoom) rendered live (real WebGL/GPU) | browser |
| [child-process](./child-process/) | `fp.spawn('node', …)` — a real sub-process in a Web Worker over the shared VFS | browser² |
| [worker-threads](./worker-threads/) | a real `worker_threads.Worker` exchanging messages | browser² |
| [multi-boot](./multi-boot/) | several independent runtimes on one page, each with an isolated FS | ✅ headless |
| [snapshot-persistence](./snapshot-persistence/) | `snapshot()` / `save()` / `load()` — persist the workspace to IndexedDB across reloads | ✅ headless |

¹ The install + server + `fp.request()` are verified; the iframe needs a real browser (service worker).
² The Web Worker loads cleanly + the mechanism is covered by the Node test suite; the SharedArrayBuffer
  bridge can't complete under headless test harnesses (virtual-time freezes `Atomics.waitAsync`), so
  **open these in a real browser tab**.

## The recommended pattern (how real apps + AI should build)

Keep your app's source in **normal files** and load them into the runtime — never
embed code as escaped strings inside the host page. The `http-preview` and
`three-app` demos do exactly this: their app lives in `app/server.js`,
`app/main.js`, etc., and the page loads them with the tiny [`lib/seed.js`](./lib/seed.js)
helper:

```js
import { loadFiles } from "../lib/seed.js";
const files = await loadFiles("./app/", { "/app/server.js": "server.js" });
const fp = await FoundryNodeEngine.boot({ files });
fp.run("/app/server.js");
```

Because the app is real files (fetched as text, never parsed as HTML), there are
**no `</script>`/escaping gotchas** — those only arise if you cram HTML-bearing
source into an inline `<script>`, which you never need to do.

## Notes

- The pages import **`/dist/browser.js`** — a *self-contained* ESM bundle (every
  npm dep inlined) built by `pnpm build`, for loading directly in a browser with
  no bundler. (The library entry `dist/index.js` keeps deps external for
  bundler consumers like Next/Vite — that's what `import "foundry-node-engine"`
  resolves to. Two builds, two jobs.) **Run `pnpm build` after changing source.**
- **Cross-origin isolation is required.** If `crossOriginIsolated` is `false` in
  the console, the headers aren't reaching the page — see
  [../docs/service-worker-setup.md](../docs/service-worker-setup.md).
- The `npm-install` and `three-app` demos hit `registry.npmjs.org` (real
  installs), so they need network.
- The self-contained browser bundle **omits brotli compression** (the `brotli`
  package's Emscripten build is bundler-hostile; calling it throws a clear
  error). Everything else — including the npm installer, git, and napi WASM —
  works. For brotli, use the library build with a bundler.
- `http-preview` and `three-app` rely on a **service worker**; open them in a
  real Chromium-based browser (service workers don't run under headless
  virtual-time test harnesses).

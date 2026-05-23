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

| Example | Shows |
|---|---|
| [basic](./basic/) | `boot()` → write files → `run()` a script → stream `output`/`error` events |
| [terminal](./terminal/) | `createTerminal()` bound to xterm.js — a real shell (`ls`, `cat`, pipes, `node`) |
| [npm-install](./npm-install/) | `fp.install(['…'])` from the real npm registry, then `require()` it |
| [http-preview](./http-preview/) | run an HTTP server in the runtime → live **iframe preview** via the service worker |
| [three-app](./three-app/) | `npm install three` → a spinning 3D cube rendered live in the preview (real WebGL/GPU) |
| [snapshot-persistence](./snapshot-persistence/) | `snapshot()` / `save()` / `load()` — persist the workspace to IndexedDB across reloads |

## Notes

- **Cross-origin isolation is required.** If `crossOriginIsolated` is `false` in
  the console, the headers aren't reaching the page — see
  [../docs/service-worker-setup.md](../docs/service-worker-setup.md).
- The `npm-install` and `three-app` demos hit `registry.npmjs.org` (real
  installs), so they need network.
- These pages import the **built** bundle (`/dist/index.js`), so run `pnpm build`
  after changing the source.

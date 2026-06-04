// Stock Vite config. The dev server runs in its OWN spawned worker (its own
// event loop + engine). No `server.proxy`: the Express API lives in a DIFFERENT
// worker (separate engine + registry), so an in-process proxy to localhost:3000
// wouldn't reach it — the React app calls the API through the engine's preview
// path (/__fp__/p/3000/…) instead, which the service worker routes cross-thread.
//
// JSX is transformed by Vite's built-in esbuild (automatic runtime), NOT by
// @vitejs/plugin-react: that plugin runs JSX through @babel/core, whose internal
// lazy requires don't resolve under the engine ("Cannot find module
// './config/helpers/environment.js'"). esbuild handles JSX natively and is what
// the engine already uses for transforms — so we get a working dev server. The
// trade-off is Vite's full reload on edit instead of React Fast Refresh.
export default {
  root: "/app",
  esbuild: { jsx: "automatic" },
};

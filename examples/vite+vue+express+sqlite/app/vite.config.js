import vue from "@vitejs/plugin-vue";
// The dev server runs in its OWN spawned worker (its own event loop + engine).
// No `server.proxy`: the Express API lives in a DIFFERENT worker (separate
// engine + registry), so an in-process proxy to localhost:3000 wouldn't reach
// it — the Vue app calls the API through the engine's preview path
// (/__fp__/p/3000/…) instead, which the service worker routes cross-thread.
//
// @vitejs/plugin-vue compiles .vue SFCs and gives Vue HMR (state-preserving),
// which the engine resolves + runs correctly.
export default {
  root: "/app",
  plugins: [vue()],
};

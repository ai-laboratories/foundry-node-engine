import react from "@vitejs/plugin-react";
// The dev server runs in its OWN spawned worker (its own event loop + engine).
// No `server.proxy`: the Express API lives in a DIFFERENT worker (separate
// engine + registry), so an in-process proxy to localhost:3000 wouldn't reach
// it — the React app calls the API through the engine's preview path
// (/__fp__/p/3000/…) instead, which the service worker routes cross-thread.
//
// @vitejs/plugin-react gives React Fast Refresh (state-preserving HMR). It drives
// JSX through @babel/core, which the engine resolves + runs correctly (verified
// headlessly: resolver, installer, cross-thread VFS bridge, and the Babel
// transform itself all work in a spawned worker).
export default {
  root: "/app",
  plugins: [react()],
};

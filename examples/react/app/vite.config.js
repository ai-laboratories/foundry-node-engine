import react from "@vitejs/plugin-react";
// Minimal, stock Vite config — no FNE-specific tweaks. The dev server runs in a
// spawned worker (own event loop), so the dep optimizer is stable without an
// `optimizeDeps.include` hint, and HMR rides Vite's default same-server upgrade
// (carried across the worker boundary + framing-bridged by the engine).
export default {
  root: "/app",
  plugins: [react()],
};

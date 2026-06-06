import react from "@vitejs/plugin-react";
// Stock Vite config. MUI is pure JS (React + Emotion CSS-in-JS) with no native
// binaries and no build-time CSS step — Emotion injects styles at runtime in the
// browser — so the dev server needs nothing MUI-specific. It runs in a spawned
// worker (own event loop); HMR rides Vite's default same-server upgrade.
export default {
  root: "/app",
  plugins: [react()],
};

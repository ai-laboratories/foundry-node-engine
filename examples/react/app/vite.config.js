import react from "@vitejs/plugin-react";
// Minimal config — matches the headless-proven setup. HMR uses Vite's default
// (same server), carried by FNE's WebSocket bridge.
//
// optimizeDeps.include: pre-bundle every dep the entry pulls in, up front. Vite
// otherwise optimizes lazily and RE-optimizes when it discovers a new dep mid-
// crawl, bumping the dep hash — in-flight requests for the old hash then get a
// 504 "Outdated Optimize Dep" (recovered, in a normal setup, by an HMR reload).
// Declaring the deps means a single optimize pass with stable hashes, so the
// browser's first dep request already matches. (react-dom pulls scheduler; the
// jsx runtimes are what the @vitejs/plugin-react transform emits imports to.)
export default {
  root: "/app",
  plugins: [react()],
  optimizeDeps: {
    include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime"],
  },
};

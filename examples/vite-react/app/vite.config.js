import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// Vite 5 (esbuild-based dev server — the last line before Rolldown went native).
// HMR is pinned to a dedicated port so the WS bridge routes it explicitly.
export default defineConfig({
  plugins: [react()],
  server: { host: true, port: 5173, strictPort: true, hmr: { port: 24678 } },
});

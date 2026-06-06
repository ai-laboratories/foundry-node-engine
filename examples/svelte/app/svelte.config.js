import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
// vite-plugin-svelte auto-loads this. vitePreprocess runs Vite's transform over
// <script>/<style> blocks (a passthrough for the plain JS + CSS used here, but the
// conventional scaffold — it's what enables TS/PostCSS-in-.svelte if you add them).
export default { preprocess: vitePreprocess() };

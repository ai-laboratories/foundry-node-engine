import { svelte } from "@sveltejs/vite-plugin-svelte";
// Stock Vite config. The Svelte compiler (svelte/compiler) is 100% JavaScript, so
// the vite-plugin-svelte transform of every .svelte SFC runs on-device in the
// engine's Vite worker — same shape as the Vue example's @vitejs/plugin-vue.
export default {
  root: "/app",
  plugins: [svelte()],
};

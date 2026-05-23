import vue from "@vitejs/plugin-vue";
export default { root: "/app", plugins: [vue()], server: { hmr: { port: 24678 } } };

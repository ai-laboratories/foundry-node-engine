import react from "@vitejs/plugin-react";
export default { root: "/app", plugins: [react()], server: { hmr: { port: 24678 } } };

import react from "@vitejs/plugin-react";
// Stock Vite + React. Tailwind is wired via postcss.config.js (Vite auto-loads it).
export default { root: "/app", plugins: [react()] };

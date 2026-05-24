// Tailwind v3 runs as a PostCSS plugin (pure JS — works in the engine). Tailwind
// v4's engine (@tailwindcss/oxide) is native Rust with no wasm build, so it's
// excluded here for the same reason as Vite 8/Rolldown + native SWC.
export default { plugins: { tailwindcss: {}, autoprefixer: {} } };

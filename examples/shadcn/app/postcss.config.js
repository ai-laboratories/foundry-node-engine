// Tailwind 4 runs through its dedicated PostCSS plugin, `@tailwindcss/postcss`
// (it replaces the old `tailwindcss` + `autoprefixer` pair — v4 vendor-prefixes
// itself). Tailwind 4's scanner is `@tailwindcss/oxide`; its native build can't
// load in the engine, but the `@tailwindcss/oxide-wasm32-wasi` fallback (pulled
// in alongside) runs on the same wasm path the engine already uses. Vite
// auto-loads this config.
export default {
  plugins: {
    "@tailwindcss/postcss": {},
  },
};

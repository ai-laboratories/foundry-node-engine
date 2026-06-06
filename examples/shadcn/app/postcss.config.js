// Tailwind 3 runs as a pair of PostCSS plugins: `tailwindcss` (the JIT engine —
// pure JavaScript: it scans the `content` globs from the config and generates
// only the utilities actually used) + `autoprefixer`. Vite auto-loads this file.
//
// Why v3 here: it's 100% JS with no native/wasm scanner (Tailwind 4's Oxide) and
// no native CSS transformer (lightningcss), so the whole pipeline runs on-device
// in the engine. We point Tailwind at the config explicitly — the runtime's
// cwd-based config auto-resolution doesn't discover it inside the VFS.
export default {
  plugins: {
    tailwindcss: { config: "/app/tailwind.config.cjs" },
    autoprefixer: {},
  },
};

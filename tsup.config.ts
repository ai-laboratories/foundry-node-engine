import { defineConfig } from "tsup";

/**
 * Build the publishable bundle: a single ESM entry + type declarations.
 * The runtime deps stay external (the consumer installs them); `esbuild-wasm`
 * is an optional peer (loaded in-browser, or via CDN). Source ships as `src`
 * for in-repo workspace consumers (see package.json `main`/`exports`); `pnpm
 * publish` swaps in the `dist` paths from `publishConfig`.
 */
export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "es2022",
  platform: "neutral",
  dts: true,
  clean: true,
  sourcemap: true,
  treeshake: true,
  // Don't bundle deps or Node builtins into the package output.
  external: [/^node:/, "esbuild-wasm"],
});

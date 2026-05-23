/**
 * Vitest config — wires the `@/...` path alias (mirrors tsconfig `paths`) into
 * vitest's resolver so the test suite's `@/...` value imports resolve to `src`.
 */
import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
});

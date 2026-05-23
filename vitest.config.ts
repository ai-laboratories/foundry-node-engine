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
  test: {
    // FoundryNodeEngine's suite does REAL work that no other browser-Node runtime
    // test suite does: it spins up `worker_threads.Worker`s, instantiates WASM
    // (argon2/napi-rs), runs an in-browser `npm install`, and compiles dart-sass
    // — single tests that legitimately take 1–2 s each. Vitest's 5 s DEFAULT is
    // too tight: under in-suite CPU contention (or on a slow/shared CI runner)
    // those heavy tests can overrun 5 s and time out, which presents as flakiness
    // even though the work is correct and not hung. A generous 30 s ceiling makes
    // the suite robust on any machine while still catching a genuine hang. (This
    // is the *timeout* class of flakiness; the *assertion-race* class — "sleep N
    // ms then assert an async result" — is fixed separately with the deterministic
    // `src/testing/wait-for.ts` helper, which resolves the instant the condition
    // holds rather than guessing a delay.)
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});

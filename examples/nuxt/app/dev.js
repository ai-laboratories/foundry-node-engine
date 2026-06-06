// Build a Nuxt 4 app on-device (client Vite build + Nitro server build) and run
// the built server. The full programmatic DEV server (Vite middleware + HMR)
// needs @nuxt/cli's createDevServer; the production build's Nitro output
// (`.output/server/index.mjs`) is self-contained and simpler to serve, and it's
// exactly what Nitro tells you to run ("node .output/server/index.mjs").

// Vue's `esm-bundler` build references compile-time feature flags that the BUNDLER
// is expected to define. Nitro externalizes Vue (loaded from node_modules at
// runtime), so those flags are never substituted → "__VUE_OPTIONS_API__ is not
// defined" during SSR. Define them globally before any Vue code runs. (This is
// what a Node deployment of the build would set too.)
globalThis.__VUE_OPTIONS_API__ ??= true;
globalThis.__VUE_PROD_DEVTOOLS__ ??= false;
globalThis.__VUE_PROD_HYDRATION_MISMATCH_DETAILS__ ??= false;

(async () => {
  // Keep the worker alive through the (long) build. The runtime exits a spawned
  // entry once it looks idle (no active handles), but the engine's VFS is
  // SYNCHRONOUS, so Nuxt's await-heavy build does its I/O without ever holding a
  // libuv-style handle, and the watcher would reap it mid-build. An interval is an
  // active handle; left running on success so the server keeps serving, cleared
  // on failure so the worker can exit.
  // Keep the worker alive across the (long) build. The engine's VFS is SYNCHRONOUS,
  // so Nuxt's await-heavy build does its I/O without holding a libuv-style handle —
  // a refed interval is the active handle that bridges the gaps the idle watcher
  // would otherwise reap. Cleared on failure so the worker can exit.
  const keepAlive = setInterval(() => {}, 1 << 30);
  try {
    // loadNuxt/buildNuxt live in @nuxt/kit; `nuxt` re-exports some but not all
    // across versions, resolve each from whichever package provides it.
    const nuxtPkg = require("nuxt");
    const kit = require("@nuxt/kit");
    const loadNuxt = nuxtPkg.loadNuxt || kit.loadNuxt;
    const buildNuxt = nuxtPkg.buildNuxt || kit.buildNuxt;
    if (typeof buildNuxt !== "function") throw new Error("buildNuxt not found in `nuxt` or `@nuxt/kit`");

    // buildNuxt here produces `.output/server` (Nitro `node-server` preset).
    const nuxt = await loadNuxt({ cwd: "/app", dev: true, ready: true });
    await buildNuxt(nuxt);
    console.log("[nuxt] build complete → /app/.output/server, starting server…");

    // Run the built Nitro server. Its `index.mjs` creates an HTTP server and
    // listens on PORT; the engine mirrors that listen into the preview proxy.
    process.env.PORT = "3000";
    process.env.NITRO_PORT = "3000";
    process.env.HOST = "0.0.0.0";
    await import("/app/.output/server/index.mjs");
    console.log("[nuxt] Nitro server listening on :3000");
    // keepAlive stays running, this is a long-lived server.
  } catch (e) {
    // Print name + MESSAGE first (Firefox's e.stack omits the message), then the
    // stack and any nested cause, so the real failure isn't lost.
    const parts = [
      "[nuxt] boot failed:",
      e && (e.name || "Error") + ": " + (e && e.message),
      e && e.stack,
      e && e.cause ? "caused by: " + (e.cause.stack || e.cause.message || e.cause) : "",
    ];
    console.error(parts.filter(Boolean).join("\n"));
    clearInterval(keepAlive);
  }
})();

// Boot Nuxt 3's dev server programmatically via @nuxt/kit (loadNuxt + listen).
// Nuxt is the heaviest long-pole (Nitro + Vite + many native-ish deps); this
// harness surfaces exactly how far the boot gets today.
(async () => {
  try {
    const { loadNuxt, buildNuxt } = require("nuxt");
    const nuxt = await loadNuxt({ cwd: "/app", dev: true, ready: true });
    const { listen } = require("listhen");
    const { toNodeListener } = require("h3");
    await buildNuxt(nuxt);
    await listen(toNodeListener(nuxt.server.app), { port: 3000, showURL: false });
    console.log("[nuxt] listening on :3000");
  } catch (e) {
    console.error("[nuxt] boot failed: " + ((e && e.stack) || e));
  }
})();

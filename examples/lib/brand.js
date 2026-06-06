// Centralized branding for the FoundryNodeEngine examples gallery.
// =================================================================
// Every example page + the landing page reads from here, so the brand is
// defined ONCE. Change a value below and it updates across the whole gallery.
//
// (If a name's spelling/capitalization isn't exactly right, e.g. you want
// "Flowfoundy" instead of "FlowFoundry", edit it here and it's fixed everywhere.)
export const BRAND = {
  company: "AI Laboratories",
  companyShort: "AI LABS",
  owner: "Vasile Alecu",
  location: "United Kingdom",

  // The product this engine ships inside.
  product: "FlowFoundry",
  editions: ["FlowFoundry Hub", "FlowFoundry Local"],
  system: "Distributed Intelligence & Automation Management System",
  systemAbbr: "DIAMS",

  // The technology the examples actually demonstrate. (Display name spaced; the
  // API/class is still `FoundryNodeEngine` in code.)
  engine: "Foundry Node Engine",
  tagline: "Real Node.js, running entirely in the browser tab.",
  // Description sourced from the project README.
  blurb:
    "Foundry Node Engine is a browser-native Node.js runtime. It runs real Node.js code, " +
    "an in-browser npm install and a git client entirely inside a browser tab: an in-memory " +
    "virtual filesystem, a CJS/ESM engine with TypeScript/JSX transforms, real implementations " +
    "of Node's core modules (fs, http, crypto, stream, worker_threads, child_process, wasi and more), " +
    "SharedArrayBuffer-backed threading with real sub-processes and napi-rs WASM addons, an " +
    "on-device build toolchain (esbuild, Rollup, Lightning CSS), and a service-worker proxy for " +
    "live preview. Real framework dev servers and production builds run with no backend.",

  logo: "/resources/logo_dark_mode.png",
  year: 2026,
};

// Convenience strings built from the brand (kept here so pages stay declarative).
export const BRAND_TEXT = {
  // e.g. "FlowFoundry Hub · FlowFoundry Local"
  editions: BRAND.editions.join(" · "),
  // e.g. "Distributed Intelligence & Automation Management System (DIAMS)"
  systemFull: `${BRAND.system} (${BRAND.systemAbbr})`,
  // e.g. "© 2026 AI Laboratories, Vasile Alecu, United Kingdom"
  copyright: `© ${BRAND.year} ${BRAND.company}, ${BRAND.owner}, ${BRAND.location}`,
};

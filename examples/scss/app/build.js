// SCSS → CSS, compiled in the browser tab, a normal Node source file.
// =====================================================================
// `sass` is pure-JS dart-sass (no native libsass), so it runs through the
// FoundryNodeEngine script engine + VFS today (P14c). This server compiles
// /app/styles/main.scss on each request and serves a page styled by the result,
// proving real SCSS (variables, nesting, mixins, @use partials) works in-tab.
const http = require("http");
const fs = require("fs");
const path = require("path");
const sass = require("sass");

// A VFS importer so `@use './vars'` reads the partial the user authored from the
// VFS (the non-Node dart-sass build exposes compileString + custom importers —
// the file-reading compile() is Node-only; this is how Vite wires sass too).
const vfsImporter = {
  canonicalize(url) {
    const rel = url.replace(/^\.\//, "");
    for (const cand of ["_" + rel + ".scss", rel + ".scss", rel]) {
      const abs = path.resolve("/app/styles", cand);
      if (fs.existsSync(abs)) return new URL("file://" + abs);
    }
    return null;
  },
  load(canonicalUrl) {
    return { contents: fs.readFileSync(canonicalUrl.pathname, "utf8"), syntax: "scss" };
  },
};

function compile() {
  const src = fs.readFileSync("/app/styles/main.scss", "utf8");
  return sass.compileString(src, { importers: [vfsImporter] }).css;
}

// Brand text constants (text wordmark, PNG is unreachable from this served page).
const BRAND = { product: "FlowFoundry", systemAbbr: "DIAMS", company: "AI Laboratories" };

const PAGE =
  '<!doctype html>' +
  '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
  '<title>FlowFoundry · SCSS Demo</title>' +
  '<link rel="stylesheet" href="/styles.css">' +
  '</head><body>' +

  // Brand bar
  '<div class="brand-bar">' +
  '  <span class="wordmark">' + BRAND.product + '</span>' +
  '  <span class="diams">' + BRAND.systemAbbr + '</span>' +
  '  <span class="spacer"></span>' +
  '  <span class="meta">by ' + BRAND.company + '</span>' +
  '</div>' +

  '<div class="wrap">' +

  // Eyebrow + heading
  '  <div class="eyebrow">FoundryNodeEngine · dart-sass, pure-JS</div>' +
  '  <h1>Sass / <span class="grad">SCSS</span></h1>' +
  '  <p class="subtitle">' +
  '    <code>main.scss</code> is compiled by the <code>sass</code> npm package running through FoundryNodeEngine, ' +
  '    no backend, no Node binary, entirely in this browser tab. Variables, nesting, mixins, and ' +
  '    <code>@use</code> partials all work correctly.' +
  '  </p>' +

  // Badges (SCSS features)
  '  <div class="badges">' +
  '    <span class="badge">@use partials</span>' +
  '    <span class="badge">$variables</span>' +
  '    <span class="badge">nesting</span>' +
  '    <span class="badge">@mixin + @include</span>' +
  '    <span class="badge">arithmetic</span>' +
  '    <span class="badge">@if / @else</span>' +
  '  </div>' +

  // Feature cards
  '  <div class="feature-grid">' +
  '    <div class="feature-card"><div class="icon">🎨</div><h3>Variables</h3><p>Brand colours defined once in <code>_vars.scss</code>, used everywhere.</p></div>' +
  '    <div class="feature-card"><div class="icon">📐</div><h3>Nesting</h3><p>Selectors nest naturally, no repetition, full BEM-compatible structure.</p></div>' +
  '    <div class="feature-card"><div class="icon">🔧</div><h3>Mixins</h3><p><code>@mixin pill</code>, <code>card</code>, <code>grad-text</code> reduce boilerplate to one line.</p></div>' +
  '    <div class="feature-card"><div class="icon">📦</div><h3>@use Partials</h3><p>Dart-sass module system via <code>@use ./vars</code> with a custom VFS importer.</p></div>' +
  '  </div>' +

  // Source showcase
  '  <div class="source-card">' +
  '    <div class="source-head">main.scss, excerpt</div>' +
  '    <pre>' +
  '<span class="cm">// @use imports the vars partial</span>\n' +
  '<span class="kw">@use</span> <span class="str">\'./vars\'</span>;\n\n' +
  '<span class="kw">@mixin</span> <span class="fn">pill</span>($v-pad, $h-pad: $v-pad * 2) {\n' +
  '  <span class="kw">display</span>: inline-flex;\n' +
  '  <span class="kw">padding</span>: $v-pad $h-pad;\n' +
  '  <span class="kw">border-radius</span>: <span class="str">999px</span>;\n' +
  '}\n\n' +
  '<span class="kw">@mixin</span> <span class="fn">card</span>($extra-shadow: false) {\n' +
  '  <span class="kw">background</span>: vars.$panel;\n' +
  '  <span class="kw">border</span>: 1px solid vars.$stroke;\n' +
  '  <span class="kw">@if</span> $extra-shadow {\n' +
  '    <span class="kw">box-shadow</span>: 0 24px 60px -28px rgba(0,0,0,.85);\n' +
  '  }\n' +
  '}\n\n' +
  '<span class="fn">.feature-card</span> {\n' +
  '  <span class="kw">@include</span> <span class="fn">card</span>($extra-shadow: true);\n' +
  '  <span class="cm">// nesting: h3 scoped to .feature-card</span>\n' +
  '  <span class="fn">h3</span> { <span class="kw">color</span>: vars.$ink; }\n' +
  '  &:hover { <span class="kw">transform</span>: translateY(-2px); }\n' +
  '}' +
  '    </pre>' +
  '  </div>' +

  // Buttons demo
  '  <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:24px">' +
  '    <button class="btn">Primary gradient button</button>' +
  '    <button class="btn outline">Outline variant</button>' +
  '  </div>' +

  // Built-by note
  '  <div class="built-note">' +
  '    <span>Compiled by dart-sass · running on FoundryNodeEngine · on-device, zero backend</span>' +
  '    <span>' + BRAND.product + ' · ' + BRAND.company + '</span>' +
  '  </div>' +

  '</div>' + // .wrap
  '</body></html>';

http
  .createServer((req, res) => {
    if (req.url.startsWith("/styles.css")) {
      res.writeHead(200, { "content-type": "text/css" });
      return res.end(compile());
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(PAGE);
  })
  .listen(4500);

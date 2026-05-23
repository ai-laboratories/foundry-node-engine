// SCSS → CSS, compiled in the browser tab — a normal Node source file.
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

http
  .createServer((req, res) => {
    if (req.url.startsWith("/styles.css")) {
      res.writeHead(200, { "content-type": "text/css" });
      return res.end(compile());
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(
      '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css">' +
        '<div class="card"><h2>Compiled by dart-sass, in your browser tab</h2>' +
        '<p class="muted">This card\'s styles came from <code>main.scss</code> (variables + nesting + a mixin + a <code>@use</code> partial), compiled by the <code>sass</code> npm package running through FoundryNodeEngine.</p>' +
        '<button class="btn">A mixin-styled button</button></div>',
    );
  })
  .listen(4500);

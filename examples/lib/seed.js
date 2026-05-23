// Load a set of real files into a `{ vfsPath: text }` map for
// `FoundryNodeEngine.boot({ files })`.
//
// This is the pattern real apps (and AI vibe-coding) should use: keep your
// app's source in NORMAL files (server.js, index.html, main.js) and load them
// into the runtime. You never embed source as escaped strings inside the host
// page — so the nested-`<script>`/escaping gotchas simply don't exist.
//
//   const files = await loadFiles("./app/", { "/app/server.js": "server.js" });
//   const fp = await FoundryNodeEngine.boot({ files });
export async function loadFiles(base, mapping) {
  const out = {};
  for (const [vfsPath, url] of Object.entries(mapping)) {
    const res = await fetch(base + url);
    if (!res.ok) throw new Error(`loadFiles: ${base + url} → HTTP ${res.status}`);
    out[vfsPath] = await res.text();
  }
  return out;
}

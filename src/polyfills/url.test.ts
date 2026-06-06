/**
 * `url` parity tests. Focus on the file-URL helpers, whose exactness the ESM /
 * native-addon loaders depend on. The `pathToFileURL` cases pin the Chrome
 * regression: exsolve's `_normalizeBase` feeds virtual / colon-bearing ids in
 * as the resolution base, and `"file://" + id` reparses the colon as a port,
 * which V8/ada rejects with `Invalid URL` (Gecko was laxer, so it only broke
 * in Chrome). Building via `.pathname` keeps the host empty.
 */
import { describe, it, expect } from "vitest";
import { pathToFileURL, fileURLToPath } from "@/polyfills/url";

describe("pathToFileURL", () => {
  it("converts absolute POSIX paths with an empty host", () => {
    expect(pathToFileURL("/app/node_modules/nuxt/dist/app/nuxt.js").href).toBe(
      "file:///app/node_modules/nuxt/dist/app/nuxt.js",
    );
    expect(pathToFileURL("/app/dir/").href).toBe("file:///app/dir/");
  });

  it("matches Node's encoding for spaces, fragments, queries and unicode", () => {
    expect(pathToFileURL("/app/a b/c.js").href).toBe("file:///app/a%20b/c.js");
    expect(pathToFileURL("/app/a#b/c?.js").href).toBe("file:///app/a%23b/c%3F.js");
    expect(pathToFileURL("/app/ünïcödé/x.js").href).toBe("file:///app/%C3%BCn%C3%AFc%C3%B6d%C3%A9/x.js");
  });

  it("does not throw on colon-bearing virtual ids (the Chrome regression)", () => {
    // Real importers exsolve normalises during a Nuxt SSR build.
    for (const id of [
      "virtual:nuxt:%2Fapp%2F.nuxt%2Ffetch.mjs",
      "virtual:nuxt:%2Fapp%2F.nuxt%2Ffetch.mjs/",
      "rollup:runtime/foo",
      "\0virtual:nuxt:foo",
    ]) {
      const u = pathToFileURL(id);
      expect(u.protocol).toBe("file:");
      expect(u.host).toBe(""); // never reparsed as host:port
    }
  });

  it("round-trips real paths through fileURLToPath", () => {
    for (const p of ["/app/x.js", "/app/a b/c.js", "/app/a#b/c?.js", "/app/dir/"]) {
      expect(fileURLToPath(pathToFileURL(p))).toBe(p);
    }
  });
});

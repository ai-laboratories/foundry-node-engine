/**
 * installer tests (P11d) — `install()` over a FAKE npm registry (packuments +
 * real .tgz tarballs built with packTarball). Proves: transitive resolution,
 * hoisting to the top-level node_modules, version-conflict nesting, package.json
 * write-back, and that the engine's resolver then `require()`s it all correctly.
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";
import { PackageInstaller } from "@/packages/installer";
import { packTarball } from "@/packages/archive-extractor";
import type { ShellContext } from "@/shell/shell-types";

const enc = (s: string) => new TextEncoder().encode(s);
const REG = "https://registry.test";

// Define a registry from { "name@version": { deps, index } } specs.
function defineRegistry(specs: Record<string, { deps?: Record<string, string>; optionalDeps?: Record<string, string>; index: string }>): typeof fetch {
  // Group versions per name + build packuments and tarball bytes.
  const byName: Record<string, Record<string, { deps?: Record<string, string>; optionalDeps?: Record<string, string> }>> = {};
  const tarballs: Record<string, Uint8Array> = {};
  for (const [key, spec] of Object.entries(specs)) {
    const at = key.lastIndexOf("@");
    const name = key.slice(0, at);
    const version = key.slice(at + 1);
    (byName[name] ??= {})[version] = { deps: spec.deps, optionalDeps: spec.optionalDeps };
    const tarballUrl = `${REG}/${name}/-/${name.replace("/", "-")}-${version}.tgz`;
    tarballs[tarballUrl] = packTarball([
      { path: "package/package.json", bytes: enc(JSON.stringify({ name, version, main: "index.js", dependencies: spec.deps ?? {} })) },
      { path: "package/index.js", bytes: enc(spec.index) },
    ]);
  }
  const packuments: Record<string, unknown> = {};
  for (const [name, versions] of Object.entries(byName)) {
    const vNums = Object.keys(versions).sort();
    packuments[`${REG}/${name}`] = {
      name,
      "dist-tags": { latest: vNums[vNums.length - 1] },
      versions: Object.fromEntries(
        Object.entries(versions).map(([v, info]) => [
          v,
          { name, version: v, dependencies: info.deps ?? {}, optionalDependencies: info.optionalDeps ?? {}, dist: { tarball: `${REG}/${name}/-/${name.replace("/", "-")}-${v}.tgz` } },
        ]),
      ),
    };
  }
  return (async (url: string | URL) => {
    // The client URL-encodes a scoped name's slash (`@s/p` → `@s%2Fp`); our
    // registry keys on the plain path, so decode it back before lookup.
    const key = String(url).replace(/%2[Ff]/g, "/");
    if (key in tarballs) return new Response(tarballs[key] as BodyInit, { status: 200 });
    if (key in packuments) return new Response(JSON.stringify(packuments[key]), { status: 200 });
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
}

function ctxFor(vol: MemoryVolume): ShellContext {
  return { vol } as unknown as ShellContext;
}

describe("install() — transitive resolution + hoist + conflict-nesting", () => {
  it("installs a tree and the engine can require it", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync(
      "/app/package.json",
      JSON.stringify({ name: "myapp", version: "1.0.0", dependencies: { alpha: "^1.0.0", beta: "^1.0.0" } }),
    );

    const fetchImpl = defineRegistry({
      "alpha@1.0.0": { deps: { shared: "^1.0.0" }, index: "module.exports = require('shared').name + '-alpha';" },
      "beta@1.0.0": { deps: { shared: "^2.0.0" }, index: "module.exports = require('shared').name + '-beta';" },
      "shared@1.5.0": { index: "module.exports = { name: 'shared1' };" },
      "shared@2.1.0": { index: "module.exports = { name: 'shared2' };" },
    });

    const installer = new PackageInstaller({ registry: REG, fetchImpl });
    const logs: string[] = [];
    await installer.install({ cwd: "/app", packages: [], dev: false, global: false, ctx: ctxFor(vol), onLog: (l) => logs.push(l) });

    // alpha + beta + shared@1 hoisted to the top level; shared@2 nested under beta.
    expect(JSON.parse(vol.readFileSync("/app/node_modules/shared/package.json", "utf8")).version).toBe("1.5.0");
    expect(JSON.parse(vol.readFileSync("/app/node_modules/beta/node_modules/shared/package.json", "utf8")).version).toBe("2.1.0");

    // The engine's resolver wires the right shared version to each consumer.
    const engine = new ScriptEngine(vol, { cwd: "/app" });
    vol.writeFileSync("/app/main.js", "module.exports = { a: require('alpha'), b: require('beta') };");
    expect(engine.runFile("/app/main.js")).toEqual({ a: "shared1-alpha", b: "shared2-beta" });
    expect(logs.some((l) => l.startsWith("added "))).toBe(true);
  });

  it("installs the wasm32-wasi optional binding but skips native platform builds", async () => {
    // Native-addon packages (oxc-parser, @node-rs/*) publish per-platform builds
    // as optionalDependencies. The engine runs only the wasm32-wasi one.
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/package.json", JSON.stringify({ name: "myapp", version: "1.0.0", dependencies: { addon: "^1.0.0" } }));

    const fetchImpl = defineRegistry({
      "addon@1.0.0": {
        optionalDeps: {
          "@addon/binding-wasm32-wasi": "^1.0.0",
          "@addon/binding-linux-x64-gnu": "^1.0.0",
          "@addon/binding-darwin-arm64": "^1.0.0",
        },
        index: "module.exports = require('@addon/binding-wasm32-wasi');",
      },
      "@addon/binding-wasm32-wasi@1.0.0": { index: "module.exports = 'wasm-binding';" },
      // (the native builds exist in the registry but must NOT be fetched/installed)
      "@addon/binding-linux-x64-gnu@1.0.0": { index: "module.exports = 'NATIVE-should-not-load';" },
      "@addon/binding-darwin-arm64@1.0.0": { index: "module.exports = 'NATIVE-should-not-load';" },
    });

    const installer = new PackageInstaller({ registry: REG, fetchImpl });
    await installer.install({ cwd: "/app", packages: [], dev: false, global: false, ctx: ctxFor(vol), onLog: () => {} });

    expect(vol.existsSync("/app/node_modules/@addon/binding-wasm32-wasi")).toBe(true);
    expect(vol.existsSync("/app/node_modules/@addon/binding-linux-x64-gnu")).toBe(false);
    expect(vol.existsSync("/app/node_modules/@addon/binding-darwin-arm64")).toBe(false);
    const engine = new ScriptEngine(vol, { cwd: "/app" });
    vol.writeFileSync("/app/main.js", "module.exports = require('addon');");
    expect(engine.runFile("/app/main.js")).toBe("wasm-binding");
  });

  it("resolves npm-alias deps (`npm:realpkg@range`) into the alias directory", async () => {
    // The pattern cliui/yargs use — e.g. "wrap-ansi-cjs": "npm:wrap-ansi@^7.0.0".
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync(
      "/app/package.json",
      JSON.stringify({ name: "myapp", version: "1.0.0", dependencies: { host: "^1.0.0" } }),
    );

    const fetchImpl = defineRegistry({
      "host@1.0.0": { deps: { "wrap-ansi-cjs": "npm:wrap-ansi@^7.0.0" }, index: "module.exports = require('wrap-ansi-cjs');" },
      "wrap-ansi@7.0.1": { index: "module.exports = 'wrap-ansi-v7';" },
    });

    const installer = new PackageInstaller({ registry: REG, fetchImpl });
    await installer.install({ cwd: "/app", packages: [], dev: false, global: false, ctx: ctxFor(vol), onLog: () => {} });

    // wrap-ansi's files land in the ALIAS directory, with wrap-ansi's version.
    expect(JSON.parse(vol.readFileSync("/app/node_modules/wrap-ansi-cjs/package.json", "utf8")).version).toBe("7.0.1");
    // …and require() of the alias resolves to the real package.
    const engine = new ScriptEngine(vol, { cwd: "/app" });
    vol.writeFileSync("/app/main.js", "module.exports = require('host');");
    expect(engine.runFile("/app/main.js")).toBe("wrap-ansi-v7");
  });

  it("explicit install writes the dependency into package.json", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/package.json", JSON.stringify({ name: "myapp", version: "1.0.0" }));
    const fetchImpl = defineRegistry({ "lodash@4.17.21": { index: "module.exports = { VERSION: '4.17.21' };" } });

    const installer = new PackageInstaller({ registry: REG, fetchImpl });
    await installer.install({ cwd: "/app", packages: ["lodash"], dev: false, global: false, ctx: ctxFor(vol), onLog: () => {} });

    const pkg = JSON.parse(vol.readFileSync("/app/package.json", "utf8"));
    expect(pkg.dependencies.lodash).toBe("^4.17.21"); // latest tag → ^version
    expect(JSON.parse(vol.readFileSync("/app/node_modules/lodash/package.json", "utf8")).version).toBe("4.17.21");
  });

  it("--save-dev writes to devDependencies; install respects a pinned range", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/package.json", JSON.stringify({ name: "myapp", version: "1.0.0" }));
    const fetchImpl = defineRegistry({
      "typescript@5.4.0": { index: "module.exports = '5.4.0';" },
      "typescript@5.5.0": { index: "module.exports = '5.5.0';" },
    });
    const installer = new PackageInstaller({ registry: REG, fetchImpl });
    await installer.install({ cwd: "/app", packages: ["typescript@5.4.0"], dev: true, global: false, ctx: ctxFor(vol), onLog: () => {} });

    const pkg = JSON.parse(vol.readFileSync("/app/package.json", "utf8"));
    expect(pkg.devDependencies.typescript).toBe("^5.4.0");
    expect(JSON.parse(vol.readFileSync("/app/node_modules/typescript/package.json", "utf8")).version).toBe("5.4.0");
  });
});

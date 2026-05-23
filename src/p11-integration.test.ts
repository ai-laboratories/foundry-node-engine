/**
 * P11 integration — `npm install` through the engine's shell.
 * ===========================================================
 *
 * The engine wires the P11 installer onto the shell's installer seam, so the
 * `npm`/`pnpm`/`yarn` front-ends (P10) now actually install. This drives the
 * whole stack: shell front-end → installer seam → registry/semver/tarball →
 * VFS → the engine's `require()` resolves the installed package.
 */
import { describe, it, expect } from "vitest";
import { MemoryVolume } from "@/memory-volume";
import { ScriptEngine } from "@/script-engine";
import { packTarball } from "@/packages/archive-extractor";

const enc = (s: string) => new TextEncoder().encode(s);
const REG = "https://registry.test";

// Minimal fake registry: one package `cowsay-ish` with a dependency.
function fakeRegistry(): typeof fetch {
  const tar = (name: string, version: string, deps: Record<string, string>, index: string) =>
    packTarball([
      { path: "package/package.json", bytes: enc(JSON.stringify({ name, version, main: "index.js", dependencies: deps })) },
      { path: "package/index.js", bytes: enc(index) },
    ]);
  const tarballs: Record<string, Uint8Array> = {
    [`${REG}/say/-/say-1.0.0.tgz`]: tar("say", "1.0.0", { punct: "^1.0.0" }, "module.exports = (m) => require('punct').bang(m);"),
    [`${REG}/punct/-/punct-1.2.0.tgz`]: tar("punct", "1.2.0", {}, "module.exports = { bang: (m) => m + '!' };"),
  };
  const packuments: Record<string, unknown> = {
    [`${REG}/say`]: { name: "say", "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { name: "say", version: "1.0.0", dependencies: { punct: "^1.0.0" }, dist: { tarball: `${REG}/say/-/say-1.0.0.tgz` } } } },
    [`${REG}/punct`]: { name: "punct", "dist-tags": { latest: "1.2.0" }, versions: { "1.2.0": { name: "punct", version: "1.2.0", dependencies: {}, dist: { tarball: `${REG}/punct/-/punct-1.2.0.tgz` } } } },
  };
  return (async (url: string | URL) => {
    const k = String(url);
    if (k in tarballs) return new Response(tarballs[k] as BodyInit, { status: 200 });
    if (k in packuments) return new Response(JSON.stringify(packuments[k]), { status: 200 });
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
}

describe("npm install through the engine shell", () => {
  it("installs a package + its dep, then require() works", async () => {
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/package.json", JSON.stringify({ name: "demo", version: "1.0.0" }));

    const engine = new ScriptEngine(vol, { cwd: "/app", fetchImpl: fakeRegistry(), registry: REG });
    // The engine filled the seam P10 left open.
    expect(engine.getShellDeps().installer).toBeDefined();

    const r = await engine.getShell().exec("npm install say");
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("say@1.0.0");

    // package.json updated + both packages on disk.
    expect(JSON.parse(vol.readFileSync("/app/package.json", "utf8")).dependencies.say).toBe("^1.0.0");
    expect(vol.existsSync("/app/node_modules/say/index.js")).toBe(true);
    expect(vol.existsSync("/app/node_modules/punct/index.js")).toBe(true);

    // The installed package (and its transitive dep) resolve through require().
    vol.writeFileSync("/app/main.js", "module.exports = require('say')('hi');");
    expect(engine.runFile("/app/main.js")).toBe("hi!");
  });

  it("install with no installer wired still fails loud (sanity: seam contract)", async () => {
    // A bare Shell (not via the engine) has no installer → loud failure (P10).
    const { Shell } = await import("@/shell/shell");
    const { packageManagers } = await import("@/shell/commands/pkg");
    const vol = new MemoryVolume();
    vol.mkdirSync("/app", { recursive: true });
    vol.writeFileSync("/app/package.json", "{}");
    const sh = new Shell(vol, { cwd: "/app" });
    sh.registerCommands(packageManagers({}));
    const r = await sh.exec("npm install say");
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("installer not available");
  });
});

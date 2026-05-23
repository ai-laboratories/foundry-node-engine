/**
 * sdk/foundry-node-engine (P14) — the public SDK façade, headless.
 * =======================================================
 *
 * Covers boot (file seeding, the loud SAB guard), fs access, in-engine `run`
 * starting an http server that `request()` reaches, `install` over a fake
 * registry, snapshot/restore, save/load persistence, createTerminal, and
 * setPreviewScript. The spawned-process path (real worker) is exercised in
 * foundry-node-engine-e2e.test.ts.
 */
import { describe, it, expect } from "vitest";
import { FoundryNodeEngine } from "@/sdk/foundry-node-engine";
import { MemorySnapshotStore } from "@/sdk/persistence";
import { packTarball } from "@/packages/archive-extractor";
import { collectStream } from "@/helpers/web-stream";

const enc = (s: string) => new TextEncoder().encode(s);
const REG = "https://registry.test";

// One-package fake registry (left-pad), served as packument + .tgz.
function fakeRegistry(): typeof fetch {
  const tarball = packTarball([
    { path: "package/package.json", bytes: enc(JSON.stringify({ name: "left-pad", version: "1.0.0", main: "index.js" })) },
    { path: "package/index.js", bytes: enc("module.exports = (s, n) => String(s).padStart(n);") },
  ]);
  const tgz = `${REG}/left-pad/-/left-pad-1.0.0.tgz`;
  const pack = { name: "left-pad", "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { name: "left-pad", version: "1.0.0", dependencies: {}, dist: { tarball: tgz } } } };
  return (async (url: string | URL) => {
    const k = String(url);
    if (k === tgz) return new Response(tarball as BodyInit, { status: 200 });
    if (k === `${REG}/left-pad`) return new Response(JSON.stringify(pack), { status: 200 });
    return new Response("nf", { status: 404 });
  }) as unknown as typeof fetch;
}

describe("FoundryNodeEngine.boot", () => {
  it("seeds files into the VFS and exposes them via fs", async () => {
    const fp = await FoundryNodeEngine.boot({ files: { "/app/a.txt": "alpha", "/app/sub/b.js": "module.exports = 1;" } });
    expect(fp.fs.readFileSync("/app/a.txt", "utf8")).toBe("alpha");
    expect(fp.vol.existsSync("/app/sub/b.js")).toBe(true);
  });

  it("throws a loud SAB guard error when the document is not cross-origin isolated", async () => {
    const g = globalThis as { crossOriginIsolated?: boolean };
    const prev = g.crossOriginIsolated;
    g.crossOriginIsolated = false; // simulate a non-isolated browser document
    try {
      await expect(FoundryNodeEngine.boot()).rejects.toThrow(/cross-origin isolated|SharedArrayBuffer/);
    } finally {
      if (prev === undefined) delete g.crossOriginIsolated;
      else g.crossOriginIsolated = prev;
    }
  });
});

describe("FoundryNodeEngine runtime", () => {
  it("runs an http server in-engine and request() reaches it + injects nothing into non-HTML", async () => {
    const fp = await FoundryNodeEngine.boot({
      files: {
        "/app/server.js": `require('http').createServer((req, res) => {
           res.writeHead(200, { 'content-type': 'application/json' });
           res.end(JSON.stringify({ ok: true, path: req.url }));
         }).listen(3000);`,
      },
    });
    fp.run("/app/server.js");
    expect(fp.port()).toBe(3000);
    expect(fp.ports()).toContain(3000);
    const res = await fp.request(3000, { path: "/hello" });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(new TextDecoder().decode(await collectStream(res.body)))).toEqual({ ok: true, path: "/hello" });
  });

  it("installs a package over the registry, then a script can require it", async () => {
    const fp = await FoundryNodeEngine.boot({
      files: { "/app/package.json": JSON.stringify({ name: "app", version: "1.0.0", dependencies: {} }) },
      registry: REG,
      fetchImpl: fakeRegistry(),
    });
    const r = await fp.install(["left-pad"]);
    expect(r.exitCode).toBe(0);
    expect(fp.vol.existsSync("/app/node_modules/left-pad/index.js")).toBe(true);
    // The engine then resolves it.
    fp.vol.writeFileSync("/app/use.js", `const lp = require('left-pad'); require('fs').writeFileSync('/app/out.txt', lp('5', 4));`);
    fp.run("/app/use.js");
    expect(fp.vol.readFileSync("/app/out.txt", "utf8")).toBe("   5");
  });

  it("snapshot/restore round-trips the workspace (node_modules excluded)", async () => {
    const fp = await FoundryNodeEngine.boot({ files: { "/app/keep.txt": "v1", "/app/node_modules/x/i.js": "1" } });
    const snap = fp.snapshot();
    expect(snap.entries.some((e) => e.path.startsWith("/app/node_modules"))).toBe(false); // excluded
    fp.fs.writeFileSync("/app/keep.txt", "v2-edited");
    fp.restore(snap);
    expect(fp.fs.readFileSync("/app/keep.txt", "utf8")).toBe("v1");
  });

  it("save/load persists + restores a workspace via the snapshot store", async () => {
    const store = new MemorySnapshotStore();
    const fp = await FoundryNodeEngine.boot({ files: { "/app/data.txt": "original" }, snapshotStore: store });
    await fp.save("ws1");
    fp.fs.writeFileSync("/app/data.txt", "changed");
    expect(await fp.load("ws1")).toBe(true);
    expect(fp.fs.readFileSync("/app/data.txt", "utf8")).toBe("original");
    expect(await fp.load("does-not-exist")).toBe(false);
  });

  it("createTerminal returns an independent shell session over the same volume", async () => {
    const fp = await FoundryNodeEngine.boot({ files: { "/app/poem.txt": "one\ntwo\n" } });
    const term = fp.createTerminal();
    let out = "";
    term.onData((d) => (out += d));
    term.write("cat poem.txt\r");
    await new Promise((r) => setTimeout(r, 0));
    expect(out).toContain("one\r\ntwo");
  });

  it("emits 'output' for engine stdout", async () => {
    const fp = await FoundryNodeEngine.boot({ files: { "/app/log.js": `console.log('hi from engine');` } });
    const lines: string[] = [];
    fp.on("output", (t) => lines.push(t as string));
    fp.run("/app/log.js");
    expect(lines.join("")).toContain("hi from engine");
  });

  it("setPreviewScript swaps the injected client + spawn without a factory is loud", async () => {
    const fp = await FoundryNodeEngine.boot();
    fp.setPreviewScript("<script>/*custom*/</script>");
    expect(() => fp.spawn("node", ["x.js"])).toThrow(/engineWorkerFactory/);
  });
});

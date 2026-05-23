/**
 * FoundryNodeEngine SDK end-to-end smoke (P14) — the headline parity proof.
 * ==================================================================
 *
 * Exercises the whole runtime through the public SDK, the way the Studio
 * Workbench will: boot → write a file → spawn a real `node` sub-process (on a
 * worker, over the shared VFS) → `npm install` over a fake registry → start an
 * http server in the runtime engine → `request()` it through the preview proxy →
 * `snapshot()` → mutate → `restore()`. Plus a napi-conformance touch is covered
 * separately in p14-napi-argon2.test.ts.
 *
 * The engine-worker is esbuild-bundled (the test-time equivalent of the
 * production worker chunk), the same pattern the ProcessManager/napi suites use.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { FoundryNodeEngine } from "@/sdk/foundry-node-engine";
import { createInlineWorker } from "@/threading/inline-worker";
import { packTarball } from "@/packages/archive-extractor";
import { collectStream } from "@/helpers/web-stream";
import type { EngineWorkerFactory } from "@/threading/process-manager";

const enc = (s: string) => new TextEncoder().encode(s);
const REG = "https://registry.test";

function fakeRegistry(): typeof fetch {
  const tarball = packTarball([
    { path: "package/package.json", bytes: enc(JSON.stringify({ name: "tiny-http-msg", version: "1.0.0", main: "index.js" })) },
    { path: "package/index.js", bytes: enc("module.exports = 'served via installed pkg';") },
  ]);
  const tgz = `${REG}/tiny-http-msg/-/tiny-http-msg-1.0.0.tgz`;
  const pack = { name: "tiny-http-msg", "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { name: "tiny-http-msg", version: "1.0.0", dependencies: {}, dist: { tarball: tgz } } } };
  return (async (url: string | URL) => {
    const k = String(url);
    if (k === tgz) return new Response(tarball as BodyInit, { status: 200 });
    if (k === `${REG}/tiny-http-msg`) return new Response(JSON.stringify(pack), { status: 200 });
    return new Response("nf", { status: 404 });
  }) as unknown as typeof fetch;
}

let engineWorkerSource = "";
beforeAll(() => {
  const entry = fileURLToPath(new URL("../threading/engine-worker.ts", import.meta.url));
  engineWorkerSource = buildSync({
    entryPoints: [entry],
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "es2022",
    external: ["esbuild-wasm"],
    write: false,
  }).outputFiles[0].text;
});

describe("FoundryNodeEngine full lifecycle (boot → spawn → install → serve → request → snapshot)", () => {
  it("runs the whole pipeline through the public SDK", async () => {
    const factory: EngineWorkerFactory = () => createInlineWorker(engineWorkerSource);
    const fp = await FoundryNodeEngine.boot({
      files: { "/app/package.json": JSON.stringify({ name: "app", version: "1.0.0", dependencies: {} }) },
      engineWorkerFactory: factory,
      registry: REG,
      fetchImpl: fakeRegistry(),
    });

    // 1. write a file via the SDK fs.
    fp.fs.writeFileSync("/app/gen.js", `require('fs').writeFileSync('/app/spawned.txt', 'from spawned node ' + (6 * 7));`);

    // 2. spawn a real `node` sub-process (worker + shared VFS) that writes a file.
    const proc = fp.spawn("node", ["gen.js"]);
    expect(await proc.completion).toBe(0);
    expect(fp.vol.readFileSync("/app/spawned.txt", "utf8")).toBe("from spawned node 42");

    // 3. npm install over the fake registry.
    const inst = await fp.install(["tiny-http-msg"]);
    expect(inst.exitCode).toBe(0);
    expect(fp.vol.existsSync("/app/node_modules/tiny-http-msg/index.js")).toBe(true);

    // 4. start an http server (in the runtime engine) that uses the installed pkg.
    fp.fs.writeFileSync(
      "/app/server.js",
      `const http = require('http');
       const msg = require('tiny-http-msg');
       http.createServer((req, res) => { res.writeHead(200, {'content-type':'text/html'}); res.end('<h1>' + msg + ' @ ' + req.url + '</h1>'); }).listen(8080);`,
    );
    let readyPort = 0;
    fp.on("server-ready", (p) => (readyPort = p as number));
    fp.run("/app/server.js");
    expect(readyPort).toBe(8080);
    expect(fp.port()).toBe(8080);

    // 5. request it through the preview proxy (HTML gets the client script injected).
    const res = await fp.request(8080, { path: "/home" });
    expect(res.statusCode).toBe(200);
    const html = new TextDecoder().decode(await collectStream(res.body));
    expect(html).toContain("served via installed pkg @ /home");
    expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin"); // embeddable
    expect(html).toContain("<script"); // preview client injected into HTML

    // 6. snapshot (node_modules excluded), mutate, restore.
    const snap = fp.snapshot();
    expect(snap.entries.some((e) => e.path === "/app/server.js")).toBe(true);
    expect(snap.entries.some((e) => e.path.startsWith("/app/node_modules"))).toBe(false);
    fp.fs.writeFileSync("/app/server.js", "// wiped");
    fp.restore(snap);
    expect(fp.fs.readFileSync("/app/server.js", "utf8")).toContain("createServer");

    fp.dispose();
  });
});

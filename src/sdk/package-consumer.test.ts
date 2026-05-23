/**
 * Package-consumer conformance (live) — use FoundryNodeEngine THE WAY AN
 * EXTERNAL PROJECT WOULD: import the package specifier, not the `@/` source.
 * =========================================================================
 *
 * Unlike the other suites (which import `@/...` source for unit coverage), this
 * test imports from **`"foundry-node-engine"`** — which Node/vitest self-resolve
 * through the package's `exports` map to the **built `dist/index.js` + `.d.ts`**.
 * So it proves the published artifact a consumer actually installs is correct:
 *
 *   1. the public API surface is present (boot class + core building blocks +
 *      integration helpers),
 *   2. the built bundle runs end-to-end: boot → `npm install three` (real npm,
 *      in-browser installer) → build a Scene + PerspectiveCamera + Mesh → serve
 *      an HTML app → `request()` it through the preview proxy.
 *
 * REQUIRES the package to be built (`pnpm build`; the `prepare` hook builds it
 * on install) and NETWORK (registry.npmjs.org) — a deliberate live test, the
 * package-level counterpart to `three-app.test.ts`.
 */
import { describe, it, expect } from "vitest";
import * as pkg from "foundry-node-engine";
import { FoundryNodeEngine, MemoryVolume, ScriptEngine, Shell, studioHeaderRules, canUseSyncChannel, collectStream } from "foundry-node-engine";

describe("foundry-node-engine package — public API surface (built dist)", () => {
  it("exposes the documented public exports", () => {
    // The SDK entry + core building blocks a consumer relies on.
    expect(typeof FoundryNodeEngine).toBe("function");
    expect(typeof FoundryNodeEngine.boot).toBe("function");
    expect(typeof MemoryVolume).toBe("function");
    expect(typeof ScriptEngine).toBe("function");
    expect(typeof Shell).toBe("function");
    // Integration helpers (host wiring).
    expect(typeof studioHeaderRules).toBe("function");
    expect(typeof canUseSyncChannel).toBe("function");
    // A spot-check that the barrel is broad (not a stub): many named exports.
    expect(Object.keys(pkg).length).toBeGreaterThan(40);
    expect(pkg).toHaveProperty("RequestProxy");
    expect(pkg).toHaveProperty("PackageInstaller");
    expect(pkg).toHaveProperty("GitRepo");
    expect(pkg).toHaveProperty("TerminalSession");
  });
});

describe("foundry-node-engine package — three.js install + scene + preview (live npm, via the package entry)", () => {
  it("npm install three → build a Scene + camera → preview, all through FoundryNodeEngine.boot()", async () => {
    const fp = await FoundryNodeEngine.boot({
      files: { "/app/package.json": JSON.stringify({ name: "three-pkg-demo", version: "1.0.0", dependencies: {} }) },
    });

    // 1) Install the REAL three.js through the package's in-browser installer.
    const inst = await fp.install(["three"]);
    expect(inst.exitCode).toBe(0);
    expect(fp.vol.existsSync("/app/node_modules/three/build/three.cjs")).toBe(true);

    // 2) Build + run a real 3D scene using the installed package.
    fp.fs.writeFileSync(
      "/app/scene.js",
      `const THREE = require('three');
       const scene = new THREE.Scene();
       const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000);
       camera.position.set(0, 1, 7);
       const cube = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial({ color: 0x3366ff }));
       cube.name = 'package-cube';
       scene.add(cube);
       scene.add(new THREE.DirectionalLight(0xffffff, 1));
       cube.rotation.y = Math.PI / 4;
       cube.updateMatrixWorld(true);
       require('fs').writeFileSync('/app/scene.json', JSON.stringify({
         revision: THREE.REVISION,
         children: scene.children.length,
         cubeFound: scene.getObjectByName('package-cube') ? scene.getObjectByName('package-cube').type : null,
         boxVerts: cube.geometry.attributes.position.count,
         camFar: camera.far,
         camIsCamera: camera.isCamera === true,
       }));`,
    );
    fp.run("/app/scene.js");

    const scene = JSON.parse(fp.vol.readFileSync("/app/scene.json", "utf8") as string);
    expect(Number(scene.revision)).toBeGreaterThan(150);
    expect(scene.children).toBe(2); // cube + light
    expect(scene.cubeFound).toBe("Mesh");
    expect(scene.boxVerts).toBe(24);
    expect(scene.camFar).toBe(2000);
    expect(scene.camIsCamera).toBe(true);

    // 3) Serve the app + preview it through the proxy (the public request() API).
    fp.fs.writeFileSync(
      "/app/server.js",
      `const http = require('http');
       const page = '<!doctype html><html><head><title>pkg · three.js</title></head>' +
         '<body><canvas id="c"></canvas>' +
         '<script type="module">import * as THREE from "/node_modules/three/build/three.module.js";' +
         'const r=new THREE.WebGLRenderer({canvas:document.getElementById("c")});' +
         'const s=new THREE.Scene();const cam=new THREE.PerspectiveCamera(60,2,0.1,2000);cam.position.z=7;' +
         'const m=new THREE.Mesh(new THREE.BoxGeometry(2,2,2),new THREE.MeshStandardMaterial());s.add(m);' +
         '(function loop(){requestAnimationFrame(loop);m.rotation.y+=0.01;r.render(s,cam);})();' +
         '</script></body></html>';
       http.createServer((_, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(page); }).listen(4321);`,
    );
    fp.run("/app/server.js");
    expect(fp.port()).toBe(4321);

    const res = await fp.request(4321, { path: "/" });
    const html = new TextDecoder().decode(await collectStream(res.body));
    expect(res.statusCode).toBe(200);
    expect(html).toContain('<canvas id="c">');
    expect(html).toContain("WebGLRenderer");
    expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");

    fp.dispose();
  }, 90_000);
});

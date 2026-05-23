/**
 * three.js in FoundryNodeEngine (P14, live) — install a REAL heavy npm package through
 * the in-browser installer, build a 3D scene with it, and preview a web app.
 * =========================================================================
 *
 * This is an integration test that hits the real npm registry: it boots a
 * FoundryNodeEngine runtime, runs `npm install three` through FoundryNodeEngine's OWN
 * in-browser installer (fetch + tarball extract into the VFS — NOT the host's
 * node_modules), then:
 *
 *   1. `require('three')` inside the runtime + builds a Scene + PerspectiveCamera
 *      + a Mesh (BoxGeometry/MeshBasicMaterial) + a light, and asserts the live
 *      scene graph (children, geometry vertex count, camera fov/position) — i.e.
 *      the real three.js executes in the browser-Node engine.
 *   2. serves an HTML page that mounts the three.js app and requests it through
 *      the preview proxy — asserting the preview pipeline (HTML + injected client
 *      + embeddable CORP). Actual WebGL rendering happens only in a real browser;
 *      headless we prove the runtime + preview path end-to-end.
 *
 * NETWORK: needs registry.npmjs.org. It is a deliberate live test (the user
 * builds + tests against real packages), separate from the hermetic e2e smoke.
 */
import { describe, it, expect } from "vitest";
import { FoundryNodeEngine } from "@/sdk/foundry-node-engine";
import { collectStream } from "@/helpers/web-stream";

describe("three.js installed + run through FoundryNodeEngine (live npm)", () => {
  it("npm install three → build a Scene + camera → preview the app", async () => {
    const fp = await FoundryNodeEngine.boot({
      files: { "/app/package.json": JSON.stringify({ name: "three-demo", version: "1.0.0", dependencies: {} }) },
    });

    // 1) Install the REAL three.js through FoundryNodeEngine's in-browser installer.
    const inst = await fp.install(["three"]);
    expect(inst.exitCode).toBe(0);
    expect(fp.vol.existsSync("/app/node_modules/three/build/three.cjs")).toBe(true);

    // 2) A scene-builder that requires the installed three.js and reports the
    //    live scene graph back through the VFS.
    fp.fs.writeFileSync(
      "/app/scene.js",
      `const THREE = require('three');
       const fs = require('fs');

       const scene = new THREE.Scene();

       const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000);
       camera.position.set(0, 0, 5);
       camera.lookAt(0, 0, 0);

       const geometry = new THREE.BoxGeometry(1, 1, 1);
       const material = new THREE.MeshBasicMaterial({ color: 0x00ff00 });
       const cube = new THREE.Mesh(geometry, material);
       cube.name = 'hero-cube';
       scene.add(cube);
       scene.add(new THREE.AmbientLight(0xffffff, 0.8));

       // Advance one "frame" of animation so it's a real running scene.
       cube.rotation.x += 0.01;
       cube.rotation.y += 0.02;
       cube.updateMatrixWorld(true);

       fs.writeFileSync('/app/scene.json', JSON.stringify({
         revision: THREE.REVISION,
         sceneType: scene.type,
         children: scene.children.length,
         cubeType: cube.type,
         cubeIsMesh: cube.isMesh === true,
         cubeName: scene.getObjectByName('hero-cube') ? 'found' : 'missing',
         boxVertices: geometry.attributes.position.count,
         cameraIsCamera: camera.isCamera === true,
         cameraFov: camera.fov,
         cameraZ: camera.position.z,
         worldMatrixElements: cube.matrixWorld.elements.length,
       }));`,
    );
    fp.run("/app/scene.js");

    const scene = JSON.parse(fp.vol.readFileSync("/app/scene.json", "utf8") as string);
    process.stdout.write(`\n  three.js install: ${inst.stdout.trim()}\n  live scene: ${JSON.stringify(scene)}\n`);
    expect(Number(scene.revision)).toBeGreaterThan(150); // a real three build
    expect(scene.sceneType).toBe("Scene");
    expect(scene.children).toBe(2); // cube + light
    expect(scene.cubeType).toBe("Mesh");
    expect(scene.cubeIsMesh).toBe(true);
    expect(scene.cubeName).toBe("found");
    expect(scene.boxVertices).toBe(24); // a BoxGeometry has 24 position verts
    expect(scene.cameraIsCamera).toBe(true);
    expect(scene.cameraFov).toBe(75);
    expect(scene.cameraZ).toBe(5);
    expect(scene.worldMatrixElements).toBe(16); // a 4×4 world matrix

    // 3) Serve the app's HTML page + preview it through the proxy.
    fp.fs.writeFileSync(
      "/app/server.js",
      `const http = require('http');
       const page = '<!doctype html><html><head><title>FoundryNodeEngine · three.js</title></head>' +
         '<body><canvas id="webgl"></canvas>' +
         '<script type="module">' +
         "import * as THREE from '/node_modules/three/build/three.module.js';" +
         'const s=new THREE.Scene();const c=new THREE.PerspectiveCamera(75,2,0.1,1000);' +
         'const r=new THREE.WebGLRenderer({canvas:document.getElementById("webgl")});' +
         'const cube=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshNormalMaterial());' +
         's.add(cube);c.position.z=3;' +
         '(function loop(){requestAnimationFrame(loop);cube.rotation.x+=0.01;cube.rotation.y+=0.01;r.render(s,c);})();' +
         '</script></body></html>';
       http.createServer((req, res) => {
         res.writeHead(200, { 'content-type': 'text/html' });
         res.end(page);
       }).listen(5173);`,
    );
    fp.run("/app/server.js");
    expect(fp.port()).toBe(5173);

    const res = await fp.request(5173, { path: "/" });
    const html = new TextDecoder().decode(await collectStream(res.body));
    expect(res.statusCode).toBe(200);
    expect(html).toContain("<canvas id=\"webgl\">"); // the three.js mount point
    expect(html).toContain("WebGLRenderer"); // the app's render code is served
    expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin"); // embeddable in the preview iframe
    expect(html).toContain("<script"); // FoundryNodeEngine injected its preview client

    fp.dispose();
  }, 90_000);
});

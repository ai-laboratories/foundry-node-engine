// Interactive WebGL app — a normal ES module. app/server.js serves it as
// /main.js. Drag to orbit, scroll to zoom. Self-contained orbit controls (no
// extra deps / import-map needed) so it stays a single clean file.
import * as THREE from "/node_modules/three/build/three.module.js";

const canvas = document.getElementById("c");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0e16);

const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 100);

// A hero mesh + reference grid + axes so the orbit is easy to read.
const cube = new THREE.Mesh(new THREE.BoxGeometry(1.6, 1.6, 1.6), new THREE.MeshNormalMaterial());
scene.add(cube);
const knot = new THREE.Mesh(new THREE.TorusKnotGeometry(0.5, 0.16, 120, 16), new THREE.MeshNormalMaterial());
knot.position.set(2.4, 0, 0);
scene.add(knot);
scene.add(new THREE.GridHelper(12, 12, 0x335577, 0x223344));
scene.add(new THREE.AxesHelper(2));

// ---- minimal orbit controls (drag = rotate, wheel = zoom) ------------------
const target = new THREE.Vector3(0, 0, 0);
let radius = 6, theta = 0.6, phi = 1.1; // spherical camera position
let autoSpin = true;
let dragging = false;
let lastX = 0, lastY = 0;

function applyCamera() {
  phi = Math.max(0.15, Math.min(Math.PI - 0.15, phi)); // clamp pitch
  radius = Math.max(2.5, Math.min(20, radius)); // clamp zoom
  camera.position.set(
    target.x + radius * Math.sin(phi) * Math.sin(theta),
    target.y + radius * Math.cos(phi),
    target.z + radius * Math.sin(phi) * Math.cos(theta),
  );
  camera.lookAt(target);
}

canvas.style.touchAction = "none";
canvas.style.cursor = "grab";
canvas.addEventListener("pointerdown", (e) => {
  dragging = true; autoSpin = false; lastX = e.clientX; lastY = e.clientY;
  canvas.setPointerCapture(e.pointerId); canvas.style.cursor = "grabbing";
});
canvas.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  theta -= (e.clientX - lastX) * 0.01;
  phi -= (e.clientY - lastY) * 0.01;
  lastX = e.clientX; lastY = e.clientY;
});
const endDrag = () => { dragging = false; canvas.style.cursor = "grab"; };
canvas.addEventListener("pointerup", endDrag);
canvas.addEventListener("pointercancel", endDrag);
canvas.addEventListener("wheel", (e) => { e.preventDefault(); radius += e.deltaY * 0.005; }, { passive: false });
addEventListener("resize", () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
});

(function loop() {
  requestAnimationFrame(loop);
  if (autoSpin) theta += 0.003; // gentle idle orbit until you grab it
  cube.rotation.x += 0.01;
  cube.rotation.y += 0.013;
  knot.rotation.y -= 0.02;
  applyCamera();
  renderer.render(scene, camera);
})();

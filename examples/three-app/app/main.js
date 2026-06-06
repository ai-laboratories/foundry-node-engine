// FlowFoundry · FoundryNodeEngine, three.js GPU demo
// On-brand: teal/indigo/violet palette, particle field + hero geometry,
// OrbitControls, gradient space background, branded HTML overlay.
import * as THREE from "/node_modules/three/build/three.module.js";

/* ── renderer ──────────────────────────────────────────────────────────── */
const canvas = document.getElementById("c");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;

/* ── scene ─────────────────────────────────────────────────────────────── */
const scene = new THREE.Scene();

// Deep-space gradient background via a large sphere painted with a custom shader
const bgGeo = new THREE.SphereGeometry(80, 32, 16);
const bgMat = new THREE.ShaderMaterial({
  side: THREE.BackSide,
  uniforms: { uTime: { value: 0 } },
  vertexShader: `
    varying vec3 vPos;
    void main() { vPos = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }
  `,
  fragmentShader: `
    varying vec3 vPos;
    uniform float uTime;
    void main() {
      float t = (vPos.y + 80.) / 160.;
      vec3 a = vec3(0.024, 0.027, 0.051);   // #060711 (bg-0 tone)
      vec3 b = vec3(0.008, 0.016, 0.043);   // deep indigo
      vec3 c = vec3(0.039, 0.035, 0.071);   // violet hint
      vec3 col = mix(mix(a, b, t), c, smoothstep(.4,1.,t));
      // faint nebula glow
      col += .032 * vec3(.37,.92,.83) * smoothstep(.8,1.,t);           // teal top
      col += .028 * vec3(.51,.55,.97) * smoothstep(.35,.65.,abs(t-.5)); // indigo mid
      gl_FragColor = vec4(col, 1.);
    }
  `,
});
scene.add(new THREE.Mesh(bgGeo, bgMat));

/* ── camera ────────────────────────────────────────────────────────────── */
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 200);

/* ── lights ─────────────────────────────────────────────────────────────── */
scene.add(new THREE.AmbientLight(0xffffff, 0.18));

const tealLight   = new THREE.PointLight(0x5eead4, 3.5, 28);
tealLight.position.set(-4, 3, 2);
scene.add(tealLight);

const indigoLight = new THREE.PointLight(0x818cf8, 3.0, 28);
indigoLight.position.set(4, -2, 3);
scene.add(indigoLight);

const violetLight = new THREE.PointLight(0xc084fc, 2.0, 22);
violetLight.position.set(0, 5, -5);
scene.add(violetLight);

/* ── palette materials ───────────────────────────────────────────────── */
const mkMat = (color, emissive = 0x000000, rough = 0.2, metal = 0.85) =>
  new THREE.MeshStandardMaterial({ color, emissive, emissiveIntensity: 0.55, roughness: rough, metalness: metal });

const matTeal   = mkMat(0x5eead4, 0x0d4a45);
const matIndigo = mkMat(0x818cf8, 0x1a1a5e);
const matViolet = mkMat(0xc084fc, 0x2d0d4a);
const matGlass  = new THREE.MeshPhysicalMaterial({
  color: 0xffffff, transmission: 0.92, roughness: 0.08, metalness: 0.05,
  thickness: 1.2, transparent: true, opacity: 0.88,
  envMapIntensity: 1.6,
});

/* ── hero geometry: icosahedron ──────────────────────────────────────── */
const heroGeo = new THREE.IcosahedronGeometry(1.4, 1);  // detail=1 → faceted low-poly
const hero = new THREE.Mesh(heroGeo, matTeal);
scene.add(hero);

// wireframe overlay
const wfMat = new THREE.MeshBasicMaterial({ color: 0x5eead4, wireframe: true, transparent: true, opacity: 0.22 });
const heroWf = new THREE.Mesh(heroGeo, wfMat);
hero.add(heroWf);

/* ── orbiting satellite shapes ────────────────────────────────────────── */
const orbit1 = new THREE.Object3D();
scene.add(orbit1);
const sat1 = new THREE.Mesh(new THREE.OctahedronGeometry(0.42, 0), matIndigo);
sat1.position.set(2.8, 0, 0);
orbit1.add(sat1);

const orbit2 = new THREE.Object3D();
orbit2.rotation.x = Math.PI / 2.8;
scene.add(orbit2);
const sat2 = new THREE.Mesh(new THREE.TetrahedronGeometry(0.32, 0), matViolet);
sat2.position.set(-2.5, 0, 0);
orbit2.add(sat2);

const orbit3 = new THREE.Object3D();
orbit3.rotation.z = Math.PI / 3;
scene.add(orbit3);
const sat3 = new THREE.Mesh(new THREE.DodecahedronGeometry(0.28, 0), matGlass);
sat3.position.set(0, 2.2, 0);
orbit3.add(sat3);

/* ── particle / star field ───────────────────────────────────────────── */
const PARTICLE_COUNT = 2200;
const pPositions = new Float32Array(PARTICLE_COUNT * 3);
const pColors    = new Float32Array(PARTICLE_COUNT * 3);

// Brand palette: teal / indigo / violet
const palette = [
  new THREE.Color(0x5eead4),
  new THREE.Color(0x818cf8),
  new THREE.Color(0xc084fc),
  new THREE.Color(0xe9eef7),
];

for (let i = 0; i < PARTICLE_COUNT; i++) {
  // distribute in a sphere shell (exclude center)
  const r     = 5 + Math.random() * 55;
  const theta = Math.random() * Math.PI * 2;
  const phi   = Math.acos(2 * Math.random() - 1);
  pPositions[i * 3]     = r * Math.sin(phi) * Math.cos(theta);
  pPositions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta);
  pPositions[i * 3 + 2] = r * Math.cos(phi);

  const c = palette[Math.floor(Math.random() * palette.length)];
  pColors[i * 3]     = c.r;
  pColors[i * 3 + 1] = c.g;
  pColors[i * 3 + 2] = c.b;
}
const pGeo = new THREE.BufferGeometry();
pGeo.setAttribute("position", new THREE.BufferAttribute(pPositions, 3));
pGeo.setAttribute("color",    new THREE.BufferAttribute(pColors,    3));
const pMat = new THREE.PointsMaterial({
  size: 0.18, vertexColors: true, sizeAttenuation: true,
  transparent: true, opacity: 0.72,
});
scene.add(new THREE.Points(pGeo, pMat));

/* ── orbital rings ────────────────────────────────────────────────────── */
const mkRing = (r, color, tilt = 0, tiltAxis = "x") => {
  const geo = new THREE.TorusGeometry(r, 0.018, 6, 96);
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.28 });
  const mesh = new THREE.Mesh(geo, mat);
  if (tiltAxis === "x") mesh.rotation.x = tilt;
  else mesh.rotation.z = tilt;
  return mesh;
};
scene.add(mkRing(2.8, 0x5eead4, Math.PI / 2.8));
scene.add(mkRing(2.5, 0x818cf8, -Math.PI / 2.8, "z"));
scene.add(mkRing(2.2, 0xc084fc, Math.PI / 5));

/* ── minimal orbit controls ───────────────────────────────────────────── */
const target = new THREE.Vector3(0, 0, 0);
let radius = 7.5, theta = 0.5, phi = 1.25;
let autoSpin = true, dragging = false, lastX = 0, lastY = 0;

function applyCamera() {
  phi    = Math.max(0.15, Math.min(Math.PI - 0.15, phi));
  radius = Math.max(3,    Math.min(30, radius));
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
  theta -= (e.clientX - lastX) * 0.008;
  phi   -= (e.clientY - lastY) * 0.008;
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

/* ── render loop ──────────────────────────────────────────────────────── */
let t = 0;
(function loop() {
  requestAnimationFrame(loop);
  t += 0.016;

  bgMat.uniforms.uTime.value = t;

  if (autoSpin) theta += 0.0025;

  // hero: slow pulse scale + rotation
  hero.rotation.x = t * 0.22;
  hero.rotation.y = t * 0.31;
  const pulse = 1 + 0.04 * Math.sin(t * 1.4);
  hero.scale.setScalar(pulse);

  // satellites orbiting
  orbit1.rotation.y = t * 0.55;
  orbit2.rotation.x += 0.007;
  orbit3.rotation.z = t * 0.35;
  sat1.rotation.x = t * 1.1;
  sat2.rotation.y = t * 1.4;
  sat3.rotation.z = t * 0.9;

  // light animation: slow swell
  tealLight.intensity   = 3.5 + 1.2 * Math.sin(t * 0.7);
  indigoLight.intensity = 3.0 + 1.0 * Math.cos(t * 0.5);
  violetLight.intensity = 2.0 + 0.8 * Math.sin(t * 0.9 + 1.2);

  applyCamera();
  renderer.render(scene, camera);
})();

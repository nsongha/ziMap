import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { buildCity } from './city.js';
import * as FX from './fx.js';
import { RADIUS, easeInOutCubic, clamp01 } from './util.js';
import { createHUD } from './hud/hud.js';
import { PLACES } from './hud/mock.js';
import './hud/hud.css';

const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;

const scene = new THREE.Scene();
const FOG = new THREE.Color(0.012, 0.03, 0.07);
scene.background = FOG;
const camera = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 5, 20000);
camera.position.set(0, 5200, 1400);

const U = {
  uTime: { value: 0 },
  uR: { value: RADIUS },
  uFogColor: { value: FOG },
  uFogDensity: { value: 0.00024 },
  uReveal: { value: 0 },
  uScan: { value: -100 },
};

// ---------------------------------------------------------------- post
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
// safety net: one NaN pixel gets smeared across half the screen by the bloom blur
composer.addPass(new ShaderPass({
  uniforms: { tDiffuse: { value: null } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv;
    void main(){ vec4 c = texture2D(tDiffuse, vUv); if (any(isnan(c)) || any(isinf(c))) c = vec4(0.0); gl_FragColor = vec4(min(c.rgb, vec3(24.0)), 1.0); }`,
}));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.75, 0.45, 0.32);
composer.addPass(bloom);
composer.addPass(new OutputPass());
const lens = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uRes: { value: new THREE.Vector2(innerWidth, innerHeight) }, uGlitch: { value: 0 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform float uTime; uniform vec2 uRes; uniform float uGlitch; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453); }
    void main(){
      vec2 uv = vUv;
      float band = step(0.985 - uGlitch * 0.2, h(vec2(floor(uv.y * 40.0), floor(uTime * 12.0))));
      uv.x += band * uGlitch * 0.03 * (h(vec2(uTime)) - 0.5);
      vec2 c = uv - 0.5; float r = length(c);
      float ca = 0.006 * r + uGlitch * 0.01;
      vec3 col = vec3(texture2D(tDiffuse, uv + c * ca).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - c * ca).b);
      col *= 0.95 + 0.05 * sin(uv.y * uRes.y * 1.4 + uTime * 8.0);
      col *= smoothstep(1.05, 0.3, r * 1.2);
      col += (h(uv * uRes + fract(uTime)) - 0.5) * 0.035;
      gl_FragColor = vec4(col, 1.0);
    }`,
});
composer.addPass(lens);

// ---------------------------------------------------------------- controls
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.target.set(0, 180, 0);
controls.minDistance = 220;
controls.maxDistance = 4200;
controls.maxPolarAngle = 1.42;
controls.autoRotateSpeed = 0.35;
controls.enabled = false;

// ---------------------------------------------------------------- world
const hud = createHUD();
hud.boot();

const city = await fetch('/city.json').then((r) => r.json());
const world = buildCity(city, U);
scene.add(world.group);
scene.add(FX.buildSky(U));
const spire = FX.buildSpire(U);
scene.add(spire.group);
const route = FX.buildRoute(world.roads, U);
scene.add(route.group);
scene.add(FX.buildArcs(world.towers, U));
const craft = FX.buildCraft(U);
scene.add(craft.group);
scene.add(FX.buildMotes(U));
const lights = FX.buildSearchlights(world.towers, U);
scene.add(lights.group);
const pins = FX.buildPins(PLACES, U);
scene.add(pins.group);

// ---------------------------------------------------------------- camera director
let mode = 'intro';
let introT0 = null;
const fly = { active: false, t0: 0, dur: 2.2, fromPos: new THREE.Vector3(), toPos: new THREE.Vector3(), fromTgt: new THREE.Vector3(), toTgt: new THREE.Vector3() };
const INTRO_FROM = new THREE.Vector3(0, 5200, 1400), INTRO_TO = new THREE.Vector3(1250, 680, 1450);

function flyTo(pos, tgt, dur = 2.4) {
  Object.assign(fly, { active: true, t0: clock.elapsedTime, dur });
  fly.fromPos.copy(camera.position); fly.toPos.copy(pos);
  fly.fromTgt.copy(controls.target); fly.toTgt.copy(tgt);
  controls.autoRotate = false;
  hud.glitch();
}
const api = {
  setMode(m) {
    if (m === mode) return;
    if (m === 'orbit') {
      mode = 'orbit';
      flyTo(new THREE.Vector3(1100, 720, 1300), new THREE.Vector3(0, 180, 0));
    } else if (m === 'chase') {
      mode = 'chase';
      controls.enabled = false;
      hud.glitch();
    }
    hud.setMode(mode);
  },
  focusPlace(id) {
    const p = pins.pins.find((x) => x.place.id === id);
    if (!p) return;
    mode = 'orbit';
    hud.setMode(mode);
    const a = p.anchor;
    const dir = new THREE.Vector3(a.x, 0, a.z).normalize();
    if (dir.lengthSq() === 0) dir.set(1, 0, 1).normalize();
    flyTo(new THREE.Vector3(a.x + dir.x * 420 + 180, 360, a.z + dir.z * 420 + 180), new THREE.Vector3(a.x, 60, a.z));
  },
  home() { api.setMode('orbit'); flyTo(new THREE.Vector3(1250, 680, 1450), new THREE.Vector3(0, 180, 0)); },
  optimize() { U.uScan.value = 0; scanT0 = clock.elapsedTime; hud.glitch(0.6); },
};
hud.attach(api, { stats: world.stats, roads: world.roads, route, pins, craft, camera, controls });

// ---------------------------------------------------------------- loop
const clock = new THREE.Clock();
let scanT0 = 0;
const tmpPos = new THREE.Vector3(), tmpLook = new THREE.Vector3(), curLook = new THREE.Vector3(0, 180, 0);
let thumbT = 0;

function frame() {
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;
  U.uTime.value = t;
  lens.uniforms.uTime.value = t;
  lens.uniforms.uGlitch.value = hud.glitchLevel(dt);

  // scan wave, re-fires every 11 s
  const st = t - scanT0;
  U.uScan.value = st * 320 - 50;
  if (st > 11) scanT0 = t;

  // the city "grows" outward from the spire once boot finishes (independent of camera mode)
  if (introT0 === null && hud.booted()) introT0 = t;
  U.uReveal.value = introT0 === null ? 0 : (RADIUS + 400) * easeInOutCubic(clamp01((t - introT0 - 0.8) / 5.5));

  if (mode === 'intro') {
    const k = introT0 === null ? 0 : (t - introT0) / 7.5;
    const e = easeInOutCubic(clamp01(k));
    camera.position.lerpVectors(INTRO_FROM, INTRO_TO, e);
    camera.position.y = THREE.MathUtils.lerp(INTRO_FROM.y, INTRO_TO.y, Math.pow(e, 0.8));
    curLook.set(0, 180 * e, 0);
    camera.lookAt(curLook);
    if (k >= 1) {
      mode = 'orbit';
      controls.enabled = true;
      controls.autoRotate = true;
      hud.setMode(mode);
    }
  } else if (mode === 'chase') {
    const s = route.state;
    tmpPos.copy(s.pos).addScaledVector(s.dir, -190); tmpPos.y = 95;
    tmpLook.copy(s.pos).addScaledVector(s.dir, 160); tmpLook.y = 25;
    const a = 1 - Math.exp(-dt * 2.5);
    camera.position.lerp(tmpPos, a);
    curLook.lerp(tmpLook, a);
    camera.lookAt(curLook);
    controls.target.copy(curLook);
  } else if (fly.active) {
    const k = clamp01((t - fly.t0) / fly.dur), e = easeInOutCubic(k);
    camera.position.lerpVectors(fly.fromPos, fly.toPos, e);
    camera.position.y += Math.sin(k * Math.PI) * 250;
    controls.target.lerpVectors(fly.fromTgt, fly.toTgt, e);
    camera.lookAt(controls.target);
    if (k >= 1) { fly.active = false; controls.enabled = true; controls.autoRotate = true; }
  } else {
    controls.update();
  }

  spire.update(t);
  route.update(t);
  craft.update(t);
  lights.update(t);
  pins.update(t);

  composer.render();

  thumbT += dt;
  const doThumbs = thumbT > 0.35;
  if (doThumbs) thumbT = 0;
  hud.update(t, dt, { canvas: renderer.domElement, doThumbs, mode });
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
  lens.uniforms.uRes.value.set(innerWidth, innerHeight);
  hud.resize();
});

if (import.meta.env.DEV) window.__dbg = { THREE, scene, camera, controls, U, renderer, bloom, lens, composer };

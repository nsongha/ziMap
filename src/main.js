import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { buildCity } from './city.js';
import * as FX from './fx.js';
import { buildSignals } from './signals.js';
import { buildTraffic } from './traffic.js';
import { RADIUS, VS_UV, easeInOutCubic, clamp01 } from './util.js';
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
// near-black with a hint of deep blue: distance fades INTO darkness, not into haze
const FOG = new THREE.Color(0.0022, 0.0038, 0.0085);
scene.background = FOG;
const camera = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 5, 20000);
// intro: straight down from high above, easing into the home orbit view
const INTRO_FROM = new THREE.Vector3(0, 5200, 1400), HOME_POS = new THREE.Vector3(1250, 680, 1450);
const HOME_TARGET = new THREE.Vector3(0, 180, 0);
camera.position.copy(INTRO_FROM);

const U = {
  uTime: { value: 0 },
  uR: { value: RADIUS },
  uFogColor: { value: FOG },
  uFogDensity: { value: 0.00028 },
  uReveal: { value: 0 },
  uScan: { value: -100 },
};

// ---------------------------------------------------------------- post
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
// safety net: one NaN pixel gets smeared across half the screen by the bloom blur
composer.addPass(new ShaderPass({
  uniforms: { tDiffuse: { value: null } },
  vertexShader: VS_UV,
  fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv;
    void main(){ vec4 c = texture2D(tDiffuse, vUv); if (any(isnan(c)) || any(isinf(c))) c = vec4(0.0); gl_FragColor = vec4(min(c.rgb, vec3(24.0)), 1.0); }`,
}));
// high threshold: only HDR focal elements (> ~1.0 linear luminance) bloom
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.9, 0.5, 0.92);
composer.addPass(bloom);
composer.addPass(new OutputPass());
const lens = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uRes: { value: new THREE.Vector2(innerWidth, innerHeight) }, uGlitch: { value: 0 } },
  vertexShader: VS_UV,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform float uTime; uniform vec2 uRes; uniform float uGlitch; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453); }
    void main(){
      vec2 uv = vUv;
      float band = step(0.985 - uGlitch * 0.2, h(vec2(floor(uv.y * 40.0), floor(uTime * 12.0))));
      uv.x += band * uGlitch * 0.03 * (h(vec2(uTime)) - 0.5);
      vec2 c = uv - 0.5; float r = length(c);
      float ca = 0.003 * r + uGlitch * 0.01;
      vec3 col = vec3(texture2D(tDiffuse, uv + c * ca).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - c * ca).b);
      // tone curve: crush the blacks, then a gentle S-curve for contrast (no pow: stays NaN-safe)
      col = clamp((col - 0.02) / 0.98, 0.0, 1.0);
      col = mix(col, col * col * (3.0 - 2.0 * col), 0.45);
      // split tone: teal/cyan shadows, warm amber highlights, a touch more saturation
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col *= mix(vec3(0.9, 1.0, 1.07), vec3(1.06, 1.0, 0.92), smoothstep(0.2, 0.85, l));
      col = max(mix(vec3(l), col, 1.12), 0.0);
      col *= 0.975 + 0.025 * sin(uv.y * uRes.y * 1.4 + uTime * 8.0);
      // strong, aspect-aware vignette
      float asp = uRes.x / uRes.y;
      float vr = length(c * vec2(asp, 1.0)) / (0.5 * length(vec2(asp, 1.0)));
      col *= 1.0 - smoothstep(0.38, 1.1, vr) * 0.8;
      col += (h(uv * uRes + fract(uTime)) - 0.5) * 0.02;
      gl_FragColor = vec4(col, 1.0);
    }`,
});
composer.addPass(lens);

// ---------------------------------------------------------------- controls
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.target.copy(HOME_TARGET);
controls.minDistance = 220;
controls.maxDistance = 4200;
controls.maxPolarAngle = 1.42;
controls.autoRotateSpeed = 0.35;
controls.enabled = false;

// ---------------------------------------------------------------- world
const hud = createHUD();
hud.boot();

// BASE_URL keeps this working when the build is served from a sub-path (e.g. GitHub Pages)
const city = await fetch(import.meta.env.BASE_URL + 'city.json').then((r) => {
  if (!r.ok) throw new Error(`city.json: HTTP ${r.status}`);
  return r.json();
});
const world = buildCity(city, U);
scene.add(world.group);
scene.add(FX.buildSky(U));
const spire = FX.buildSpire(U);
scene.add(spire.group);
const route = FX.buildRoute(world.roads, U);
scene.add(route.group);
const signals = buildSignals(city, route, U);
scene.add(signals.group);
const traffic = buildTraffic(city, signals, U);
traffic.setRoute(route);
scene.add(traffic.group);
scene.add(FX.buildArcs(world.towers, U));
const craft = FX.buildCraft(U);
scene.add(craft.group);
scene.add(FX.buildMotes(U));
const lights = FX.buildSearchlights(world.towers, U);
scene.add(lights.group);
scene.add(FX.buildRoofDetails(world.towers, U));
const pins = FX.buildPins(PLACES);
scene.add(pins.group);

// ---------------------------------------------------------------- camera director
let mode = 'intro';
// ?cam=chase starts in chase mode as soon as the boot sequence ends (handy for screenshots)
const START_CHASE = new URLSearchParams(location.search).get('cam') === 'chase';
let introT0 = null;
const clock = new THREE.Clock();
let scanT0 = 0; // start of the current radar scan wave
const fly = { active: false, t0: 0, dur: 2.2, fromPos: new THREE.Vector3(), toPos: new THREE.Vector3(), fromTgt: new THREE.Vector3(), toTgt: new THREE.Vector3() };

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
      flyTo(new THREE.Vector3(1100, 720, 1300), HOME_TARGET);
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
  home() { api.setMode('orbit'); flyTo(HOME_POS, HOME_TARGET); },
  /** restart the radar scan wave */
  optimize() { scanT0 = clock.elapsedTime; hud.glitch(0.6); },
};
hud.attach(api, { stats: world.stats, roads: world.roads, route, pins, craft, camera, controls, signals, traffic });

// ---------------------------------------------------------------- loop
const tmpPos = new THREE.Vector3(), tmpLook = new THREE.Vector3(), curLook = HOME_TARGET.clone();
// chase cam: smoothed heading + banking
const chaseDir = new THREE.Vector3(), chaseSide = new THREE.Vector3();
let chaseInit = false, chaseBank = 0;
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

  if (mode === 'intro' && START_CHASE && introT0 !== null) api.setMode('chase');

  if (mode === 'intro') {
    const k = introT0 === null ? 0 : (t - introT0) / 7.5;
    const e = easeInOutCubic(clamp01(k));
    camera.position.lerpVectors(INTRO_FROM, HOME_POS, e);
    camera.position.y = THREE.MathUtils.lerp(INTRO_FROM.y, HOME_POS.y, Math.pow(e, 0.8));
    curLook.set(0, HOME_TARGET.y * e, 0);
    camera.lookAt(curLook);
    if (k >= 1) {
      mode = 'orbit';
      controls.enabled = true;
      controls.autoRotate = true;
      hud.setMode(mode);
    }
  } else if (mode === 'chase') {
    // high and behind, slightly to the side, looking down the road ahead; banks into turns
    const s = route.state;
    if (!chaseInit || chaseDir.dot(s.dir) < -0.2) { chaseDir.copy(s.dir).setY(0).normalize(); chaseInit = true; }
    const prevX = chaseDir.x, prevZ = chaseDir.z;
    chaseDir.lerp(tmpLook.copy(s.dir).setY(0).normalize(), 1 - Math.exp(-dt * 1.6)).normalize();
    const turn = dt > 0 ? (prevX * chaseDir.z - prevZ * chaseDir.x) / dt : 0; // signed yaw rate (rad/s)
    chaseSide.set(-chaseDir.z, 0, chaseDir.x);
    tmpPos.copy(s.pos).addScaledVector(chaseDir, -260).addScaledVector(chaseSide, 45); tmpPos.y = 160;
    tmpLook.copy(s.pos).addScaledVector(chaseDir, 220); tmpLook.y = 0;
    const a = 1 - Math.exp(-dt * 2.2);
    camera.position.lerp(tmpPos, a);
    curLook.lerp(tmpLook, a);
    camera.lookAt(curLook);
    chaseBank += (THREE.MathUtils.clamp(-turn * 0.25, -0.08, 0.08) - chaseBank) * (1 - Math.exp(-dt * 2.0));
    camera.rotateZ(chaseBank);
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
  route.update(t, dt, camera);
  signals.update(t, dt, camera);
  traffic.update(t, dt, camera);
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

if (import.meta.env.DEV) window.__dbg = { THREE, scene, camera, controls, U, renderer, bloom, lens, composer, route, signals, traffic };

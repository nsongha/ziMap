// Vehicle hologram for the AUTONOMOUS VEHICLE panel (#carview). One small WebGLRenderer.
//
// The car is a procedural hypercar: a lofted body (cross-sections swept along the length,
// with fender bulges and cut wheel arches), a glass canopy patch over the cabin, lathed
// tyres, twin-spoke rims, brake discs with amber calipers, front/rear light bars.
//
// Look: dark additive hologram. Surfaces = faint fresnel rim + faint interior volume;
// form is carried by crisp feature lines (designed character lines + EdgesGeometry creases)
// drawn twice: visible lines bright, hidden lines (behind the depth pre-pass) dim. A
// horizontal scan plane sweeps up the body; the projection disc under the car carries
// rings, ticks, grid and a slow radar sweep. Gentle 3/4-view yaw drift + bob + flicker.
//
// API: const holo = createCarHolo(canvas); holo.render(t); holo.wheelScreen()
//   -> [{ id:'FL'|'FR'|'RL'|'RR', x, y, r, near }] in canvas CSS px (top-left origin)
import * as THREE from 'three';
import { cssSize, hudScale, timed } from './common.js';

const CYAN = new THREE.Color('#59d3ff');
const LINE = new THREE.Color('#86e4ff');
const ICE = new THREE.Color('#bff0ff');
const AMBER = new THREE.Color('#ffb44d');
const RED = new THREE.Color('#ff4a4a');

// ---------------------------------------------------------------- body profile (x = forward, metres)
//           rear                                                                            front
const PX = [-2.36, -2.28, -2.1, -1.8, -1.4, -1.0, -0.6, -0.2, 0.2, 0.6, 1.0, 1.4, 1.8, 2.1, 2.3, 2.4];
const PYB = [0.36, 0.27, 0.2, 0.17, 0.16, 0.15, 0.15, 0.15, 0.15, 0.15, 0.15, 0.16, 0.17, 0.19, 0.23, 0.3];
const PBELT = [0.8, 0.87, 0.9, 0.9, 0.88, 0.85, 0.81, 0.77, 0.74, 0.71, 0.68, 0.64, 0.6, 0.54, 0.46, 0.38];
const PTOP = [0.82, 0.91, 0.96, 0.99, 1.03, 1.09, 1.14, 1.15, 1.11, 1.02, 0.86, 0.66, 0.6, 0.55, 0.48, 0.39];
const PW = [0.74, 0.9, 0.96, 0.98, 0.97, 0.94, 0.93, 0.93, 0.93, 0.94, 0.96, 0.98, 0.96, 0.9, 0.78, 0.58];
const PWT = [0.62, 0.72, 0.74, 0.7, 0.64, 0.6, 0.58, 0.57, 0.58, 0.62, 0.7, 0.62, 0.6, 0.58, 0.55, 0.45];
const WHEELS = { FL: [1.42, -1], FR: [1.42, 1], RL: [-1.34, -1], RR: [-1.34, 1] }; // x, side (z sign; -z = left)
const WR = 0.35, ARCH = 0.43, TRACK = 0.84, CAB0 = -0.9, CAB1 = 1.1;

const G = (x, s) => Math.exp(-(x * x) / (2 * s * s));
function interp(T, x) {
  let i = 0;
  while (i < PX.length - 2 && x > PX[i + 1]) i++;
  const t = Math.min(1, Math.max(0, (x - PX[i]) / (PX[i + 1] - PX[i])));
  const p0 = T[Math.max(0, i - 1)], p1 = T[i], p2 = T[i + 1], p3 = T[Math.min(T.length - 1, i + 2)];
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}
function profile(x) {
  const fb = G(x - WHEELS.FL[0], 0.4), rb = G(x - WHEELS.RL[0], 0.45);
  return {
    yb: interp(PYB, x),
    belt: interp(PBELT, x) + 0.22 * fb + 0.1 * rb,
    top: interp(PTOP, x),
    w: interp(PW, x) + 0.035 * G(x - WHEELS.FL[0], 0.45) + 0.045 * G(x + 1.34, 0.5),
    wt: interp(PWT, x),
  };
}
/** arch height at x (or -Infinity outside the arches) */
function archY(x) {
  let y = -Infinity;
  for (const wx of [WHEELS.FL[0], WHEELS.RL[0]]) {
    const d = x - wx;
    if (Math.abs(d) < ARCH) y = Math.max(y, WR + Math.sqrt(ARCH * ARCH - d * d) * 0.98);
  }
  return y;
}

// half cross-section: 7 control points (z, y) -> M samples (Catmull-Rom); idx of key points
const SEG_N = [2, 2, 3, 3, 3, 2];
const M = SEG_N.reduce((a, b) => a + b, 0) + 1; // 16
const KEY = (() => { const k = [0]; let s = 0; for (const n of SEG_N) { s += n; k.push(s); } return k; })(); // [0,2,4,7,10,13,15]
const N = 2 * M - 2; // ring size
function halfSection(p) {
  const { yb, belt, top, w, wt } = p;
  const C = [
    [0, yb], [0.8 * w, yb], [w, yb + 0.3 * (belt - yb)], [0.985 * w, belt],
    [0.985 * w + (wt - 0.985 * w) * 0.7, belt + 0.55 * (top - belt)], [wt * 0.72, top - 0.012], [0, top],
  ];
  const out = [];
  for (let s = 0; s < 6; s++) {
    const p0 = C[Math.max(0, s - 1)], p1 = C[s], p2 = C[s + 1], p3 = C[Math.min(6, s + 2)];
    for (let j = 0; j < SEG_N[s]; j++) {
      const t = j / SEG_N[s], t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(C[6]);
  return out;
}

function buildBody() {
  // section stations: denser at the ends and around the arches
  const xs = [];
  for (let x = PX[0]; x <= PX[PX.length - 1] + 1e-6;) {
    xs.push(x);
    const nearArch = Math.min(Math.abs(x - WHEELS.FL[0]), Math.abs(x - WHEELS.RL[0])) < ARCH + 0.06;
    const nearEnd = x < PX[0] + 0.2 || x > PX[PX.length - 1] - 0.25;
    x += nearArch ? 0.022 : nearEnd ? 0.03 : 0.06;
  }
  if (xs[xs.length - 1] < PX[PX.length - 1] - 1e-4) xs.push(PX[PX.length - 1]);
  const S = xs.length;
  const pos = new Float32Array((S * N + 2) * 3);
  const ring = []; // ring[s][i] = [x,y,z]
  for (let s = 0; s < S; s++) {
    const x = xs[s], p = profile(x), h = halfSection(p), ay = archY(x), r = [];
    for (let i = 0; i < N; i++) {
      const j = i < M ? i : N - i, side = i < M ? 1 : -1;
      let [z, y] = h[j];
      // wheel arches: lift the outer lower skin onto the arch curve
      if (z > TRACK - 0.2 && y < ay) y = ay;
      r.push([x, y, z * side]);
    }
    ring.push(r);
    r.forEach((v, i) => pos.set(v, (s * N + i) * 3));
  }
  // end caps (fan to a slightly bulged centre)
  const c0 = ring[0].reduce((a, v) => [a[0] + v[0] / N, a[1] + v[1] / N, a[2] + v[2] / N], [0, 0, 0]);
  const c1 = ring[S - 1].reduce((a, v) => [a[0] + v[0] / N, a[1] + v[1] / N, a[2] + v[2] / N], [0, 0, 0]);
  c0[0] -= 0.02; c1[0] += 0.04;
  pos.set(c0, S * N * 3); pos.set(c1, (S * N + 1) * 3);
  const idx = [];
  for (let s = 0; s < S - 1; s++) for (let i = 0; i < N; i++) {
    const a = s * N + i, b = s * N + ((i + 1) % N), c = a + N, d = b + N;
    idx.push(a, c, b, b, c, d);
  }
  for (let i = 0; i < N; i++) {
    idx.push(S * N, i, (i + 1) % N);
    idx.push(S * N + 1, (S - 1) * N + ((i + 1) % N), (S - 1) * N + i);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();

  // glass canopy: the greenhouse patch (shoulder -> roof, both sides) over the cabin
  const gs = [];
  for (let s = 0; s < S; s++) if (xs[s] > CAB0 && xs[s] < CAB1) gs.push(s);
  const gi0 = KEY[3] + 1, gN = N - 2 * gi0 + 1; // ring indices gi0 .. N-gi0
  const gpos = new Float32Array(gs.length * gN * 3);
  gs.forEach((s, a) => {
    for (let j = 0; j < gN; j++) {
      const v = ring[s][gi0 + j];
      // push slightly outwards
      gpos.set([v[0], v[1] + 0.006, v[2] * 1.006], (a * gN + j) * 3);
    }
  });
  const gidx = [];
  for (let a = 0; a < gs.length - 1; a++) for (let j = 0; j < gN - 1; j++) {
    const p = a * gN + j, q = p + 1, r = p + gN, u = r + 1;
    gidx.push(p, r, q, q, r, u);
  }
  const glass = new THREE.BufferGeometry();
  glass.setAttribute('position', new THREE.BufferAttribute(gpos, 3));
  glass.setIndex(gidx);
  glass.computeVertexNormals();

  // ---- designed feature lines
  const L = [], Ldim = [];
  const seg = (arr, a, b) => arr.push(a[0], a[1], a[2], b[0], b[1], b[2]);
  const along = (arr, i, s0 = 0, s1 = S - 1) => { for (let s = s0; s < s1; s++) seg(arr, ring[s][i], ring[s + 1][i]); };
  const both = (j) => [j, N - j];
  for (const i of both(KEY[3])) along(L, i); // shoulder crease
  for (const i of both(KEY[2])) along(L, i); // sill / max width
  for (const i of both(KEY[1] + 1)) along(Ldim, i); // rocker
  along(Ldim, KEY[6]); // spine
  // canopy outline: DLO bottom both sides + windshield base + rear glass base + roof rails
  const g0 = gs[0], g1 = gs[gs.length - 1];
  for (const i of both(gi0)) along(L, i, g0, g1);
  for (const i of both(KEY[5])) along(L, i, g0, g1);
  for (let j = gi0; j < N - gi0; j++) { seg(L, ring[g0][j], ring[g0][j + 1]); seg(L, ring[g1][j], ring[g1][j + 1]); }
  // B-pillar split
  const gb = gs[Math.round(gs.length * 0.44)];
  for (const side of [1, -1]) for (let j = gi0; j < KEY[5]; j++) {
    const a = side > 0 ? j : N - j, b = side > 0 ? j + 1 : N - j - 1;
    seg(L, ring[gb][a], ring[gb][b]);
  }
  // side blade: a character line sweeping up from the door to the rear haunch
  for (const side of [1, -1]) {
    let prev = null;
    for (let s = 0; s < S; s++) {
      const x = xs[s];
      if (x < -1.0 || x > 0.95) continue;
      const f = (0.95 - x) / 1.95, fi = KEY[2] + 0.4 + f * (KEY[3] - KEY[2] - 0.5);
      const i0 = Math.floor(fi), t = fi - i0;
      const a = ring[s][side > 0 ? i0 : N - i0], b = ring[s][side > 0 ? i0 + 1 : N - i0 - 1];
      const p = [a[0], a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      p[2] *= 1.004;
      if (prev) seg(L, prev, p);
      prev = p;
    }
  }
  // sparse section rings (form lines)
  for (let s = 0; s < S; s += 9) for (let i = 0; i < N; i++) seg(Ldim, ring[s][i], ring[s][(i + 1) % N]);
  const lines = new THREE.BufferGeometry();
  lines.setAttribute('position', new THREE.Float32BufferAttribute(L, 3));
  const dimLines = new THREE.BufferGeometry();
  dimLines.setAttribute('position', new THREE.Float32BufferAttribute(Ldim, 3));
  // creases (arches, nose/tail caps) from the mesh itself
  const edges = new THREE.EdgesGeometry(geo, 32);

  // light bars follow the nose / tail sections
  // light bars hug the nose / tail in plan view (u = -1..1 across the width)
  const bar = (fn) => new THREE.CatmullRomCurve3(Array.from({ length: 25 }, (_, k) => fn(-1 + k / 12)));
  const front = bar((u) => new THREE.Vector3(2.445 - 0.19 * u ** 4, 0.37 - 0.03 * u * u, u * 0.72));
  const rear = bar((u) => new THREE.Vector3(-2.392 + 0.06 * u ** 4, 0.72, u * 0.66));
  return { geo, glass, lines, dimLines, edges, front, rear };
}

function buildWheel(side) {
  const grp = new THREE.Group();
  const spin = new THREE.Group();
  grp.add(spin);
  // tyre (lathe around the axle)
  const prof = [[0.262, -0.13], [0.315, -0.148], [0.343, -0.13], [0.352, -0.06], [0.352, 0.06], [0.343, 0.13], [0.315, 0.148], [0.262, 0.13]]
    .map(([r, y]) => new THREE.Vector2(r, y));
  const tyre = new THREE.LatheGeometry(prof, 48);
  tyre.rotateX(Math.PI / 2);
  const outZ = 0.1 * side; // outer face
  const L = [];
  const circle = (r, z, n = 64) => { for (let k = 0; k < n; k++) { const a = (k / n) * Math.PI * 2, b = ((k + 1) / n) * Math.PI * 2; L.push(Math.cos(a) * r, Math.sin(a) * r, z, Math.cos(b) * r, Math.sin(b) * r, z); } };
  circle(0.352, 0.06 * side); circle(0.352, -0.06 * side); circle(0.315, 0.148 * side, 48); circle(0.262, 0.13 * side, 48);
  // rim lip + barrel
  circle(0.25, outZ, 48); circle(0.07, outZ + 0.01 * side, 24);
  const Ls = [];
  // 5 twin spokes
  for (let i = 0; i < 5; i++) for (const o of [-0.085, 0.085]) {
    const a = (i / 5) * Math.PI * 2 + o * 0.7, a2 = (i / 5) * Math.PI * 2 + o * 1.45;
    const r0 = 0.075, r1 = 0.248;
    Ls.push(Math.cos(a) * r0, Math.sin(a) * r0, outZ, Math.cos(a2) * r1, Math.sin(a2) * r1, outZ - 0.012 * side);
  }
  // tread blocks (short radial ticks on the tread centre)
  for (let k = 0; k < 36; k++) {
    const a = (k / 36) * Math.PI * 2;
    Ls.push(Math.cos(a) * 0.352, Math.sin(a) * 0.352, -0.05, Math.cos(a + 0.05) * 0.352, Math.sin(a + 0.05) * 0.352, 0.05);
  }
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(L, 3));
  const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(Ls, 3));
  // brake disc (static, does not spin) + caliper arc
  const Ld = [];
  for (let k = 0; k < 40; k++) { const a = (k / 40) * Math.PI * 2, b = ((k + 1) / 40) * Math.PI * 2; Ld.push(Math.cos(a) * 0.2, Math.sin(a) * 0.2, 0.02 * side, Math.cos(b) * 0.2, Math.sin(b) * 0.2, 0.02 * side); }
  const dg = new THREE.BufferGeometry(); dg.setAttribute('position', new THREE.Float32BufferAttribute(Ld, 3));
  const cal = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(Array.from({ length: 6 }, (_, k) => {
    const a = 0.55 + k * 0.17; return new THREE.Vector3(-Math.cos(a) * 0.205, Math.sin(a) * 0.205, 0.045 * side);
  })), 10, 0.022, 5, false);
  return { grp, spin, tyre, lines: lg, spokes: sg, disc: dg, caliper: cal };
}

// ---------------------------------------------------------------- shaders
const BLEND = {
  transparent: true, depthWrite: false, blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
};
const U = { uTime: { value: 0 }, uScan: { value: 0 }, uScanA: { value: 1 }, uFlick: { value: 1 }, uK: { value: 1 } };
const VS_SURF = /* glsl */ `
varying vec3 vW; varying vec3 vN; varying vec3 vV;
void main(){
  vec4 w = modelMatrix * vec4(position,1.0);
  vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal); vV = cameraPosition - w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const FS_COMMON = /* glsl */ `
uniform float uTime; uniform float uScan; uniform float uScanA; uniform float uFlick; uniform float uK;
vec4 outc(vec3 c){ c *= uFlick; return vec4(c, max(max(c.r,c.g),c.b)); }
float scanLine(float y){ float d = (y - uScan) * 60.0; return exp(-d*d) * uScanA; }
float scanTrail(float y){ float d = y - uScan; return d < 0.0 ? exp(d * 9.0) * uScanA : 0.0; }
float rows(){ return 0.86 + 0.14 * sin(gl_FragCoord.y / max(uK, 0.5) * 2.1 + uTime * 3.0); }
`;
function surfMat(color, { base = 0.03, rim = 0.5, power = 2.6, glass = 0, side = THREE.FrontSide } = {}) {
  return new THREE.ShaderMaterial({
    ...BLEND, side,
    uniforms: { ...U, uC: { value: color.clone() }, uBase: { value: base }, uRim: { value: rim }, uPow: { value: power }, uGlass: { value: glass } },
    vertexShader: VS_SURF,
    fragmentShader: FS_COMMON + /* glsl */ `
uniform vec3 uC; uniform float uBase; uniform float uRim; uniform float uPow; uniform float uGlass;
varying vec3 vW; varying vec3 vN; varying vec3 vV;
void main(){
  vec3 n = normalize(vN), v = normalize(vV);
  float ndv = abs(dot(n, v));
  float fr = pow(clamp(1.0 - ndv, 0.0, 1.0), uPow);
  vec3 c = uC * (uBase + fr * uRim);
  // glass: a slow diagonal reflection streak
  if (uGlass > 0.0) { float st = sin((vW.x * 1.3 + vW.y * 2.2) * 3.0 - uTime * 0.6); c += vec3(0.55,0.85,1.0) * uGlass * pow(clamp(st, 0.0, 1.0), 12.0) * (0.3 + fr); }
  c += vec3(0.75, 0.95, 1.0) * (scanLine(vW.y) * 0.55 + scanTrail(vW.y) * 0.06);
  gl_FragColor = outc(c * rows());
}`,
  });
}
function lineMat(color, alpha, { hidden = false } = {}) {
  return new THREE.ShaderMaterial({
    ...BLEND,
    depthFunc: hidden ? THREE.GreaterDepth : THREE.LessEqualDepth,
    uniforms: { ...U, uC: { value: color.clone() }, uA: { value: alpha } },
    vertexShader: /* glsl */ `
varying vec3 vW; varying float vD;
void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; vec4 mv = viewMatrix * w; vD = -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: FS_COMMON + /* glsl */ `
uniform vec3 uC; uniform float uA; varying vec3 vW; varying float vD;
void main(){
  float depth = clamp(1.15 - (vD - 9.0) / 5.0, 0.45, 1.0); // near lines read brighter
  vec3 c = uC * uA * depth;
  c += vec3(0.85, 0.97, 1.0) * scanLine(vW.y) * 1.2 * uA;
  gl_FragColor = outc(c);
}`,
  });
}
function discMat() {
  return new THREE.ShaderMaterial({
    ...BLEND,
    uniforms: { ...U, uYaw: { value: 0 } },
    vertexShader: /* glsl */ `varying vec2 vP; void main(){ vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: FS_COMMON + /* glsl */ `
varying vec2 vP;
float aaLine(float v, float w){ float fw = fwidth(v) * w; return 1.0 - smoothstep(0.0, fw, abs(fract(v - 0.5) - 0.5)); }
void main(){
  float r = length(vP), a = atan(vP.y, vP.x);
  float fade = 1.0 - smoothstep(2.6, 3.7, r);
  vec3 c = vec3(0.0);
  vec3 cy = vec3(0.35, 0.83, 1.0);
  // fine square grid fading out
  float gx = aaLine(vP.x / 0.25, 1.0), gz = aaLine(vP.y / 0.25, 1.0);
  c += cy * max(gx, gz) * 0.05 * (1.0 - smoothstep(0.8, 3.2, r));
  // concentric rings
  c += cy * aaLine(r / 0.5, 1.0) * 0.12 * (1.0 - smoothstep(0.5, 3.2, r));
  // outer bezel rings
  float fwR = fwidth(r);
  c += cy * (1.0 - smoothstep(0.0, fwR * 1.2, abs(r - 3.25))) * 0.55;
  c += cy * (1.0 - smoothstep(0.0, fwR * 1.2, abs(r - 3.62))) * 0.22;
  // ticks between them: every 5deg, major every 30deg
  float ta = a / 6.2831853 * 72.0;
  float tick = 1.0 - smoothstep(0.0, fwidth(ta) * 1.0, abs(fract(ta - 0.5) - 0.5));
  float major = 1.0 - smoothstep(0.0, fwidth(ta / 6.0) * 1.0, abs(fract(ta / 6.0 - 0.5) - 0.5));
  float band = step(3.29, r) * step(r, mix(3.38, 3.52, major));
  c += cy * max(tick, major) * band * 0.5;
  // radar sweep (behind the rotating arm)
  float sw = mod(a - uTime * 0.7, 6.2831853);
  c += cy * exp(-sw * 2.2) * 0.13 * step(r, 3.25) * smoothstep(0.4, 1.4, r);
  // footprint brackets (car-aligned)
  vec2 q = abs(vP) - vec2(2.48, 1.08);
  float box = 1.0 - smoothstep(0.0, fwR * 1.5, abs(max(q.x, q.y)));
  float corner = step(1.85, abs(vP.x)) * step(0.7, abs(vP.y));
  c += cy * box * (0.12 + corner * 0.5);
  // forward marker (amber)
  float fwd = step(3.66, r) * step(r, 3.86) * step(abs(a), 0.045 * (3.86 - r) / 0.2);
  c += vec3(1.0, 0.7, 0.3) * fwd * 0.9;
  // soft under-glow
  c += cy * exp(-dot(vP * vec2(0.55, 1.05), vP * vec2(0.55, 1.05)) * 1.2) * 0.06;
  gl_FragColor = outc(c * fade);
}`,
  });
}

let last = null;
/** wheel screen positions of the most recently created hologram */
export const wheelScreen = () => (last ? last.wheelScreen() : []);

export function createCarHolo(canvas, { mode = 'drift' } = {}) {
  const r = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: 'low-power' });
  r.setClearColor(0x000000, 0);
  const sc = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(24, 1, 0.1, 60);
  const root = new THREE.Group(); // yaw + bob
  const car = new THREE.Group();
  root.add(car);
  sc.add(root);

  const B = buildBody();
  // depth pre-pass (also hides hidden lines from the "visible" line pass)
  const depthMat = new THREE.MeshBasicMaterial({ colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2 });
  const add = (obj, order) => { obj.renderOrder = order; return obj; };
  car.add(add(new THREE.Mesh(B.geo, depthMat), 1));
  car.add(add(new THREE.Mesh(B.geo, surfMat(CYAN, { base: 0.012, rim: 0.3, power: 2.8, side: THREE.BackSide })), 0)); // faint interior volume
  car.add(add(new THREE.Mesh(B.geo, surfMat(CYAN, { base: 0.022, rim: 0.5, power: 2.4 })), 3));
  car.add(add(new THREE.Mesh(B.glass, surfMat(ICE, { base: 0.05, rim: 0.55, power: 1.8, glass: 0.5 })), 4));
  const lineOn = lineMat(LINE, 1.0), lineDim = lineMat(CYAN, 0.4), lineHid = lineMat(CYAN, 0.17, { hidden: true });
  car.add(add(new THREE.LineSegments(B.lines, lineOn), 6));
  car.add(add(new THREE.LineSegments(B.lines, lineHid), 5));
  car.add(add(new THREE.LineSegments(B.edges, lineOn), 6));
  car.add(add(new THREE.LineSegments(B.edges, lineHid), 5));
  car.add(add(new THREE.LineSegments(B.dimLines, lineDim), 6));
  // light bars: thin emissive tubes
  const barMat = (c, k) => new THREE.ShaderMaterial({ ...BLEND, uniforms: { ...U, uC: { value: c.clone().multiplyScalar(k) } }, vertexShader: `void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`, fragmentShader: FS_COMMON + `uniform vec3 uC; void main(){ gl_FragColor = outc(uC); }` });
  // light bars ignore depth: they read through the hologram shell like real emitters
  const fb = barMat(ICE, 1.0), rb = barMat(RED, 0.9);
  fb.depthTest = false; rb.depthTest = false;
  car.add(add(new THREE.Mesh(new THREE.TubeGeometry(B.front, 32, 0.012, 4), fb), 7));
  car.add(add(new THREE.Mesh(new THREE.TubeGeometry(B.rear, 32, 0.014, 4), rb), 7));

  // wheels
  const wheels = {};
  const tyreFill = surfMat(CYAN, { base: 0.015, rim: 0.32, power: 2.2 });
  const calMat = barMat(AMBER, 0.75);
  for (const [id, [x, side]] of Object.entries(WHEELS)) {
    const w = buildWheel(side);
    w.grp.position.set(x, WR, side * TRACK);
    w.spin.add(add(new THREE.Mesh(w.tyre, depthMat), 1));
    w.spin.add(add(new THREE.Mesh(w.tyre, tyreFill), 3));
    w.spin.add(add(new THREE.LineSegments(w.lines, lineOn), 6));
    w.spin.add(add(new THREE.LineSegments(w.lines, lineHid), 5));
    w.spin.add(add(new THREE.LineSegments(w.spokes, lineDim), 6));
    w.grp.add(add(new THREE.LineSegments(w.disc, lineDim), 6));
    w.grp.add(add(new THREE.Mesh(w.caliper, calMat), 7));
    car.add(w.grp);
    wheels[id] = w;
  }

  // projection disc + scan-plane brackets
  const disc = add(new THREE.Mesh(new THREE.PlaneGeometry(8, 8).rotateX(-Math.PI / 2), discMat()), -1);
  root.add(disc);
  const sp = [];
  const bx = 2.62, bz = 1.22, bl = 0.34;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    sp.push(sx * bx, 0, sz * bz, sx * (bx - bl), 0, sz * bz, sx * bx, 0, sz * bz, sx * bx, 0, sz * (bz - bl));
  }
  // faint full outline of the plane
  sp.push(-bx, 0, -bz, bx, 0, -bz, bx, 0, -bz, bx, 0, bz, bx, 0, bz, -bx, 0, bz, -bx, 0, bz, -bx, 0, -bz);
  const spGeo = new THREE.BufferGeometry(); spGeo.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
  spGeo.addGroup(0, 16, 0); spGeo.addGroup(16, 8, 1);
  const spMat = new THREE.LineBasicMaterial({ color: 0xbff0ff, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false });
  const spMat2 = spMat.clone(); spMat2.opacity = 0.12;
  const scanPlane = add(new THREE.LineSegments(spGeo, [spMat, spMat2]), 8);
  root.add(scanPlane);
  // wheelbase dimension line on the ground (left side)
  {
    const d = [], y = 0.004, z = -1.5;
    const xa = WHEELS.RL[0], xb = WHEELS.FL[0];
    d.push(xa, y, z, xb, y, z, xa, y, z - 0.09, xa, y, z + 0.09, xb, y, z - 0.09, xb, y, z + 0.09);
    for (let k = 1; k < 10; k++) { const x = xa + ((xb - xa) * k) / 10; d.push(x, y, z, x, y, z + (k === 5 ? 0.08 : 0.04)); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(d, 3));
    root.add(add(new THREE.LineSegments(g, lineDim), 6));
  }
  car.position.y = 0.06;

  // ---- camera framing
  const TARGET = new THREE.Vector3(0.05, 0.42, 0);
  function frame(w, h) {
    cam.aspect = w / h;
    // keep the car ~fixed in frame regardless of aspect
    const dist = 11.2 * Math.max(1, 1.3 / cam.aspect);
    const el = 0.33, az = -0.72; // camera sits front-left, looking back at the car
    cam.position.set(Math.cos(az) * Math.cos(el) * dist, Math.sin(el) * dist + 0.3, Math.sin(az) * Math.cos(el) * dist);
    cam.lookAt(TARGET);
    cam.updateProjectionMatrix();
  }
  let cw = 0, ch = 0, ck = 0;
  function size() {
    const st = cssSize(canvas);
    const k = Math.min(2, Math.max(0.75, hudScale() * (window.devicePixelRatio || 1)));
    if (st.w !== cw || st.h !== ch || k !== ck) {
      cw = st.w; ch = st.h; ck = k;
      r.setPixelRatio(k);
      r.setSize(cw, ch, false);
      U.uK.value = k;
      frame(cw, ch);
    }
  }

  // ---- animation
  let glitchT = 3 + Math.random() * 5, glitch = 0, lastT = 0;
  const V = new THREE.Vector3(), C = new THREE.Vector3();
  function render(t) {
    size();
    const dt = Math.min(0.1, Math.max(0, t - lastT)); lastT = t;
    const yaw = mode === 'turntable' ? t * 0.22 : 0.32 * Math.sin(t * 0.16) + 0.08 * Math.sin(t * 0.07 + 1.3);
    root.rotation.y = yaw;
    root.position.y = 0.025 * Math.sin(t * 1.1);
    car.position.y = 0.06 + 0.012 * Math.sin(t * 2.3 + 0.6);
    for (const w of Object.values(wheels)) w.spin.rotation.z = -t * 2.4;
    // scan plane: sweep up, rest, repeat
    const P = 4.2, ph = (t % P) / P, up = Math.min(1, ph / 0.62);
    const e = up * up * (3 - 2 * up);
    U.uScan.value = -0.05 + e * 1.32;
    U.uScanA.value = ph < 0.62 ? Math.min(1, ph / 0.06) * (1 - Math.max(0, (up - 0.85) / 0.15)) : 0;
    scanPlane.position.y = U.uScan.value - root.position.y;
    spMat.opacity = 0.55 * U.uScanA.value; spMat2.opacity = 0.14 * U.uScanA.value;
    // flicker: constant shimmer + rare dropouts
    glitchT -= dt;
    if (glitchT < 0) { glitchT = 4 + Math.random() * 7; glitch = 0.12; }
    glitch = Math.max(0, glitch - dt);
    U.uFlick.value = (0.95 + 0.05 * Math.sin(t * 41) * Math.sin(t * 13.3)) * (glitch > 0 ? 0.55 + 0.45 * Math.round(Math.random()) : 1);
    car.position.z = glitch > 0 ? (Math.random() - 0.5) * 0.06 : 0;
    U.uTime.value = t;
    r.render(sc, cam);
  }

  /**
   * Wheel hubs in canvas CSS pixels (origin top-left of #carview), order FL, FR, RL, RR.
   * r = projected tyre radius (px); near = that wheel's outer face points at the camera
   * (unoccluded side); depth = view-space distance (m), smaller = closer.
   */
  const NRM = new THREE.Vector3(), TOP = new THREE.Vector3();
  function wheelScreen() {
    size();
    root.updateMatrixWorld();
    return ['FL', 'FR', 'RL', 'RR'].map((id) => {
      const w = wheels[id], side = WHEELS[id][1];
      w.grp.getWorldPosition(V);
      NRM.set(0, 0, side).transformDirection(root.matrixWorld);
      C.copy(cam.position).sub(V);
      const near = NRM.dot(C) > 0, depth = V.clone().applyMatrix4(cam.matrixWorldInverse).z * -1;
      TOP.copy(V).add(new THREE.Vector3(0, WR, 0)).project(cam);
      V.project(cam);
      const x = ((V.x + 1) / 2) * cw, y = ((1 - V.y) / 2) * ch;
      return { id, x, y, r: Math.abs(y - ((1 - TOP.y) / 2) * ch), near, depth };
    });
  }

  const api = { render: timed('car', render), wheelScreen, renderer: r, dispose: () => r.dispose() };
  last = api;
  if (import.meta.env?.DEV) window.__carHolo = api; // dev/debug handle
  return api;
}

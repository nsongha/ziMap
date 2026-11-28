// Everything that moves and glows on top of the city: the Central Spire, the navigation
// route + vehicle, data arcs, flying craft, motes, searchlights, sky and POI pins.
import * as THREE from 'three';
import { GLSL_COMMON, RADIUS, mulberry32, project } from './util.js';

const additive = (extra = {}) => ({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, ...extra });

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.15, 'rgba(180,230,255,0.85)');
  grd.addColorStop(0.4, 'rgba(60,150,255,0.25)');
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
const GLOW = glowTexture();
const glowSprite = (color, scale) => {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: GLOW, color, ...additive() }));
  s.scale.setScalar(scale);
  return s;
};

// ---------------------------------------------------------------- sky
export function buildSky(U) {
  const g = new THREE.SphereGeometry(7000, 48, 24);
  const m = new THREE.ShaderMaterial({
    uniforms: U, side: THREE.BackSide, depthWrite: false,
    vertexShader: `varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; varying vec3 vP;
      float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453); }
      void main(){
        vec3 d = normalize(vP);
        float y = max(d.y, 0.0);
        // near-black sky: only a hint of deep blue + magenta smog hugging the horizon
        vec3 col = mix(vec3(0.0022,0.0038,0.0085), vec3(0.0005,0.0008,0.002), pow(max(y, 1e-4), 0.45));
        col += vec3(0.25,0.08,0.35) * exp(-y * 18.0) * 0.022;
        col += vec3(0.05,0.25,0.5) * exp(-y * 45.0) * 0.018;
        // stars
        vec2 sp = vec2(atan(d.z, d.x) * 300.0, y * 300.0);
        float s = step(0.9975, h(floor(sp)));
        col += vec3(0.7,0.85,1.0) * s * smoothstep(0.1, 0.4, y) * (0.5 + 0.5 * sin(uTime * 2.0 + h(floor(sp)) * 50.0)) * 0.35;
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const sky = new THREE.Mesh(g, m);
  sky.renderOrder = -10;
  return sky;
}

// ---------------------------------------------------------------- spire
const SPIRE_FS = /* glsl */ `
${GLSL_COMMON}
varying vec3 vW; varying vec3 vN; varying vec2 vUv;
void main(){
  vec3 V = normalize(cameraPosition - vW);
  float fres = pow(max(1.0 - abs(dot(normalize(vN), V)), 0.0), 2.0);
  float hy = clamp(vW.y / 980.0, 0.0, 1.0);
  vec3 col = vec3(0.003,0.008,0.018) + vec3(0.08,0.3,0.75) * fres * 0.35;
  // vertical ribs, brighter toward the crown
  float rib = step(0.93, fract(vUv.x * 24.0));
  col += vec3(0.3,0.8,1.0) * rib * (0.06 + 0.5 * hy * hy);
  // light bands climbing the shaft (hot)
  float rise = fract(vW.y / 140.0 - uTime * 0.3);
  float band = pow(max(rise, 0.0), 26.0);
  col += vec3(0.45,0.9,1.5) * band * (1.4 + 1.6 * hy);
  col += vec3(0.6,1.0,1.6) * rib * band * 3.0;
  // one slow full-height surge every ~8 s
  float surge = fract(uTime * 0.125) * 1100.0;
  col += vec3(0.6,1.0,1.6) * exp(-abs(vW.y - surge) / 5.0) * 2.4;
  // sparse warm office floors
  float floors = step(0.85, fract(vW.y / 6.0));
  col += vec3(1.0,0.62,0.28) * floors * step(0.6, h21(floor(vec2(vUv.x * 48.0, vW.y / 6.0)))) * 0.22;
  gl_FragColor = vec4(applyFog(col, vW), 1.0);
}`;
const BASIC_VS = /* glsl */ `
varying vec3 vW; varying vec3 vN; varying vec2 vUv;
void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal); vUv = uv; gl_Position = projectionMatrix * viewMatrix * w; }`;

export function buildSpire(U) {
  const group = new THREE.Group();
  const mat = new THREE.ShaderMaterial({ uniforms: U, vertexShader: BASIC_VS, fragmentShader: SPIRE_FS });
  const edgeMat = new THREE.LineBasicMaterial({ color: new THREE.Color(0.32, 0.8, 1.25), ...additive() });
  const finMat = new THREE.LineBasicMaterial({ color: new THREE.Color(0.05, 0.14, 0.28), ...additive() });
  const sections = [
    [0, 210, 62, 46, 8], [210, 400, 42, 30, 8], [400, 560, 27, 17, 8], [560, 690, 13, 6, 6], [690, 980, 4.5, 0.2, 4],
  ];
  for (const [y0, y1, r0, r1, seg] of sections) {
    const g = new THREE.CylinderGeometry(r1, r0, y1 - y0, seg, 1, false);
    g.translate(0, (y0 + y1) / 2, 0);
    group.add(new THREE.Mesh(g, mat));
    group.add(new THREE.LineSegments(new THREE.EdgesGeometry(g), edgeMat));
  }
  // satellite fins
  for (let i = 0; i < 4; i++) {
    const g = new THREE.BoxGeometry(4, 340, 26);
    g.translate(58, 170, 0);
    g.rotateY((i * Math.PI) / 2 + Math.PI / 4);
    group.add(new THREE.LineSegments(new THREE.EdgesGeometry(g), finMat));
  }
  // glowing collars at every section joint (amber) - one merged LineSegments
  {
    const cp = [];
    const collar = (y, r, n = 64) => {
      for (let i = 0; i < n; i++) {
        const a0 = (i / n) * Math.PI * 2, a1 = ((i + 1) / n) * Math.PI * 2;
        cp.push(Math.cos(a0) * r, y, Math.sin(a0) * r, Math.cos(a1) * r, y, Math.sin(a1) * r);
      }
    };
    for (const [y0, , r0] of sections.slice(1)) { collar(y0 + 1, r0 + 3); collar(y0 - 6, r0 + 6, 48); }
    collar(4, 66);
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.Float32BufferAttribute(cp, 3));
    group.add(new THREE.LineSegments(cg, new THREE.LineBasicMaterial({ color: new THREE.Color(1.5, 0.75, 0.28), ...additive() })));
  }
  // red aviation beacon on the needle tip
  const beacon = glowSprite(new THREE.Color(3.0, 0.15, 0.08), 40);
  beacon.position.y = 975;
  group.add(beacon);

  // rotating halo rings
  const ringMat = (color) => new THREE.ShaderMaterial({
    uniforms: { ...U, uColor: { value: new THREE.Color(...color) } }, ...additive({ side: THREE.DoubleSide }),
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform vec3 uColor; varying vec2 vUv;
      void main(){
        float a = atan(vUv.y - 0.5, vUv.x - 0.5) / 6.2831853 + 0.5;
        float dash = step(0.35, fract(a * 64.0));
        float gap = step(0.08, fract(a * 3.0 + 0.04));
        gl_FragColor = vec4(uColor * dash * gap * 1.6, 1.0);
      }`,
  });
  const rings = [];
  const ringDefs = [[230, 105, 6, [0.3, 0.85, 1.2]], [420, 80, 4, [1.2, 0.35, 0.9]], [580, 52, 3, [0.3, 0.85, 1.2]], [150, 150, 2, [1.1, 0.7, 0.3]]];
  for (const [y, r, w, c] of ringDefs) {
    const g = new THREE.RingGeometry(r, r + w, 160, 1);
    g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, ringMat(c));
    m.position.y = y;
    group.add(m);
    rings.push(m);
  }

  // sky beam (thin hot core + wide soft halo)
  const beamMat = (k) => new THREE.ShaderMaterial({
    uniforms: { ...U, uK: { value: k } }, ...additive({ side: THREE.DoubleSide }),
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform float uK; varying vec2 vUv;
      void main(){
        float a = pow(max(1.0 - vUv.y, 0.0), 2.2);
        float pulse = 0.75 + 0.25 * sin(uTime * 3.0 - vUv.y * 40.0);
        gl_FragColor = vec4(vec3(0.3,0.75,1.4) * a * pulse * uK, 1.0);
      }`,
  });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(6, 9, 5200, 20, 1, true), beamMat(1.25));
  const beam2 = new THREE.Mesh(new THREE.CylinderGeometry(30, 60, 5200, 20, 1, true), beamMat(0.05));
  beam.position.y = beam2.position.y = 980 + 2600;
  group.add(beam, beam2);
  const crown = glowSprite(new THREE.Color(0.6, 0.9, 1.5), 240);
  crown.position.y = 985;
  group.add(crown);

  // ground platform: pulsing rings + rotating dashed circles
  const pad = new THREE.Mesh(new THREE.PlaneGeometry(1000, 1000).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
    uniforms: U, ...additive(),
    vertexShader: `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; varying vec3 vW;
      void main(){
        float r = length(vW.xz);
        float a = atan(vW.z, vW.x);
        vec3 col = vec3(0.0);
        for (int i = 0; i < 3; i++) {
          float p = fract(uTime * 0.22 + float(i) / 3.0);
          col += vec3(0.25,0.8,1.2) * exp(-abs(r - p * 480.0) / 4.0) * (1.0 - p) * (1.0 - p) * 1.1;
        }
        float c1 = exp(-abs(r - 95.0) / 1.5) * step(0.4, fract(a * 20.0 / 6.2831853 + uTime * 0.2));
        float c2 = exp(-abs(r - 135.0) / 1.2) * step(0.6, fract(a * 48.0 / 6.2831853 - uTime * 0.1));
        float c3 = exp(-abs(r - 180.0) / 3.0) * 0.5;
        col += vec3(1.0,0.6,0.25) * c1 * 1.3 + vec3(0.3,0.85,1.2) * (c2 + c3);
        col += vec3(0.1,0.4,0.9) * exp(-r / 70.0) * 0.22;
        col *= smoothstep(500.0, 380.0, r);
        gl_FragColor = vec4(col, 1.0);
      }`,
  }));
  pad.position.y = 1.2;
  pad.renderOrder = 3;
  group.add(pad);

  return {
    group,
    update(t) {
      rings.forEach((r, i) => { r.rotation.y = t * (i % 2 ? -0.25 : 0.18) * (1 + i * 0.2); });
      crown.scale.setScalar(220 + Math.sin(t * 4) * 30);
      const bk = Math.pow(Math.max(Math.sin(t * 2.4), 0), 8);
      beacon.material.opacity = 0.05 + bk;
      beacon.scale.setScalar(25 + bk * 30);
    },
  };
}

// ---------------------------------------------------------------- road graph & route
function buildGraph(roads) {
  const nodes = new Map(); // key -> {x,z,adj:[[key,len]]}
  const key = (p) => p[0] + ',' + p[1];
  for (const r of roads) {
    if (r.cls > 3) continue;
    for (let i = 0; i < r.pts.length - 1; i++) {
      const a = r.pts[i], b = r.pts[i + 1];
      if (Math.hypot(a[0], a[1]) > RADIUS * 0.95 || Math.hypot(b[0], b[1]) > RADIUS * 0.95) continue;
      const ka = key(a), kb = key(b);
      if (!nodes.has(ka)) nodes.set(ka, { x: a[0], z: a[1], adj: [] });
      if (!nodes.has(kb)) nodes.set(kb, { x: b[0], z: b[1], adj: [] });
      // prefer big roads: weight by class
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) * [0.6, 0.75, 0.9, 1.3][r.cls];
      nodes.get(ka).adj.push([kb, len]);
      nodes.get(kb).adj.push([ka, len]);
    }
  }
  return nodes;
}

function dijkstra(nodes, src) {
  const dist = new Map([[src, 0]]), prev = new Map();
  const heap = [[0, src]];
  const push = (it) => { heap.push(it); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } }
    return top;
  };
  while (heap.length) {
    const [d, k] = pop();
    if (d > (dist.get(k) ?? Infinity)) continue;
    for (const [nk, w] of nodes.get(k).adj) {
      const nd = d + w;
      if (nd < (dist.get(nk) ?? Infinity)) { dist.set(nk, nd); prev.set(nk, k); push([nd, nk]); }
    }
  }
  return { dist, prev };
}

function nearestNode(nodes, x, z, filter) {
  let best = null, bd = Infinity;
  for (const [k, n] of nodes) {
    if (filter && !filter(k)) continue;
    const d = (n.x - x) ** 2 + (n.z - z) ** 2;
    if (d < bd) { bd = d; best = k; }
  }
  return best;
}

// Route fog: fades with distance like everything else, but only half as much (it must read from orbit).
const ROUTE_FS = /* glsl */ `
${GLSL_COMMON}
uniform float uLen; uniform float uProgress;
varying vec3 vW; varying vec2 vUv;
void main(){
  float u = vUv.x * uLen; float v = vUv.y * 2.0 - 1.0; float av = abs(v);
  // forward-pointing chevrons: the tip (centre line) leads in the direction of travel
  float chev = fract((u + av * 14.0) / 42.0 - uTime * 1.4);
  float c = smoothstep(0.0, 0.04, chev) * (1.0 - smoothstep(0.17, 0.23, chev)) * (1.0 - smoothstep(0.72, 0.86, av));
  float rim = smoothstep(0.8, 0.96, av) * (1.0 - smoothstep(0.97, 1.0, av));
  float core = exp(-v * v * 2.5);
  float ahead = step(uProgress, vUv.x);
  float near = exp(-max(vUv.x - uProgress, 0.0) * uLen / 450.0); // hottest right in front of the car
  vec3 col = vec3(0.15,0.6,1.5) * (core * 0.3 + rim * 1.1) + vec3(0.7,1.1,1.8) * c * (1.4 + near * 1.6);
  col *= mix(0.35, 1.0, ahead);
  // chase-cam speed streaks: faint dashes racing back along the lane edges around the car
  float aroundCar = exp(-abs(vUv.x - uProgress) * uLen / 220.0);
  float dash = step(0.7, fract(u / 11.0 + uTime * 5.0)) * smoothstep(0.55, 0.9, av);
  col += vec3(0.35,0.85,1.6) * dash * aroundCar * 0.35;
  gl_FragColor = vec4(hdrByDist(col, vW, 0.35) * (1.0 - 0.5 * fogF(vW)), 1.0);
}`;
// Camera-facing core line with a minimum on-screen width, so the route survives distance.
const ROUTE_LINE_VS = /* glsl */ `
uniform float uHalfW; uniform float uMinPx;
attribute vec3 aT; attribute float aSide;
varying vec3 vW; varying vec2 vUv;
void main(){
  vec4 w = modelMatrix * vec4(position, 1.0);
  vec3 toCam = cameraPosition - w.xyz;
  float dist = length(toCam);
  vec3 side = cross(aT, toCam);
  float sl = length(side);
  side = sl > 1e-4 ? side / sl : vec3(-aT.z, 0.0, aT.x);
  float hw = max(uHalfW, dist * 0.00043 * uMinPx);   // ~0.00085 m/px per metre of distance at fov 42 / 900 px
  w.xyz += side * aSide * hw;
  vW = w.xyz; vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const ROUTE_LINE_FS = /* glsl */ `
${GLSL_COMMON}
uniform float uLen; uniform float uProgress; uniform float uGhost;
varying vec3 vW; varying vec2 vUv;
void main(){
  float u = vUv.x * uLen; float v = vUv.y * 2.0 - 1.0;
  float prof = exp(-v * v * 3.0);
  float ahead = step(uProgress, vUv.x);
  float behind = max(uProgress - vUv.x, 0.0) * uLen;
  float flow = 0.75 + 0.25 * sin(u / 26.0 - uTime * 7.0);
  vec3 col = vec3(0.35,0.95,1.9) * mix(0.35, 1.0, ahead) * flow * 2.2;
  // short light trail right behind the car
  col += vec3(0.8,1.2,2.0) * (1.0 - ahead) * exp(-behind / 70.0) * 2.5;
  // x-ray ghost pass (drawn through buildings): dim, dashed, never blooms
  if (uGhost > 0.5) col = min(col * 0.2, vec3(0.8)) * (0.45 + 0.55 * step(0.45, fract(u / 22.0 - uTime * 1.5)));
  // hot from orbit distance, calmer up close (chase cam) so it doesn't flood the bloom
  gl_FragColor = vec4(hdrByDist(col * prof, vW, 0.3) * (1.0 - 0.5 * fogF(vW)), 1.0);
}`;
const CURTAIN_FS = /* glsl */ `
${GLSL_COMMON}
uniform float uLen;
varying vec3 vW; varying vec2 vUv;
void main(){
  float a = pow(max(1.0 - vUv.y, 0.0), 2.5);
  float lines = step(0.8, fract(vUv.y * 8.0 - uTime * 0.8)) * 0.6 + 0.4;
  float flow = 0.6 + 0.4 * sin(vUv.x * uLen / 40.0 - uTime * 4.0);
  gl_FragColor = vec4(addFog(hdrByDist(vec3(0.15,0.55,1.2) * a * lines * flow * 0.2, vW, 0.3), vW), 1.0);
}`;

function ribbonAlong(points, width, y, lift = 0) {
  // points: Vector3[] spaced. uv.x 0..1 along, uv.y 0..1 across
  const pos = [], uv = [], idx = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i], q = points[Math.min(i + 1, points.length - 1)], o = points[Math.max(i - 1, 0)];
    const tx = q.x - o.x, tz = q.z - o.z, l = Math.hypot(tx, tz) || 1;
    const nx = (-tz / l) * width / 2, nz = (tx / l) * width / 2;
    pos.push(p.x + nx, y + lift, p.z + nz, p.x - nx, y + lift, p.z - nz);
    const u = i / (points.length - 1);
    uv.push(u, 1, u, 0);
    if (i < points.length - 1) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

function lineRibbon(points, y) {
  // centre-line vertices; the vertex shader extrudes them toward the camera (see ROUTE_LINE_VS)
  const pos = [], tan = [], side = [], uv = [], idx = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i], q = points[Math.min(i + 1, points.length - 1)], o = points[Math.max(i - 1, 0)];
    const tx = q.x - o.x, tz = q.z - o.z, l = Math.hypot(tx, tz) || 1;
    const u = i / (points.length - 1);
    pos.push(p.x, y, p.z, p.x, y, p.z);
    tan.push(tx / l, 0, tz / l, tx / l, 0, tz / l);
    side.push(1, -1);
    uv.push(u, 1, u, 0);
    if (i < points.length - 1) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aT', new THREE.Float32BufferAttribute(tan, 3));
  g.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 1));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

function curtainAlong(points, height) {
  const pos = [], uv = [], idx = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i], u = i / (points.length - 1);
    pos.push(p.x, 2, p.z, p.x, 2 + height, p.z);
    uv.push(u, 0, u, 1);
    if (i < points.length - 1) { const k = i * 2; idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

export function buildRoute(roads, U) {
  const nodes = buildGraph(roads);
  const end = nearestNode(nodes, 0, 90);
  const { dist, prev } = dijkstra(nodes, end);
  const start = nearestNode(nodes, -1050, 820, (k) => dist.has(k));
  const path = [];
  for (let k = start; k; k = prev.get(k)) { const n = nodes.get(k); path.push(new THREE.Vector3(n.x, 3, n.z)); if (k === end) break; }
  path.push(new THREE.Vector3(0, 3, 70));

  const curve = new THREE.CatmullRomCurve3(path, false, 'centripetal', 0.3);
  const length = curve.getLength();
  const pts = curve.getSpacedPoints(Math.max(200, Math.floor(length / 6)));
  const RU = { ...U, uLen: { value: length }, uProgress: { value: 0 } };

  const group = new THREE.Group();
  const route = new THREE.Mesh(ribbonAlong(pts, 16, 3.5), new THREE.ShaderMaterial({
    uniforms: RU, vertexShader: BASIC_VS, fragmentShader: ROUTE_FS, ...additive({ side: THREE.DoubleSide }),
  }));
  const glow = new THREE.Mesh(ribbonAlong(pts, 70, 3.0), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.005, 0.022, 0.065), ...additive({ side: THREE.DoubleSide }) }));
  const curtain = new THREE.Mesh(curtainAlong(pts, 38), new THREE.ShaderMaterial({
    uniforms: RU, vertexShader: BASIC_VS, fragmentShader: CURTAIN_FS, ...additive({ side: THREE.DoubleSide }),
  }));
  // crisp HDR core line + an x-ray ghost of it that shows through buildings
  const lineG = lineRibbon(pts, 6);
  const line = new THREE.Mesh(lineG, new THREE.ShaderMaterial({
    uniforms: { ...RU, uHalfW: { value: 1.8 }, uMinPx: { value: 4.0 }, uGhost: { value: 0 } },
    vertexShader: ROUTE_LINE_VS, fragmentShader: ROUTE_LINE_FS, ...additive({ side: THREE.DoubleSide }),
  }));
  const ghost = new THREE.Mesh(lineG, new THREE.ShaderMaterial({
    uniforms: { ...RU, uHalfW: { value: 1.6 }, uMinPx: { value: 3.0 }, uGhost: { value: 1 } },
    vertexShader: ROUTE_LINE_VS, fragmentShader: ROUTE_LINE_FS, ...additive({ side: THREE.DoubleSide, depthTest: false }),
  }));
  line.frustumCulled = ghost.frustumCulled = false;
  route.renderOrder = glow.renderOrder = curtain.renderOrder = 5;
  line.renderOrder = 6; ghost.renderOrder = 7;
  group.add(glow, route, curtain, line, ghost);

  // the vehicle: a big chevron + glow + pulse ring
  const shape = new THREE.Shape();
  shape.moveTo(0, 26); shape.lineTo(18, -14); shape.lineTo(0, -4); shape.lineTo(-18, -14); shape.closePath();
  const chevG = new THREE.ShapeGeometry(shape);
  chevG.rotateX(-Math.PI / 2);
  const vehicle = new THREE.Group();
  const chev = new THREE.Mesh(chevG, new THREE.MeshBasicMaterial({ color: new THREE.Color(0.35, 0.9, 1.7), ...additive({ side: THREE.DoubleSide }) }));
  chev.rotation.y = Math.PI;
  chev.position.y = 8;
  const chevEdge = new THREE.LineSegments(new THREE.EdgesGeometry(chevG), new THREE.LineBasicMaterial({ color: new THREE.Color(1.5, 2, 2.5), ...additive() }));
  chevEdge.rotation.y = Math.PI; chevEdge.position.y = 8.5;
  const vglow = glowSprite(new THREE.Color(0.22, 0.5, 1.0), 30);
  vglow.position.y = 10;
  const pulse = new THREE.Mesh(new THREE.RingGeometry(20, 23, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.4, 0.9, 1.6), ...additive({ side: THREE.DoubleSide }) }));
  pulse.position.y = 4;
  // locator pillar: a thin light column above the car that clears the rooftops from orbit
  const pillarG = new THREE.CylinderGeometry(2.4, 2.4, 230, 10, 1, true);
  pillarG.translate(0, 115, 0);
  const pillar = new THREE.Mesh(pillarG, new THREE.ShaderMaterial({
    uniforms: U, ...additive({ side: THREE.DoubleSide }),
    vertexShader: `varying vec2 vUv; varying vec3 vW; void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `${GLSL_COMMON} varying vec2 vUv; varying vec3 vW;
      void main(){
        float a = pow(max(1.0 - vUv.y, 0.0), 1.6);
        float tick = 0.7 + 0.3 * step(0.5, fract(vUv.y * 9.0 - uTime * 2.0));
        // locator for orbit only: gone within ~400 m of the camera, capped below bloom until ~800 m
        float dist = length(cameraPosition - vW);
        float k = smoothstep(400.0, 1300.0, dist) * 2.2;
        vec3 col = vec3(0.4,0.95,1.8) * a * tick * k;
        col *= min(1.0, mix(0.9, 8.0, smoothstep(500.0, 1100.0, dist)) / max(max(col.b, col.g), 1e-4));
        gl_FragColor = vec4(col * (1.0 - 0.5 * fogF(vW)), 1.0);
      }`,
  }));
  // head marker that stays visible through buildings (dim, no bloom)
  const ghostHead = glowSprite(new THREE.Color(0.25, 0.6, 1.1), 26);
  ghostHead.material.depthTest = false;
  ghostHead.renderOrder = 8;
  ghostHead.position.y = 12;
  vehicle.add(chev, chevEdge, vglow, pulse, pillar, ghostHead);
  group.add(vehicle);

  // destination marker at spire foot
  const dest = glowSprite(new THREE.Color(1.4, 0.6, 0.2), 90);
  dest.position.set(0, 12, 70);
  group.add(dest);

  // ---- speed-based driving: cruise, accel/decel limits, corner slowdown, stop lines (governor)
  const CRUISE = 14, ACCEL = 2.2, BRAKE = 2.6, BRAKE_MAX = 6.5;
  const nav = { s: 0, v: 0, dwell: 0, governor: null };
  const tmp = new THREE.Vector3(), tan = new THREE.Vector3(), tan2 = new THREE.Vector3();
  const state = { progress: 0, length, pos: new THREE.Vector3(), dir: new THREE.Vector3(), mid: curve.getPointAt(0.45), speed: 0, stopped: true, s: 0 };
  const CHEV_C = chev.material.color.clone(), CHEV_E = chevEdge.material.color.clone();
  const sstep = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };

  return {
    group, curve, state, points: pts,
    /** fn(s, v, t) -> stop position along the route (m) or null; installed by signals.js */
    setGovernor(fn) { nav.governor = fn; },
    update(t, dt = 0, camera = null) {
      if (nav.dwell > 0) {
        // arrived at the spire: wait a moment, then start the loop again
        nav.dwell -= dt;
        if (nav.dwell <= 0) { nav.s = 0; nav.v = 0; }
      } else if (dt > 0) {
        const p0 = nav.s / length;
        curve.getTangentAt(p0, tan);
        curve.getTangentAt(Math.min(1, (nav.s + 40) / length), tan2);
        let vMax = CRUISE * (1 - 0.55 * sstep(0.25, 1.3, tan.angleTo(tan2)));
        let stopAt = length - 2;
        const g = nav.governor ? nav.governor(nav.s, nav.v, t) : null;
        if (g != null && g < stopAt) stopAt = g;
        const d = stopAt - nav.s;
        vMax = Math.min(vMax, Math.sqrt(2 * BRAKE * Math.max(d, 0)));
        nav.v = nav.v < vMax ? Math.min(vMax, nav.v + ACCEL * dt) : Math.max(vMax, nav.v - BRAKE_MAX * dt);
        if (d >= 0 && d < 0.4 && nav.v < 0.5) { nav.v = 0; nav.s = Math.max(nav.s, stopAt); }
        nav.s = Math.min(nav.s + nav.v * dt, length);
        if (nav.s >= length - 2.5 && nav.v < 0.3) nav.dwell = 4;
      }
      const p = Math.min(nav.s / length, 1);
      state.progress = p;
      state.s = nav.s;
      state.speed = nav.v;
      state.stopped = nav.v < 0.3;
      RU.uProgress.value = p;
      curve.getPointAt(p, tmp);
      curve.getTangentAt(p, tan);
      vehicle.position.copy(tmp);
      vehicle.rotation.y = Math.atan2(tan.x, tan.z);
      state.pos.copy(tmp); state.dir.copy(tan);
      // close to the camera (chase) the car glow calms down; the x-ray head marker is only for orbit
      const camD = camera ? camera.position.distanceTo(tmp) : 2000;
      const farK = sstep(350, 1100, camD);
      ghostHead.material.opacity = (0.55 + 0.25 * Math.sin(t * 6)) * farK;
      vglow.material.opacity = 0.35 + 0.65 * farK;
      chev.material.color.copy(CHEV_C).multiplyScalar(0.35 + 0.65 * farK);
      chevEdge.material.color.copy(CHEV_E).multiplyScalar(0.45 + 0.55 * farK);
      const k = (t * 1.2) % 1;
      pulse.scale.setScalar(1 + k * 2.5);
      pulse.material.opacity = (1 - k) * (state.stopped ? 0.3 : 1) * (0.35 + 0.65 * farK);
      dest.scale.setScalar(80 + Math.sin(t * 5) * 20);
    },
  };
}

// ---------------------------------------------------------------- data arcs between towers
export function buildArcs(towers, U) {
  const rnd = mulberry32(99);
  const pos = [], aT = [], aSeed = [], col = [];
  const top = towers.slice(0, 40);
  const ends = [...top.map((t) => new THREE.Vector3(t.x, t.h, t.z))];
  const spireTop = new THREE.Vector3(0, 560, 0);
  const pairs = [];
  for (let i = 0; i < Math.min(12, ends.length); i++) pairs.push([ends[i], spireTop]);
  for (let i = 0; i < 10; i++) {
    const a = ends[Math.floor(rnd() * ends.length)], b = ends[Math.floor(rnd() * ends.length)];
    if (a && b && a !== b) pairs.push([a, b]);
  }
  const C = [new THREE.Color(1.2, 0.3, 0.9), new THREE.Color(0.3, 0.8, 1.3), new THREE.Color(1.2, 0.7, 0.25)];
  for (const [a, b] of pairs) {
    const mid = a.clone().add(b).multiplyScalar(0.5);
    mid.y += a.distanceTo(b) * 0.35 + 60;
    const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
    const N = 80, s = rnd(), c = C[Math.floor(rnd() * C.length)];
    const p = curve.getPoints(N);
    for (let i = 0; i < N; i++) {
      pos.push(p[i].x, p[i].y, p[i].z, p[i + 1].x, p[i + 1].y, p[i + 1].z);
      aT.push(i / N, (i + 1) / N);
      aSeed.push(s, s);
      col.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aT', new THREE.Float32BufferAttribute(aT, 1));
  g.setAttribute('aSeed', new THREE.Float32BufferAttribute(aSeed, 1));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return new THREE.LineSegments(g, new THREE.ShaderMaterial({
    uniforms: U, ...additive(),
    vertexShader: `attribute float aT; attribute float aSeed; attribute vec3 color; varying float vT; varying float vS; varying vec3 vC; varying vec3 vW;
      void main(){ vT = aT; vS = aSeed; vC = color; vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `${GLSL_COMMON}
      uniform float uReveal;
      varying float vT; varying float vS; varying vec3 vC; varying vec3 vW;
      void main(){
        float head = fract(uTime * (0.15 + vS * 0.25) + vS * 10.0);
        float dd = head - vT; if (dd < 0.0) dd += 1.0;
        float packet = exp(-dd * 18.0);
        float base = 0.018 + 0.01 * sin(uTime * 2.0 + vS * 30.0);
        float on = step(${RADIUS.toFixed(1)} * 1.0, uReveal);
        gl_FragColor = vec4(addFog(vC * (base + packet * 0.9) * on, vW), 1.0);
      }`,
  }));
}

// ---------------------------------------------------------------- drones with trails + nav lights
// Bodies/trails are dim structure; the only bright bits are the nav lights (red/green
// wingtips + a white strobe), all drawn by one Points object.
const NAV_LOCAL = [new THREE.Vector3(-6, 0, -3), new THREE.Vector3(6, 0, -3), new THREE.Vector3(0, 1.5, -9)];
export function buildCraft(U) {
  const rnd = mulberry32(4242);
  const group = new THREE.Group();
  const crafts = [];
  const TRAIL = 46;
  const N = 12;
  const bodyG = new THREE.ConeGeometry(4, 18, 4).rotateX(Math.PI / 2);
  const bodyEdges = new THREE.EdgesGeometry(bodyG);
  for (let i = 0; i < N; i++) {
    const c = rnd() < 0.3 ? new THREE.Color(1.4, 0.4, 1.0) : rnd() < 0.5 ? new THREE.Color(1.4, 0.8, 0.3) : new THREE.Color(0.4, 0.9, 1.5);
    const body = new THREE.Group();
    body.add(new THREE.LineSegments(bodyEdges, new THREE.LineBasicMaterial({ color: c.clone().multiplyScalar(0.3), ...additive() })));
    const tg = new THREE.BufferGeometry();
    const tp = new Float32Array(TRAIL * 3), ta = new Float32Array(TRAIL);
    for (let k = 0; k < TRAIL; k++) ta[k] = 1 - k / TRAIL;
    tg.setAttribute('position', new THREE.BufferAttribute(tp, 3));
    tg.setAttribute('aA', new THREE.BufferAttribute(ta, 1));
    const trail = new THREE.Line(tg, new THREE.ShaderMaterial({
      uniforms: { uC: { value: c } }, ...additive(),
      vertexShader: `attribute float aA; varying float vA; void main(){ vA = aA; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `uniform vec3 uC; varying float vA; void main(){ gl_FragColor = vec4(uC * pow(max(vA, 0.0), 1.5) * 0.16, 1.0); }`,
    }));
    trail.frustumCulled = false;
    group.add(body, trail);
    crafts.push({
      body, trail, tp,
      cx: (rnd() - 0.5) * 1600, cz: (rnd() - 0.5) * 1600,
      rx: 300 + rnd() * 700, rz: 250 + rnd() * 600,
      y: 160 + rnd() * 320, sp: (0.04 + rnd() * 0.07) * (rnd() < 0.5 ? -1 : 1), ph: rnd() * 6.28, bob: rnd() * 6.28,
    });
  }

  // nav lights: 3 per drone
  const navPos = new Float32Array(N * 3 * 3), navKind = new Float32Array(N * 3), navSeed = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) for (let k = 0; k < 3; k++) { navKind[i * 3 + k] = k; navSeed[i * 3 + k] = i / N; }
  const ng = new THREE.BufferGeometry();
  ng.setAttribute('position', new THREE.BufferAttribute(navPos, 3));
  ng.setAttribute('aKind', new THREE.BufferAttribute(navKind, 1));
  ng.setAttribute('aSeed', new THREE.BufferAttribute(navSeed, 1));
  const nav = new THREE.Points(ng, new THREE.ShaderMaterial({
    uniforms: U, ...additive(),
    vertexShader: /* glsl */ `${GLSL_COMMON}
      attribute float aKind; attribute float aSeed; varying vec3 vC;
      void main(){
        vec4 w = modelMatrix * vec4(position, 1.0);
        vec4 mv = viewMatrix * w;
        float k = aKind;
        float strobe = step(fract(uTime * 0.9 + aSeed * 7.3), 0.05) + step(abs(fract(uTime * 0.9 + aSeed * 7.3) - 0.12), 0.025);
        vec3 c = k < 0.5 ? vec3(2.2,0.08,0.05) : k < 1.5 ? vec3(0.08,1.1,0.35) : vec3(3.0,3.0,3.2) * strobe;
        vC = c * (1.0 - fogF(w.xyz));
        gl_PointSize = clamp((k > 1.5 ? 9.0 : 5.0) * 500.0 / max(-mv.z, 1.0), 1.5, 14.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `varying vec3 vC;
      void main(){ float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard; float a = exp(-d * d * 18.0); gl_FragColor = vec4(vC * a, 1.0); }`,
  }));
  nav.frustumCulled = false;
  group.add(nav);

  const tmp = new THREE.Vector3(), prev = new THREE.Vector3(), look = new THREE.Vector3(), v = new THREE.Vector3();
  return {
    group,
    crafts,
    update(t) {
      const at = (c, tt, out) => {
        const a = c.ph + tt * c.sp;
        return out.set(c.cx + Math.cos(a) * c.rx, c.y + Math.sin(tt * 0.7 + c.bob) * 18, c.cz + Math.sin(a) * c.rz);
      };
      crafts.forEach((c, i) => {
        at(c, t, tmp);
        at(c, t - 0.05, prev);
        c.body.position.copy(tmp);
        c.body.lookAt(look.copy(tmp).add(tmp).sub(prev));
        // trail sampled analytically in time, so its length is frame-rate independent
        for (let k = 0; k < TRAIL; k++) at(c, t - k * 0.03, v).toArray(c.tp, k * 3);
        c.trail.geometry.attributes.position.needsUpdate = true;
        c.body.updateMatrix();
        for (let k = 0; k < 3; k++) v.copy(NAV_LOCAL[k]).applyMatrix4(c.body.matrix).toArray(navPos, (i * 3 + k) * 3);
      });
      ng.attributes.position.needsUpdate = true;
    },
  };
}

// ---------------------------------------------------------------- rooftop details
// Aircraft-warning lights on every tall roof, antenna masts + helipads on the tallest few.
// Three draw calls total. Everything scales with the building reveal (uReveal).
export function buildRoofDetails(towers, U) {
  const group = new THREE.Group();
  const REVEAL = /* glsl */ `
    uniform float uReveal;
    float growAt(vec2 xz){ return smoothstep(uReveal, uReveal - 260.0, length(xz)); }`;

  // --- antennas + helipads on the tallest towers
  const mast = [], pad = [], padUv = [], lights = [];
  const top = towers.slice(0, 14);
  top.forEach((t, i) => {
    const heli = i % 3 === 1 && t.r >= 9;
    if (heli) {
      const R = Math.min(t.r * 0.8, 16);
      const y = t.h + 0.8;
      const q = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
      for (const [u, w] of q) { pad.push(t.x + u * R, y, t.z + w * R); padUv.push(u, w); }
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
        lights.push([t.x + Math.cos(a) * R * 0.95, y + 0.5, t.z + Math.sin(a) * R * 0.95, 1]);
      }
    } else {
      const H = 22 + ((i * 37) % 5) * 9;
      const ox = t.x, oz = t.z;
      mast.push(ox, t.h, oz, ox, t.h + H, oz);
      for (const f of [0.35, 0.65]) {
        const y = t.h + H * f, w = 4 * (1 - f) + 1.5;
        mast.push(ox - w, y, oz, ox + w, y, oz, ox, y, oz - w, ox, y, oz + w);
      }
      lights.push([ox, t.h + H + 1, oz, 0]);
    }
  });
  for (const t of towers.slice(0, 60)) lights.push([t.x, t.h + 2, t.z, 0]);

  if (mast.length) {
    const mg = new THREE.BufferGeometry();
    mg.setAttribute('position', new THREE.Float32BufferAttribute(mast, 3));
    group.add(new THREE.LineSegments(mg, new THREE.ShaderMaterial({
      uniforms: U, ...additive(),
      vertexShader: `${REVEAL} varying vec3 vW; varying float vG;
        void main(){ vec3 p = position; float g = growAt(p.xz); p.y *= max(g, 0.0005); vG = g; vec4 w = modelMatrix * vec4(p,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: `${GLSL_COMMON} varying vec3 vW; varying float vG;
        void main(){ gl_FragColor = vec4(addFog(vec3(0.08,0.16,0.26) * 0.5 * step(0.999, vG), vW), 1.0); }`,
    })));
  }
  if (pad.length) {
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.Float32BufferAttribute(pad, 3));
    pg.setAttribute('aUv', new THREE.Float32BufferAttribute(padUv, 2));
    const m = new THREE.Mesh(pg, new THREE.ShaderMaterial({
      uniforms: U, ...additive({ side: THREE.DoubleSide }),
      vertexShader: `${REVEAL} attribute vec2 aUv; varying vec2 vUv; varying vec3 vW; varying float vG;
        void main(){ vec3 p = position; float g = growAt(p.xz); p.y *= max(g, 0.0005); vG = g; vUv = aUv; vec4 w = modelMatrix * vec4(p,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: `${GLSL_COMMON} varying vec2 vUv; varying vec3 vW; varying float vG;
        void main(){
          float r = length(vUv);
          float ring = 1.0 - smoothstep(0.0, 0.05, abs(r - 0.78));
          float ring2 = (1.0 - smoothstep(0.0, 0.02, abs(r - 0.9))) * step(0.5, fract(atan(vUv.y, vUv.x) * 3.8197 + uTime * 0.3));
          vec2 a = abs(vUv);
          float H = max(step(a.x, 0.36) * step(0.24, a.x) * step(a.y, 0.42), step(a.x, 0.3) * step(a.y, 0.05));
          vec3 col = vec3(1.0,0.62,0.22) * (ring * 0.45 + H * 0.35) + vec3(0.3,0.85,1.0) * ring2 * 0.25;
          col *= step(r, 1.0) * step(0.999, vG);
          gl_FragColor = vec4(addFog(col, vW), 1.0);
        }`,
    }));
    m.renderOrder = 4;
    group.add(m);
  }

  // --- warning lights: one Points object
  const lp = new Float32Array(lights.length * 3), lk = new Float32Array(lights.length), ls = new Float32Array(lights.length);
  lights.forEach(([x, y, z, k], i) => { lp[i * 3] = x; lp[i * 3 + 1] = y; lp[i * 3 + 2] = z; lk[i] = k; ls[i] = (i * 0.618) % 1; });
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.BufferAttribute(lp, 3));
  lg.setAttribute('aKind', new THREE.BufferAttribute(lk, 1));
  lg.setAttribute('aSeed', new THREE.BufferAttribute(ls, 1));
  const pts = new THREE.Points(lg, new THREE.ShaderMaterial({
    uniforms: U, ...additive(),
    vertexShader: /* glsl */ `${GLSL_COMMON} ${REVEAL}
      attribute float aKind; attribute float aSeed; varying vec3 vC;
      void main(){
        vec3 p = position; float g = growAt(p.xz); p.y *= max(g, 0.0005);
        vec4 w = modelMatrix * vec4(p, 1.0);
        vec4 mv = viewMatrix * w;
        // red: slow synchronous-ish fade (2 groups); green/amber helipad lights: chase
        float ph = uTime * 1.1 + step(0.5, aSeed) * 0.5;
        float red = 0.12 + 0.88 * pow(max(sin(ph * 3.14159), 0.0), 3.0);
        float chase = step(fract(uTime * 1.5 - aSeed * 4.0), 0.25);
        vec3 c = aKind < 0.5 ? vec3(4.5,0.12,0.06) * red : vec3(0.2,1.6,0.5) * chase;
        vC = c * (1.0 - fogF(w.xyz)) * step(0.999, g);
        gl_PointSize = clamp(8.0 * 700.0 / max(-mv.z, 1.0), 2.0, 12.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `varying vec3 vC;
      void main(){ float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard; gl_FragColor = vec4(vC * exp(-d * d * 16.0), 1.0); }`,
  }));
  pts.frustumCulled = false;
  group.add(pts);
  return group;
}

// ---------------------------------------------------------------- floating motes
export function buildMotes(U) {
  const rnd = mulberry32(5);
  const N = 1400;
  const pos = new Float32Array(N * 3), seed = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const r = Math.sqrt(rnd()) * RADIUS * 0.95, a = rnd() * Math.PI * 2;
    pos[i * 3] = Math.cos(a) * r; pos[i * 3 + 1] = rnd() * 800; pos[i * 3 + 2] = Math.sin(a) * r;
    seed[i] = rnd();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  const p = new THREE.Points(g, new THREE.ShaderMaterial({
    uniforms: U, ...additive(),
    vertexShader: /* glsl */ `${GLSL_COMMON}
      attribute float aSeed; varying float vS; varying float vA;
      void main(){
        vec3 p = position; p.y = mod(p.y + uTime * (6.0 + aSeed * 14.0), 800.0);
        p.x += sin(uTime * 0.3 + aSeed * 40.0) * 12.0;
        vec4 w = modelMatrix * vec4(p, 1.0);
        vS = aSeed; vA = smoothstep(0.0, 80.0, p.y) * smoothstep(800.0, 500.0, p.y) * (1.0 - fogF(w.xyz));
        vec4 mv = viewMatrix * w;
        gl_PointSize = (1.5 + aSeed * 2.5) * (900.0 / max(-mv.z, 1.0));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `uniform float uTime; varying float vS; varying float vA;
      void main(){
        float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard;
        vec3 c = mix(vec3(0.3,0.8,1.3), vec3(1.3,0.7,0.3), step(0.8, vS));
        float tw = 0.5 + 0.5 * sin(uTime * 3.0 + vS * 80.0);
        gl_FragColor = vec4(c * (1.0 - d * 2.0) * vA * tw * 0.12, 1.0);
      }`,
  }));
  p.frustumCulled = false;
  return p;
}

// ---------------------------------------------------------------- searchlights sweeping the sky
export function buildSearchlights(towers, U) {
  const group = new THREE.Group();
  const lights = [];
  const mat = new THREE.ShaderMaterial({
    uniforms: U, ...additive({ side: THREE.DoubleSide }),
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `varying vec2 vUv; void main(){ float a = pow(max(vUv.y, 0.0), 3.0); gl_FragColor = vec4(vec3(0.25,0.5,1.0) * a * 0.022, 1.0); }`,
  });
  const g = new THREE.ConeGeometry(110, 2400, 24, 1, true);
  g.translate(0, -1200, 0); // apex at origin, opening downward... flipped below
  g.rotateX(Math.PI);
  const picks = towers.filter((t) => Math.hypot(t.x, t.z) > 250).slice(0, 3);
  picks.forEach((t, i) => {
    const pivot = new THREE.Group();
    pivot.position.set(t.x, t.h, t.z);
    const cone = new THREE.Mesh(g, mat);
    pivot.add(cone);
    group.add(pivot);
    lights.push({ pivot, ph: i * 1.7, sp: 0.25 + i * 0.07 });
  });
  return {
    group,
    update(t) {
      for (const l of lights) {
        l.pivot.rotation.set(0.35 + Math.sin(t * l.sp + l.ph) * 0.25, t * l.sp * 0.8 + l.ph, Math.cos(t * l.sp * 1.3 + l.ph) * 0.3);
      }
    },
  };
}

// ---------------------------------------------------------------- POI pins
export function buildPins(places, U) {
  const group = new THREE.Group();
  const pins = [];
  for (const pl of places) {
    const [x, z] = project(pl.lat, pl.lon);
    const c = new THREE.Color(pl.color).multiplyScalar(1.6);
    const h = 140 + (pl.h || 0);
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, h, 0)]), new THREE.LineBasicMaterial({ color: c.clone().multiplyScalar(0.3), ...additive() }));
    const gem = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.OctahedronGeometry(9)), new THREE.LineBasicMaterial({ color: c, ...additive() }));
    gem.position.y = h;
    const glow = glowSprite(c, 50);
    glow.position.y = h;
    const ring = new THREE.Mesh(new THREE.RingGeometry(14, 16.5, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: c, ...additive({ side: THREE.DoubleSide }) }));
    ring.position.y = 1.5;
    const pin = new THREE.Group();
    pin.position.set(x, 0, z);
    pin.add(line, gem, glow, ring);
    group.add(pin);
    pins.push({ pin, gem, ring, place: pl, anchor: new THREE.Vector3(x, h, z), ph: Math.random() * 6 });
  }
  return {
    group, pins,
    update(t) {
      for (const p of pins) {
        p.gem.rotation.y = t * 1.5 + p.ph;
        p.gem.position.y = p.anchor.y + Math.sin(t * 2 + p.ph) * 4;
        const k = (t * 0.6 + p.ph) % 1;
        p.ring.scale.setScalar(1 + k * 3);
        p.ring.material.opacity = 1 - k;
      }
    },
  };
}

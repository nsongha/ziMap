// Turns the baked OSM json into a neon hologram city:
// extruded buildings (+ glowing edges), road ribbons with long-exposure traffic,
// rivers/water, parks and a gridded radar ground.
import * as THREE from 'three';
import { GLSL_COMMON, RADIUS, mulberry32 } from './util.js';

const SPIRE_CLEARANCE = 70;

const toPts = (flat) => {
  const pts = [];
  for (let i = 0; i < flat.length; i += 2) pts.push([flat[i], flat[i + 1]]);
  return pts;
};
const centroid = (pts) => {
  let x = 0, z = 0;
  for (const p of pts) { x += p[0]; z += p[1]; }
  return [x / pts.length, z / pts.length];
};

// ---------------------------------------------------------------- buildings
// Light hierarchy: bodies are near-black silhouettes with sparse warm windows; only a
// handful of "accent" towers (aAcc > 0) get hot HDR crowns that reach the bloom threshold.
const BUILDING_VS = /* glsl */ `
attribute vec2 aC; attribute float aTop; attribute float aSeed; attribute float aRoof; attribute float aAcc;
uniform float uReveal;
varying vec3 vW; varying vec2 vUv; varying float vTop; varying float vSeed; varying float vRoof; varying vec3 vN; varying float vGrow; varying float vAcc;
void main(){
  vec3 p = position;
  float grow = smoothstep(uReveal, uReveal - 260.0, length(aC));
  p.y *= max(grow, 0.0005);
  vec4 w = modelMatrix * vec4(p, 1.0);
  vW = w.xyz; vUv = uv; vTop = aTop; vSeed = aSeed; vRoof = aRoof; vN = normal; vGrow = grow; vAcc = aAcc;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const ACCENT_GLSL = /* glsl */ `
vec3 accentTint(float acc, float seed){
  int k = int(acc + 0.5);
  if (k == 1) return vec3(0.25,0.85,1.0);
  if (k == 2) return vec3(1.0,0.28,0.78);
  if (k == 3) return vec3(1.0,0.58,0.18);
  return mix(vec3(0.25,0.75,1.0), vec3(1.0,0.35,0.85), step(0.86, seed));
}`;
const BUILDING_FS = /* glsl */ `
${GLSL_COMMON}
${ACCENT_GLSL}
varying vec3 vW; varying vec2 vUv; varying float vTop; varying float vSeed; varying float vRoof; varying vec3 vN; varying float vGrow; varying float vAcc;
void main(){
  float d = length(vW.xz);
  float hn = clamp(vUv.y / max(vTop, 1.0), 0.0, 1.0);
  float acc = step(0.5, vAcc);
  vec3 tint = accentTint(vAcc, vSeed);
  vec3 col = mix(vec3(0.0022,0.0035,0.007), vec3(0.004,0.008,0.016), hn);
  if (vRoof < 0.5) {
    // windows: rare, warm; now and then a whole floor is lit
    vec2 cell = vec2(vUv.x / 3.0, vUv.y / 3.6);
    vec2 id = floor(cell); vec2 f = fract(cell);
    float win = step(0.22,f.x)*step(f.x,0.78)*step(0.3,f.y)*step(f.y,0.74);
    float r = h21(id + vSeed * 91.7);
    float floorLit = step(0.968, h21(vec2(id.y * 1.37, vSeed * 53.1)));
    // the core district around the spire is more inhabited; the periphery stays dark
    float core = 1.0 - smoothstep(280.0, 700.0, d);
    float lit = max(step(0.91 - core * 0.11, r), floorLit * step(0.12, r)) * step(3.0, vUv.y) * step(vUv.y, vTop - 3.0);
    vec3 wc = mix(vec3(1.0,0.50,0.18), vec3(1.0,0.74,0.45), fract(r * 7.3));
    wc = mix(wc, vec3(0.55,0.8,1.0), step(0.94, fract(vSeed * 7.13 + r * 0.35)));
    float flick = 0.85 + 0.15 * sin(uTime * (0.3 + r * 2.0) + r * 60.0);
    col += win * lit * wc * 0.30 * flick;
    // floor slabs (barely there)
    float g = abs(fract(vUv.y / 3.6 + 0.5) - 0.5);
    col += tint * (1.0 - smoothstep(0.0, fwidth(vUv.y / 3.6) * 1.5, g)) * mix(0.006, 0.03, acc);
    // crown rim: a whisper on ordinary buildings, HDR on accent towers
    col += tint * smoothstep(vTop - 2.5, vTop, vUv.y) * mix(0.045, 2.8, acc);
    col += tint * acc * exp(-abs(vUv.y - (vTop - 9.0)) / 0.7) * 1.3;
    // holographic upload line climbing the facade (only really visible on accents)
    float climb = mod(uTime * 35.0 + vSeed * 900.0, vTop * 4.0 + 60.0);
    col += tint * exp(-abs(vUv.y - climb) / 1.2) * mix(0.025, 1.8, acc);
    // ground contact
    col += vec3(0.02,0.07,0.16) * (1.0 - smoothstep(0.0, 6.0, vUv.y)) * 0.12;
  } else {
    vec2 g = abs(fract(vW.xz / 6.0 + 0.5) - 0.5);
    col = vec3(0.003,0.005,0.010) + tint * (1.0 - smoothstep(0.0, 0.06, min(g.x, g.y))) * mix(0.008, 0.05, acc);
  }
  // fresnel rim (dim)
  vec3 V = normalize(cameraPosition - vW);
  float fres = pow(max(1.0 - abs(dot(normalize(vN), V)), 0.0), 3.0);
  col += vec3(0.02,0.05,0.11) * fres * 0.3;
  // radar scan wave
  vec2 sw = scanWave(d);
  col += vec3(0.3,0.9,1.0) * (sw.x * 1.4 * (0.25 + hn) + sw.y * 0.05);
  // construction glow during reveal
  col += vec3(0.2,0.7,1.0) * (1.0 - vGrow) * 0.5 * step(0.001, vGrow);
  col *= edgeFade(vW);
  gl_FragColor = vec4(applyFog(col, vW), 1.0);
}`;

const EDGE_VS = /* glsl */ `
attribute vec2 aC; attribute float aH; attribute vec3 color;
uniform float uReveal;
varying vec3 vW; varying vec3 vCol; varying float vH; varying float vGrow;
void main(){
  vec3 p = position;
  float grow = smoothstep(uReveal, uReveal - 260.0, length(aC));
  p.y *= max(grow, 0.0005);
  vec4 w = modelMatrix * vec4(p, 1.0);
  vW = w.xyz; vCol = color; vH = aH; vGrow = grow;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const EDGE_FS = /* glsl */ `
${GLSL_COMMON}
varying vec3 vW; varying vec3 vCol; varying float vH; varying float vGrow;
void main(){
  float d = length(vW.xz);
  float k = mix(0.12, 1.0, pow(clamp(vH, 0.0, 1.0), 1.6));
  vec2 sw = scanWave(d);
  vec3 col = vCol * k + vec3(0.3,0.9,1.0) * (sw.x * 1.3 + sw.y * 0.05);
  col *= edgeFade(vW) * step(0.001, vGrow);
  gl_FragColor = vec4(addFog(col, vW), 1.0);
}`;

function pickAccents(items) {
  // a handful of tall, well-spaced towers become the hot accents (cyan / magenta / amber)
  const cand = items.filter((it) => it.H > 90 && it.d > 160).sort((a, b) => b.H - a.H);
  const picked = [];
  for (const it of cand) {
    if (picked.length >= 6) break;
    if (picked.every((p) => Math.hypot(p.cx - it.cx, p.cz - it.cz) > 320)) picked.push(it);
  }
  picked.forEach((it, i) => { it.acc = [1, 2, 1, 3, 1, 2][i]; });
}

function buildBuildings(city, U) {
  const pos = [], uv = [], nrm = [], aC = [], aTop = [], aSeed = [], aRoof = [], aAcc = [];
  const ePos = [], eCol = [], eC = [], eH = [];
  const towers = [];
  const rnd = mulberry32(1337);
  const palette = [new THREE.Color(0.2, 0.75, 1.0), new THREE.Color(0.2, 0.75, 1.0), new THREE.Color(0.35, 0.5, 1.0), new THREE.Color(1.0, 0.3, 0.8), new THREE.Color(1.0, 0.65, 0.25)];
  const ACC_C = [null, new THREE.Color(0.25, 0.85, 1.0), new THREE.Color(1.0, 0.28, 0.78), new THREE.Color(1.0, 0.58, 0.18)];

  // pass 1: footprints + heights (same RNG order as before so the skyline is unchanged)
  const items = [];
  for (const b of city.buildings) {
    let pts = toPts(b.p);
    if (pts.length > 3) {
      const a = pts[0], z = pts[pts.length - 1];
      if (a[0] === z[0] && a[1] === z[1]) pts.pop();
    }
    if (pts.length < 3) continue;
    const [cx, cz] = centroid(pts);
    const d = Math.hypot(cx, cz);
    if (d > RADIUS || d < SPIRE_CLEARANCE) continue;
    const r = rnd();
    let h = b.h;
    if (!h) h = 7 + r * r * r * 42 + (r > 0.985 ? 45 : 0);
    const boost = 1 + 1.3 * Math.exp(-d / 480);
    const H = Math.min(h * 1.35 * boost, 520);
    const seed = rnd();
    items.push({ pts, cx, cz, d, H, seed, name: b.n, acc: 0 });
  }
  pickAccents(items);

  // pass 2: geometry
  for (const { pts, cx, cz, H, seed, name, acc } of items) {
    if (H > 90) {
      // rough inradius: nearest footprint vertex/edge midpoint to the centroid
      let rin = Infinity;
      for (let i = 0; i < pts.length; i++) {
        const p0 = pts[i], p1 = pts[(i + 1) % pts.length];
        rin = Math.min(rin, Math.hypot((p0[0] + p1[0]) / 2 - cx, (p0[1] + p1[1]) / 2 - cz));
      }
      towers.push({ x: cx, z: cz, h: H, name, acc, r: rin });
    }

    // walls
    let perim = 0;
    for (let i = 0; i < pts.length; i++) {
      const p0 = pts[i], p1 = pts[(i + 1) % pts.length];
      const dx = p1[0] - p0[0], dz = p1[1] - p0[1];
      const len = Math.hypot(dx, dz);
      if (len < 0.01) continue;
      let nx = dz / len, nz = -dx / len;
      const mx = (p0[0] + p1[0]) / 2 - cx, mz = (p0[1] + p1[1]) / 2 - cz;
      if (nx * mx + nz * mz < 0) { nx = -nx; nz = -nz; }
      const u0 = perim, u1 = perim + len;
      perim = u1;
      const quad = [
        [p0[0], 0, p0[1], u0, 0], [p1[0], 0, p1[1], u1, 0], [p1[0], H, p1[1], u1, H],
        [p0[0], 0, p0[1], u0, 0], [p1[0], H, p1[1], u1, H], [p0[0], H, p0[1], u0, H],
      ];
      for (const q of quad) {
        pos.push(q[0], q[1], q[2]); uv.push(q[3], q[4]); nrm.push(nx, 0, nz);
        aC.push(cx, cz); aTop.push(H); aSeed.push(seed); aRoof.push(0); aAcc.push(acc);
      }
    }
    // roof
    const contour = pts.map((p) => new THREE.Vector2(p[0], p[1]));
    let tris = [];
    try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch { tris = []; }
    for (const t of tris) {
      for (const k of t) {
        pos.push(pts[k][0], H, pts[k][1]); uv.push(0, H); nrm.push(0, 1, 0);
        aC.push(cx, cz); aTop.push(H); aSeed.push(seed); aRoof.push(1); aAcc.push(acc);
      }
    }
    // edges: vertical corners + crown outline. Quiet structure level, hot only on accents.
    const col = acc
      ? ACC_C[acc].clone().multiplyScalar(1.9)
      : palette[Math.floor(seed * palette.length)].clone().multiplyScalar(H > 60 ? 0.12 : 0.065);
    for (let i = 0; i < pts.length; i++) {
      const p0 = pts[i], p1 = pts[(i + 1) % pts.length];
      if (H > 25) {
        ePos.push(p0[0], 0, p0[1], p0[0], H, p0[1]); eH.push(0, 1);
        eCol.push(col.r, col.g, col.b, col.r, col.g, col.b); eC.push(cx, cz, cx, cz);
      }
      ePos.push(p0[0], H, p0[1], p1[0], H, p1[1]); eH.push(1, 1);
      eCol.push(col.r, col.g, col.b, col.r, col.g, col.b); eC.push(cx, cz, cx, cz);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('aC', new THREE.Float32BufferAttribute(aC, 2));
  g.setAttribute('aTop', new THREE.Float32BufferAttribute(aTop, 1));
  g.setAttribute('aSeed', new THREE.Float32BufferAttribute(aSeed, 1));
  g.setAttribute('aRoof', new THREE.Float32BufferAttribute(aRoof, 1));
  g.setAttribute('aAcc', new THREE.Float32BufferAttribute(aAcc, 1));
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    uniforms: U, vertexShader: BUILDING_VS, fragmentShader: BUILDING_FS, side: THREE.DoubleSide,
  }));

  const eg = new THREE.BufferGeometry();
  eg.setAttribute('position', new THREE.Float32BufferAttribute(ePos, 3));
  eg.setAttribute('color', new THREE.Float32BufferAttribute(eCol, 3));
  eg.setAttribute('aC', new THREE.Float32BufferAttribute(eC, 2));
  eg.setAttribute('aH', new THREE.Float32BufferAttribute(eH, 1));
  const edges = new THREE.LineSegments(eg, new THREE.ShaderMaterial({
    uniforms: U, vertexShader: EDGE_VS, fragmentShader: EDGE_FS,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));

  towers.sort((a, b) => b.h - a.h);
  return { mesh, edges, towers, count: aTop.length ? city.buildings.length : 0 };
}

// ---------------------------------------------------------------- roads
const ROAD_W = { motorway: 18, trunk: 16, primary: 12, secondary: 9, tertiary: 7, residential: 4.5, unclassified: 4.5, living_street: 3.5, service: 2.5 };
const ROAD_CLS = { motorway: 0, trunk: 0, primary: 0, secondary: 1, tertiary: 2, residential: 3, unclassified: 3, living_street: 3, service: 4 };

const ROAD_VS = /* glsl */ `
attribute float aU; attribute float aV; attribute float aCls; attribute float aSeed;
varying vec3 vW; varying float vU; varying float vV; varying float vCls; varying float vSeed;
void main(){
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz; vU = aU; vV = aV; vCls = aCls; vSeed = aSeed;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const ROAD_FS = /* glsl */ `
${GLSL_COMMON}
uniform float uReveal;
varying vec3 vW; varying float vU; varying float vV; varying float vCls; varying float vSeed;
void main(){
  float d = length(vW.xz);
  int c = int(vCls + 0.5);
  // arterials (c0) are the only focal roads; the rest is a quiet network
  vec3 base = c == 0 ? vec3(1.0,0.55,0.15) : c == 1 ? vec3(1.0,0.25,0.65) : c == 2 ? vec3(0.15,0.7,1.0) : c == 3 ? vec3(0.15,0.35,0.95) : vec3(0.1,0.2,0.55);
  float inten = c == 0 ? 0.19 : c == 1 ? 0.10 : c == 2 ? 0.055 : c == 3 ? 0.035 : 0.02;
  float av = abs(vV);
  float core = exp(-vV * vV * 3.0);
  float rim = smoothstep(0.7, 0.95, av) * (1.0 - smoothstep(0.95, 1.0, av));
  vec3 col = base * inten * (core * 0.45 + rim * 0.9);

  // long-exposure traffic: white heads one way, red tails the other (hot only on arterials)
  if (c <= 1) {
    float lane = smoothstep(0.08, 0.3, av) * (1.0 - smoothstep(0.62, 0.9, av));
    float sp = c == 0 ? 16.0 : 24.0;
    float speed = c == 0 ? 1.4 : 1.0;
    float ph = vV > 0.0 ? vU / sp - uTime * speed + vSeed * 13.0 : vU / sp + uTime * speed * 0.9 + vSeed * 7.0;
    float id = floor(ph); float f = fract(ph);
    float exists = step(c == 0 ? 0.55 : 0.7, h21(vec2(id, vSeed * 31.0 + sign(vV))));
    float streak = vV > 0.0 ? pow(max(f, 0.0), 7.0) * (1.0 - smoothstep(0.96, 1.0, f)) : pow(max(1.0 - f, 0.0), 7.0) * smoothstep(0.0, 0.04, f);
    vec3 tc = vV > 0.0 ? vec3(1.0,0.86,0.62) * 2.2 : vec3(1.0,0.10,0.06) * 2.2;
    col += tc * streak * exists * lane * (c == 0 ? 1.0 : 0.22);
  }
  // slow data pulses along the network
  float pulse = exp(-abs(fract(vU / 600.0 - uTime * 0.12 + vSeed) - 0.5) * 60.0);
  col += base * pulse * core * (c == 0 ? 0.6 : 0.1);
  vec2 sw = scanWave(d);
  col += vec3(0.4,0.95,1.0) * (sw.x * 1.4 + sw.y * 0.06) * core;

  col *= edgeFade(vW) * smoothstep(uReveal + 50.0, uReveal - 150.0, d);
  gl_FragColor = vec4(addFog(hdrByDist(col, vW, 0.6), vW), 1.0);
}`;

function buildRoads(city, U) {
  const pos = [], aU = [], aV = [], aCls = [], aSeed = [], idx = [];
  const rnd = mulberry32(7);
  let vi = 0;
  const roads = [];
  for (const r of city.roads) {
    const w = ROAD_W[r.t] ?? 3;
    const cls = ROAD_CLS[r.t] ?? 4;
    const y = 0.25 + (4 - cls) * 0.06;
    const pts = toPts(r.p);
    const seed = rnd();
    roads.push({ cls, pts, name: r.n });
    let u = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, z0] = pts[i], [x1, z1] = pts[i + 1];
      const dx = x1 - x0, dz = z1 - z0;
      const len = Math.hypot(dx, dz);
      if (len < 0.01) continue;
      if (Math.hypot(x0, z0) > RADIUS && Math.hypot(x1, z1) > RADIUS) { u += len; continue; }
      const tx = dx / len, tz = dz / len;
      const nx = -tz * w / 2, nz = tx * w / 2;
      const ex = tx * w * 0.3, ez = tz * w * 0.3; // extend to cover joints
      const ax = x0 - ex, az = z0 - ez, bx = x1 + ex, bz = z1 + ez;
      pos.push(ax + nx, y, az + nz, ax - nx, y, az - nz, bx + nx, y, bz + nz, bx - nx, y, bz - nz);
      aU.push(u, u, u + len, u + len);
      aV.push(1, -1, 1, -1);
      aCls.push(cls, cls, cls, cls);
      aSeed.push(seed, seed, seed, seed);
      idx.push(vi, vi + 1, vi + 2, vi + 1, vi + 3, vi + 2);
      vi += 4;
      u += len;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aU', new THREE.Float32BufferAttribute(aU, 1));
  g.setAttribute('aV', new THREE.Float32BufferAttribute(aV, 1));
  g.setAttribute('aCls', new THREE.Float32BufferAttribute(aCls, 1));
  g.setAttribute('aSeed', new THREE.Float32BufferAttribute(aSeed, 1));
  g.setIndex(idx);
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    uniforms: U, vertexShader: ROAD_VS, fragmentShader: ROAD_FS,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  }));
  mesh.renderOrder = 2;
  return { mesh, roads };
}

// ---------------------------------------------------------------- water & parks
const FLAT_VS = /* glsl */ `
varying vec3 vW;
void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const WATER_FS = /* glsl */ `
${GLSL_COMMON}
varying vec3 vW;
void main(){
  vec3 col = vec3(0.0, 0.003, 0.008);
  float n = vnoise(vec2(vW.x * 0.03, vW.z * 0.25 + uTime * 0.6)) * vnoise(vec2(vW.x * 0.11 + uTime * 0.2, vW.z * 0.05));
  float glint = pow(max(n, 0.0), 3.0);
  col += mix(vec3(0.1,0.5,1.0), vec3(1.0,0.5,0.2), step(0.5, vnoise(vW.xz * 0.004))) * glint * 0.16;
  vec2 g = abs(fract(vW.xz / 20.0 + 0.5) - 0.5);
  col += vec3(0.05,0.3,0.6) * (1.0 - smoothstep(0.0, 0.04, min(g.x, g.y))) * 0.02;

  // mirror streak of the Central Spire (axis at x=z=0, ~980 m) and its sky beam:
  // reflect the view ray off the water and measure how closely it passes the spire axis.
  vec3 I = normalize(vW - cameraPosition);
  vec3 R = vec3(I.x, -I.y, I.z);
  float rl = length(R.xz);
  if (rl > 1e-3 && R.y > 0.0) {
    vec2 rd = R.xz / rl;
    float s = -dot(vW.xz, rd);                         // horizontal distance to closest approach
    float lat = abs(vW.x * rd.y - vW.z * rd.x);        // horizontal miss distance
    float y = max(s, 0.0) * R.y / rl;                  // height of the ray at closest approach
    vec2 q = vec2(dot(vW.xz, vec2(-rd.y, rd.x)), s);   // streak-aligned coords
    float rip = vnoise(vec2(q.x * 0.05 + uTime * 0.3, q.y * 0.03)) - 0.5;
    float bands = smoothstep(0.3, 0.8, vnoise(vec2(q.x * 0.015, q.y * 0.09 - uTime * 1.2)));
    lat = abs(lat + rip * 40.0);
    float on = step(0.0, s);
    float spireK = smoothstep(0.0, 80.0, y) * (1.0 - smoothstep(880.0, 1000.0, y));
    float beamK = smoothstep(960.0, 1100.0, y) * exp(-max(y - 980.0, 0.0) / 3000.0);
    float spireHit = exp(-lat / (28.0 + s * 0.012));
    float beamHit = exp(-lat / (9.0 + s * 0.006));
    vec3 refl = vec3(0.25,0.7,1.25) * spireK * spireHit * 0.7 + vec3(0.45,0.85,1.5) * beamK * beamHit * 1.6;
    col += refl * on * (0.25 + 0.75 * bands);
  }
  col *= edgeFade(vW);
  gl_FragColor = vec4(applyFog(col, vW), 1.0);
}`;
const PARK_FS = /* glsl */ `
${GLSL_COMMON}
varying vec3 vW;
void main(){
  vec2 cell = fract(vW.xz / 5.0) - 0.5;
  float dotp = 1.0 - smoothstep(0.08, 0.16, length(cell));
  vec3 col = vec3(0.0, 0.007, 0.004) + vec3(0.1, 0.9, 0.45) * dotp * 0.035;
  col *= edgeFade(vW);
  gl_FragColor = vec4(applyFog(col, vW), 1.0);
}`;

function polysToGeometry(polys, y) {
  const pos = [];
  for (const flat of polys) {
    const pts = toPts(flat);
    if (pts.length < 3) continue;
    const contour = pts.map((p) => new THREE.Vector2(p[0], p[1]));
    let tris = [];
    try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch { continue; }
    for (const t of tris) for (const k of t) pos.push(pts[k][0], y, pts[k][1]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

function ribbon(flatPts, width, y) {
  const pts = toPts(flatPts);
  const pos = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, z0] = pts[i], [x1, z1] = pts[i + 1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 0.01) continue;
    const tx = (x1 - x0) / len, tz = (z1 - z0) / len;
    const nx = -tz * width / 2, nz = tx * width / 2, ex = tx * width * 0.5, ez = tz * width * 0.5;
    const a = [x0 - ex + nx, y, z0 - ez + nz], b = [x0 - ex - nx, y, z0 - ez - nz];
    const c = [x1 + ex + nx, y, z1 + ez + nz], d = [x1 + ex - nx, y, z1 + ez - nz];
    pos.push(...a, ...b, ...c, ...b, ...d, ...c);
  }
  return pos;
}

function buildWater(city, U) {
  const W = { 'Sông Sài Gòn': 260, 'Kênh Bến Nghé': 65, 'Kênh Thị Nghè': 50 };
  const pos = [];
  for (const r of city.rivers) pos.push(...ribbon(r.p, W[r.n] ?? 35, 0.15));
  const poly = polysToGeometry(city.water.map((w) => w.p), 0.15);
  const all = new Float32Array(pos.length + poly.attributes.position.array.length);
  all.set(pos); all.set(poly.attributes.position.array, pos.length);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(all, 3));
  const water = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: U, vertexShader: FLAT_VS, fragmentShader: WATER_FS, side: THREE.DoubleSide }));
  const parks = new THREE.Mesh(polysToGeometry(city.parks.map((p) => p.p), 0.1),
    new THREE.ShaderMaterial({ uniforms: U, vertexShader: FLAT_VS, fragmentShader: PARK_FS, side: THREE.DoubleSide }));
  return { water, parks };
}

// ---------------------------------------------------------------- ground
const GROUND_FS = /* glsl */ `
${GLSL_COMMON}
varying vec3 vW;
float gridLine(vec2 p, float s, float w){
  vec2 g = abs(fract(p / s + 0.5) - 0.5) * s;
  vec2 fw = fwidth(p) * w;
  vec2 l = 1.0 - smoothstep(vec2(0.0), fw, g);
  return max(l.x, l.y);
}
void main(){
  float d = length(vW.xz);
  float camD = length(cameraPosition - vW);
  float gf = smoothstep(3600.0, 600.0, camD);   // grid fades out with distance from the camera
  vec3 col = vec3(0.0012, 0.0025, 0.005);
  col += vec3(0.05,0.25,0.5) * gridLine(vW.xz, 50.0, 1.0) * 0.045 * gf;
  col += vec3(0.1,0.45,0.9) * gridLine(vW.xz, 250.0, 1.5) * 0.06 * gf;
  // concentric range rings with tick marks
  float rr = abs(fract(d / 250.0 + 0.5) - 0.5) * 250.0;
  col += vec3(0.15,0.6,1.0) * (1.0 - smoothstep(0.0, fwidth(d) * 1.5, rr)) * 0.07 * gf;
  float ang = atan(vW.z, vW.x);
  float ticks = step(0.85, fract(ang / 6.2831853 * 180.0));
  float ringR = abs(d - uR * 0.98);
  col += vec3(0.2,0.8,1.0) * (1.0 - smoothstep(0.0, 3.0, ringR)) * 0.3;
  col += vec3(0.2,0.8,1.0) * ticks * (1.0 - smoothstep(10.0, 40.0, abs(d - uR * 0.98 - 25.0))) * 0.1;
  // radar sweep
  float sweepA = mod(uTime * 0.45, 6.2831853);
  float da = mod(sweepA - ang + 6.2831853, 6.2831853);
  col += vec3(0.1,0.7,1.0) * exp(-da * 3.5) * 0.05 * step(d, uR);
  // scan wave: razor front + a fine grid that lights up in its wake
  vec2 sw = scanWave(d);
  float fine = gridLine(vW.xz, 25.0, 1.2);
  col += vec3(0.3,0.9,1.0) * (sw.x * 1.7 + sw.y * (0.02 + fine * 0.35)) * step(d, uR * 1.02);
  float fade = smoothstep(uR * 1.45, uR * 0.85, d);
  col *= fade;
  gl_FragColor = vec4(applyFog(col, vW), 1.0);
}`;

function buildGround(U) {
  const g = new THREE.PlaneGeometry(8000, 8000, 1, 1);
  g.rotateX(-Math.PI / 2);
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: U, vertexShader: FLAT_VS, fragmentShader: GROUND_FS }));
  m.renderOrder = -1;
  return m;
}

export function buildCity(city, U) {
  const group = new THREE.Group();
  const ground = buildGround(U);
  const { water, parks } = buildWater(city, U);
  const b = buildBuildings(city, U);
  const r = buildRoads(city, U);
  group.add(ground, parks, water, b.mesh, b.edges, r.mesh);
  return { group, towers: b.towers, roads: r.roads, stats: { buildings: city.buildings.length, roads: city.roads.length } };
}

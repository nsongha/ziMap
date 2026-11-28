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
const BUILDING_VS = /* glsl */ `
attribute vec2 aC; attribute float aTop; attribute float aSeed; attribute float aRoof;
uniform float uReveal;
varying vec3 vW; varying vec2 vUv; varying float vTop; varying float vSeed; varying float vRoof; varying vec3 vN; varying float vGrow;
void main(){
  vec3 p = position;
  float grow = smoothstep(uReveal, uReveal - 260.0, length(aC));
  p.y *= max(grow, 0.0005);
  vec4 w = modelMatrix * vec4(p, 1.0);
  vW = w.xyz; vUv = uv; vTop = aTop; vSeed = aSeed; vRoof = aRoof; vN = normal; vGrow = grow;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const BUILDING_FS = /* glsl */ `
${GLSL_COMMON}
uniform float uScan;
varying vec3 vW; varying vec2 vUv; varying float vTop; varying float vSeed; varying float vRoof; varying vec3 vN; varying float vGrow;
void main(){
  float d = length(vW.xz);
  float hn = clamp(vUv.y / max(vTop, 1.0), 0.0, 1.0);
  vec3 col = mix(vec3(0.010,0.018,0.040), vec3(0.025,0.060,0.120), hn);
  vec3 tint = mix(vec3(0.25,0.75,1.0), vec3(1.0,0.35,0.85), step(0.86, vSeed));
  if (vRoof < 0.5) {
    // windows
    vec2 cell = vec2(vUv.x / 3.0, vUv.y / 3.6);
    vec2 id = floor(cell); vec2 f = fract(cell);
    float win = step(0.2,f.x)*step(f.x,0.8)*step(0.28,f.y)*step(f.y,0.78);
    float r = h21(id + vSeed * 91.7);
    float lit = step(0.6, r) * step(3.0, vUv.y);
    vec3 wc = mix(vec3(1.0,0.62,0.28), vec3(0.45,0.82,1.0), step(0.45, fract(vSeed * 7.13 + r * 0.35)));
    float flick = 0.7 + 0.3 * sin(uTime * (0.3 + r * 2.0) + r * 60.0);
    col += win * lit * wc * 0.75 * flick * (0.35 + hn);
    // floor slabs
    float g = abs(fract(vUv.y / 3.6 + 0.5) - 0.5);
    col += tint * (1.0 - smoothstep(0.0, fwidth(vUv.y / 3.6) * 1.5, g)) * 0.05;
    // crown rim
    col += tint * smoothstep(vTop - 2.0, vTop, vUv.y) * 0.9;
    // base glow
    col += vec3(0.1,0.35,0.8) * (1.0 - smoothstep(0.0, 10.0, vUv.y)) * 0.18;
    // holographic upload line climbing the facade
    float climb = mod(uTime * 35.0 + vSeed * 900.0, vTop * 4.0 + 60.0);
    col += tint * exp(-abs(vUv.y - climb) / 1.2) * 0.45;
  } else {
    vec2 g = abs(fract(vW.xz / 6.0 + 0.5) - 0.5);
    col = vec3(0.012,0.025,0.05) + tint * (1.0 - smoothstep(0.0, 0.06, min(g.x, g.y))) * 0.05;
  }
  // fresnel rim
  vec3 V = normalize(cameraPosition - vW);
  float fres = pow(max(1.0 - abs(dot(normalize(vN), V)), 0.0), 3.0);
  col += vec3(0.05,0.16,0.35) * fres * 0.7;
  // radar scan wave
  float band = exp(-abs(d - uScan) / 14.0);
  col += vec3(0.3,0.9,1.0) * band * (0.25 + hn) * 0.9;
  // construction glow during reveal
  col += vec3(0.2,0.7,1.0) * (1.0 - vGrow) * 0.6 * step(0.001, vGrow);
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
uniform float uScan;
varying vec3 vW; varying vec3 vCol; varying float vH; varying float vGrow;
void main(){
  float d = length(vW.xz);
  float k = mix(0.08, 1.0, pow(clamp(vH, 0.0, 1.0), 1.6));
  k += exp(-abs(d - uScan) / 18.0) * 1.5;
  vec3 col = vCol * k * edgeFade(vW) * step(0.001, vGrow);
  gl_FragColor = vec4(addFog(col, vW), 1.0);
}`;

function buildBuildings(city, U) {
  const pos = [], uv = [], nrm = [], aC = [], aTop = [], aSeed = [], aRoof = [];
  const ePos = [], eCol = [], eC = [], eH = [];
  const towers = [];
  const rnd = mulberry32(1337);
  const palette = [new THREE.Color(0.2, 0.75, 1.0), new THREE.Color(0.2, 0.75, 1.0), new THREE.Color(0.35, 0.5, 1.0), new THREE.Color(1.0, 0.3, 0.8), new THREE.Color(1.0, 0.65, 0.25)];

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
    if (H > 90) towers.push({ x: cx, z: cz, h: H, name: b.n });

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
        aC.push(cx, cz); aTop.push(H); aSeed.push(seed); aRoof.push(0);
      }
    }
    // roof
    const contour = pts.map((p) => new THREE.Vector2(p[0], p[1]));
    let tris = [];
    try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch { tris = []; }
    for (const t of tris) {
      for (const k of t) {
        pos.push(pts[k][0], H, pts[k][1]); uv.push(0, H); nrm.push(0, 1, 0);
        aC.push(cx, cz); aTop.push(H); aSeed.push(seed); aRoof.push(1);
      }
    }
    // edges: vertical corners + crown outline
    const col = palette[Math.floor(seed * palette.length)].clone().multiplyScalar(H > 60 ? 1.1 : 0.55);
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
uniform float uScan;
varying vec3 vW; varying float vU; varying float vV; varying float vCls; varying float vSeed;
void main(){
  float d = length(vW.xz);
  int c = int(vCls + 0.5);
  vec3 base = c == 0 ? vec3(1.0,0.55,0.15) : c == 1 ? vec3(1.0,0.2,0.65) : c == 2 ? vec3(0.15,0.75,1.0) : c == 3 ? vec3(0.15,0.35,0.95) : vec3(0.1,0.2,0.55);
  float inten = c == 0 ? 0.65 : c == 1 ? 0.6 : c == 2 ? 0.42 : c == 3 ? 0.26 : 0.12;
  float av = abs(vV);
  float core = exp(-vV * vV * 3.0);
  float rim = smoothstep(0.7, 0.95, av) * (1.0 - smoothstep(0.95, 1.0, av));
  vec3 col = base * inten * (core * 0.6 + rim * 0.8);

  // long-exposure traffic: white heads one way, red tails the other
  if (c <= 2) {
    float lane = smoothstep(0.08, 0.3, av) * (1.0 - smoothstep(0.62, 0.9, av));
    float sp = c == 0 ? 16.0 : 22.0;
    float speed = c == 0 ? 1.4 : 1.0;
    float ph = vV > 0.0 ? vU / sp - uTime * speed + vSeed * 13.0 : vU / sp + uTime * speed * 0.9 + vSeed * 7.0;
    float id = floor(ph); float f = fract(ph);
    float exists = step(c == 0 ? 0.35 : 0.55, h21(vec2(id, vSeed * 31.0 + sign(vV))));
    float streak = vV > 0.0 ? pow(max(f, 0.0), 7.0) * (1.0 - smoothstep(0.96, 1.0, f)) : pow(max(1.0 - f, 0.0), 7.0) * smoothstep(0.0, 0.04, f);
    vec3 tc = vV > 0.0 ? vec3(1.0,0.88,0.65) * 1.9 : vec3(1.0,0.12,0.08) * 1.6;
    col += tc * streak * exists * lane;
  }
  // slow data pulses along the network
  float pulse = exp(-abs(fract(vU / 600.0 - uTime * 0.12 + vSeed) - 0.5) * 60.0);
  col += base * pulse * core * (c <= 2 ? 1.2 : 0.6);
  col += vec3(0.4,0.95,1.0) * exp(-abs(d - uScan) / 10.0) * core * 0.8;

  col *= edgeFade(vW) * smoothstep(uReveal + 50.0, uReveal - 150.0, d);
  gl_FragColor = vec4(addFog(col, vW), 1.0);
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
  vec3 col = vec3(0.0, 0.02, 0.045);
  float n = vnoise(vec2(vW.x * 0.03, vW.z * 0.25 + uTime * 0.6)) * vnoise(vec2(vW.x * 0.11 + uTime * 0.2, vW.z * 0.05));
  float glint = pow(max(n, 0.0), 3.0);
  col += mix(vec3(0.1,0.5,1.0), vec3(1.0,0.5,0.2), step(0.5, vnoise(vW.xz * 0.004))) * glint * 0.9;
  vec2 g = abs(fract(vW.xz / 20.0 + 0.5) - 0.5);
  col += vec3(0.05,0.3,0.6) * (1.0 - smoothstep(0.0, 0.04, min(g.x, g.y))) * 0.12;
  col += vec3(0.0,0.25,0.5) * (0.5 + 0.5 * sin(vW.z * 0.08 - uTime * 2.0)) * 0.04;
  col *= edgeFade(vW);
  gl_FragColor = vec4(applyFog(col, vW), 1.0);
}`;
const PARK_FS = /* glsl */ `
${GLSL_COMMON}
varying vec3 vW;
void main(){
  vec2 cell = fract(vW.xz / 5.0) - 0.5;
  float dotp = 1.0 - smoothstep(0.08, 0.16, length(cell));
  vec3 col = vec3(0.0, 0.035, 0.02) + vec3(0.1, 0.9, 0.45) * dotp * 0.18;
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
uniform float uScan;
varying vec3 vW;
float gridLine(vec2 p, float s, float w){
  vec2 g = abs(fract(p / s + 0.5) - 0.5) * s;
  vec2 fw = fwidth(p) * w;
  vec2 l = 1.0 - smoothstep(vec2(0.0), fw, g);
  return max(l.x, l.y);
}
void main(){
  float d = length(vW.xz);
  vec3 col = vec3(0.004, 0.01, 0.022);
  col += vec3(0.05,0.25,0.5) * gridLine(vW.xz, 50.0, 1.0) * 0.18;
  col += vec3(0.1,0.45,0.9) * gridLine(vW.xz, 250.0, 1.5) * 0.25;
  // concentric range rings with tick marks
  float rr = abs(fract(d / 250.0 + 0.5) - 0.5) * 250.0;
  col += vec3(0.15,0.6,1.0) * (1.0 - smoothstep(0.0, fwidth(d) * 1.5, rr)) * 0.35;
  float ang = atan(vW.z, vW.x);
  float ticks = step(0.85, fract(ang / 6.2831853 * 180.0));
  float ringR = abs(d - uR * 0.98);
  col += vec3(0.2,0.8,1.0) * (1.0 - smoothstep(0.0, 3.0, ringR)) * 1.2;
  col += vec3(0.2,0.8,1.0) * ticks * (1.0 - smoothstep(10.0, 40.0, abs(d - uR * 0.98 - 25.0))) * 0.5;
  // radar sweep
  float sweepA = mod(uTime * 0.45, 6.2831853);
  float da = mod(sweepA - ang + 6.2831853, 6.2831853);
  col += vec3(0.1,0.7,1.0) * exp(-da * 3.5) * 0.22 * step(d, uR);
  // scan ring
  col += vec3(0.3,0.9,1.0) * exp(-abs(d - uScan) / 8.0) * 0.8;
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

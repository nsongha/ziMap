// Turns the baked OSM json into a neon hologram city:
// extruded buildings with crisp screen-space outlines, a colour-coded road network
// (edge lines, centre marks, curbs, crosswalks), a deep reflective river, parks and a
// cartographic ground (contours, graticule, contact shadows, warm core).
import * as THREE from 'three';
import { GLSL_COMMON, RADIUS, mulberry32 } from './util.js';

const SPIRE_CLEARANCE = 70;

const toPts = (flat) => {
  const pts = [];
  for (let i = 0; i < flat.length; i += 2) pts.push([flat[i], flat[i + 1]]);
  return pts;
};
const sm = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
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
  float core = 1.0 - smoothstep(250.0, 800.0, d);
  // blue-black body palette with a per-building hue/value offset (navy / ink / teal / indigo)
  float hs = fract(vSeed * 7.77), vs = fract(vSeed * 3.31);
  vec3 base = hs < 0.4 ? vec3(0.010,0.017,0.042) : hs < 0.65 ? vec3(0.008,0.013,0.030)
            : hs < 0.85 ? vec3(0.005,0.021,0.032) : vec3(0.015,0.012,0.042);
  base *= 0.7 + 0.6 * vs;
  // aerial perspective by camera distance: far buildings lighten upward into a hazy blue and
  // recede; near ones darken upward and read as solid silhouettes in front of them
  float far = smoothstep(450.0, 1800.0, length(cameraPosition - vW));
  vec3 bottom = base * mix(1.0, 0.8, far);
  vec3 top = mix(base * 0.5, base * 1.5 + vec3(0.008, 0.02, 0.045), far);
  vec3 col = mix(bottom, top, hn) * (0.85 + 0.45 * core);
  // key light: walls separate by orientation, roofs lighter
  if (vRoof < 0.5) col *= 0.6 + 0.75 * max(dot(normalize(vN.xz + 1e-5), vec2(-0.55, 0.83)), 0.0);
  else col *= 1.5;
  // "crystal" towers: fully lit pale cyan / white glass, more of them toward the core
  float cc = 1.0 - smoothstep(150.0, 600.0, d);   // concentrated right around the spire, rare at mid-distance
  float crystal = step(80.0, vTop) * step(fract(vSeed * 29.31), 0.03 + 0.4 * cc * cc) * (1.0 - acc);
  if (vRoof < 0.5) {
    // windows: rare, warm; now and then a whole floor is lit
    vec2 cell = vec2(vUv.x / 3.0, vUv.y / 3.6);
    vec2 id = floor(cell); vec2 f = fract(cell);
    float win = step(0.22,f.x)*step(f.x,0.78)*step(0.3,f.y)*step(f.y,0.74);
    float r = h21(id + vSeed * 91.7);
    float floorLit = step(0.962, h21(vec2(id.y * 1.37, vSeed * 53.1)));
    // lively but crisp: ~20% of windows lit, ~35% in the core district; amber / white / cyan
    float glass = step(0.8, fract(vSeed * 13.7));            // ~20% cyan glass curtain-wall towers
    float lit = max(step(0.78 - core * 0.30, r), floorLit * step(0.12, r)) * step(3.0, vUv.y) * step(vUv.y, vTop - 3.0);
    float wsel = fract(r * 7.3 + vSeed * 3.1);
    vec3 wc = wsel < 0.55 ? mix(vec3(1.0,0.52,0.18), vec3(1.0,0.76,0.45), fract(r * 17.0))
            : wsel < 0.8 ? vec3(0.92,0.94,1.0) : vec3(0.4,0.82,1.0);
    wc = mix(wc, vec3(0.55,0.9,1.0), glass * 0.6);
    wc = mix(wc, vec3(1.0,0.55,0.18), core * (1.0 - smoothstep(0.15, 0.5, hn)) * 0.7);   // warm low floors in the core
    float flick = 0.85 + 0.15 * sin(uTime * (0.3 + r * 2.0) + r * 60.0);
    col += win * lit * wc * 0.30 * flick;
    // glass towers: faint cyan mullions
    float mul = 1.0 - smoothstep(0.0, fwidth(vUv.x / 3.0) * 1.5, abs(fract(vUv.x / 3.0 + 0.5) - 0.5));
    col += vec3(0.2,0.65,1.0) * mul * mix(0.012, 0.05, glass);
    // floor lines: every building reads as a lit volume
    float g = abs(fract(vUv.y / 3.6 + 0.5) - 0.5);
    float slab = 1.0 - smoothstep(0.0, fwidth(vUv.y / 3.6) * 1.5, g);
    col += mix(vec3(0.15,0.5,0.9), tint, acc) * slab * mix(0.025, 0.05, acc);
    // crystal towers: glowing pale glass with bright floor bands, hottest near the crown
    float cm = 1.0 - smoothstep(0.0, fwidth(vUv.x / 1.5) * 1.5, abs(fract(vUv.x / 1.5 + 0.5) - 0.5));
    // ice-blue glass: deep blue at the base -> cyan up high; crisp bands brighten to cyan-white near the crown
    col += crystal * (mix(vec3(0.04,0.2,0.75), vec3(0.2,0.8,1.0), hn) * (0.012 + 0.07 * hn * hn + cm * 0.035)
                    + mix(vec3(0.1,0.55,1.0), vec3(0.65,0.95,1.0), hn * hn) * slab * (0.12 + 0.2 * hn));
    // warm uplight on facades near the golden core
    col += vec3(1.0,0.55,0.18) * exp(-vUv.y / 28.0) * core * core * 0.09;
    // crown rim: a whisper on ordinary buildings, HDR on accent towers
    col += mix(tint, vec3(0.55,0.9,1.0), crystal) * smoothstep(vTop - 2.5, vTop, vUv.y) * mix(mix(0.06, 1.6, crystal), 2.8, acc);
    col += tint * acc * exp(-abs(vUv.y - (vTop - 9.0)) / 0.7) * 1.3;
    // holographic upload line climbing the facade (only really visible on accents)
    float climb = mod(uTime * 35.0 + vSeed * 900.0, vTop * 4.0 + 60.0);
    col += tint * exp(-abs(vUv.y - climb) / 1.2) * mix(0.025, 1.8, acc);
    // ground contact
    col += vec3(0.02,0.07,0.16) * (1.0 - smoothstep(0.0, 6.0, vUv.y)) * 0.12;
  } else {
    vec2 g = abs(fract(vW.xz / 6.0 + 0.5) - 0.5);
    col = vec3(0.006,0.012,0.024) * (0.8 + core) + tint * (1.0 - smoothstep(0.0, 0.06, min(g.x, g.y))) * mix(0.012, 0.05, acc)
        + vec3(0.15,0.55,1.0) * crystal * 0.05;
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

// ---------------------------------------------------------------- screen-space outlines
// Instanced camera-facing quads with a constant pixel width (+1 px of AA), so architecture stays
// crisp at any distance instead of turning into 1-px mush. kind 0 = vertical building corner
// (silhouette-aware: brighter when exactly one adjacent wall faces the camera), 1 = roofline
// (brightest), 2 = ground linework (banks, park borders).
const FAT_VS = /* glsl */ `
${GLSL_COMMON}
uniform float uReveal; uniform vec2 uRes; uniform float uPx;
attribute vec3 aA; attribute vec3 aB; attribute vec3 aCol; attribute vec4 aMeta; attribute vec4 aNN;
varying vec3 vCol; varying float vS; varying float vHW;
void main(){
  float kind = aMeta.x;
  float grow = kind < 1.5 ? smoothstep(uReveal, uReveal - 260.0, length(aMeta.yz))
                          : smoothstep(uReveal + 50.0, uReveal - 150.0, length(aA.xz));
  vec3 A = aA, B = aB;
  if (kind < 1.5) { A.y *= max(grow, 0.0005); B.y *= max(grow, 0.0005); }
  vec3 P = mix(A, B, position.x);
  mat4 mv = viewMatrix * modelMatrix;
  vec4 vA = mv * vec4(A, 1.0), vB = mv * vec4(B, 1.0);
  // clip against a near plane in view space so segments passing the camera don't flip
  float zn = -6.0;
  if (vA.z > zn && vB.z > zn) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vCol = vec3(0.0); vS = 0.0; vHW = 1.0; return; }
  if (vA.z > zn) vA = mix(vA, vB, (vA.z - zn) / (vA.z - vB.z));
  if (vB.z > zn) vB = mix(vB, vA, (vB.z - zn) / (vB.z - vA.z));
  // pull toward the camera a touch so the outline wins the depth test against its own faces
  vA.xyz *= 1.0 - (0.35 + 0.0012 * -vA.z) / max(length(vA.xyz), 1.0);
  vB.xyz *= 1.0 - (0.35 + 0.0012 * -vB.z) / max(length(vB.xyz), 1.0);
  vec4 cA = projectionMatrix * vA, cB = projectionMatrix * vB;
  vec2 sA = cA.xy / cA.w * uRes * 0.5, sB = cB.xy / cB.w * uRes * 0.5;
  vec2 d = sB - sA; float lenPx = length(d);
  vec2 dir = lenPx > 1e-4 ? d / lenPx : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);

  vec3 V = cameraPosition - P;
  float k = 1.0, wpx = aMeta.w;
  if (kind < 0.5) {
    vec2 h = normalize(V.xz + 1e-4);
    float sil = step(dot(aNN.xy, h) * dot(aNN.zw, h), 0.0);
    k = mix(0.2, 0.62, sil) * mix(0.28, 1.0, position.x);   // quieter toward the street
    wpx *= mix(1.0, 1.3, sil);
    k *= smoothstep(2.0, 8.0, lenPx);                        // declutter edges that are tiny on screen
  } else if (kind < 1.5) {
    k *= smoothstep(1.5, 5.0, lenPx);
  }
  vec3 col = aCol * k;
  if (kind < 1.5) {
    vec2 sw = scanWave(length(P.xz));
    col += vec3(0.3,0.9,1.0) * (sw.x * 1.3 + sw.y * 0.05);
  }
  float camD = length(V);
  col *= edgeFade(P) * (1.0 - 0.55 * fogF(P)) * mix(1.0, 0.6, smoothstep(1400.0, 3400.0, camD)) * step(0.001, grow);
  vCol = col;
  float hw = wpx * uPx * 0.5;
  vHW = hw;
  vS = position.y * (hw + 1.0);
  vec4 c = position.x < 0.5 ? cA : cB;
  c.xy += nrm * vS / (uRes * 0.5) * c.w;
  gl_Position = c;
}`;
const FAT_FS = /* glsl */ `
varying vec3 vCol; varying float vS; varying float vHW;
void main(){
  float cov = 1.0 - smoothstep(vHW - 0.5, vHW + 0.5, abs(vS));
  gl_FragColor = vec4(vCol * cov, 1.0);
}`;

function lineSet() {
  const L = { A: [], B: [], col: [], meta: [], nn: [] };
  L.add = (ax, ay, az, bx, by, bz, c, kind, cx, cz, wpx, nn) => {
    L.A.push(ax, ay, az); L.B.push(bx, by, bz); L.col.push(c.r, c.g, c.b); L.meta.push(kind, cx, cz, wpx);
    if (nn) L.nn.push(nn[0], nn[1], nn[2], nn[3]); else L.nn.push(0, 0, 0, 0);
  };
  return L;
}

function fatLines(L, U, renderOrder = 3) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0], 3));
  g.setIndex([0, 2, 1, 1, 2, 3]);
  g.setAttribute('aA', new THREE.InstancedBufferAttribute(new Float32Array(L.A), 3));
  g.setAttribute('aB', new THREE.InstancedBufferAttribute(new Float32Array(L.B), 3));
  g.setAttribute('aCol', new THREE.InstancedBufferAttribute(new Float32Array(L.col), 3));
  g.setAttribute('aMeta', new THREE.InstancedBufferAttribute(new Float32Array(L.meta), 4));
  g.setAttribute('aNN', new THREE.InstancedBufferAttribute(new Float32Array(L.nn), 4));
  g.instanceCount = L.A.length / 3;
  const res = new THREE.Vector2(1920, 1080);
  const LU = { ...U, uRes: { value: res }, uPx: { value: 1 } };
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({
    uniforms: LU, vertexShader: FAT_VS, fragmentShader: FAT_FS, side: THREE.DoubleSide,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = renderOrder;
  // keep the pixel maths in the render target's real pixels (pixel ratio included)
  mesh.onBeforeRender = (renderer) => { renderer.getDrawingBufferSize(res); LU.uPx.value = renderer.getPixelRatio(); };
  return mesh;
}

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
  const EL = lineSet();
  const ao = { pos: [], t: [], c: [] };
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
    const wn = new Array(pts.length).fill(null);
    for (let i = 0; i < pts.length; i++) {
      const p0 = pts[i], p1 = pts[(i + 1) % pts.length];
      const dx = p1[0] - p0[0], dz = p1[1] - p0[1];
      const len = Math.hypot(dx, dz);
      if (len < 0.01) continue;
      let nx = dz / len, nz = -dx / len;
      const mx = (p0[0] + p1[0]) / 2 - cx, mz = (p0[1] + p1[1]) / 2 - cz;
      if (nx * mx + nz * mz < 0) { nx = -nx; nz = -nz; }
      wn[i] = [nx, nz];
      // contact-shadow skirt on the ground in front of this wall
      const S = Math.min(12, Math.max(4, H * 0.15));
      const q0 = [p0[0], p0[1], 0], q1 = [p1[0], p1[1], 0], q2 = [p1[0] + nx * S, p1[1] + nz * S, 1], q3 = [p0[0] + nx * S, p0[1] + nz * S, 1];
      for (const q of [q0, q1, q2, q0, q2, q3]) { ao.pos.push(q[0], 0.2, q[1]); ao.t.push(q[2]); ao.c.push(cx, cz); }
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
    // outlines: roofline brightest, vertical corners quieter (silhouette corners brighter, see FAT_VS).
    // Ice cyan -> ice white with height, warming toward gold in the core; accents stay HDR.
    const d = Math.hypot(cx, cz);
    const hk = sm(30, 180, H), ck = 1 - sm(250, 800, d);
    const col = acc ? ACC_C[acc].clone().multiplyScalar(1.9)
      : new THREE.Color(0.55 + 0.25 * hk, 0.8 + 0.12 * hk, 1.0).lerp(new THREE.Color(1.0, 0.84, 0.58), ck * 0.45)
        .multiplyScalar(0.34 * (0.7 + 0.6 * hk) * (1 + 0.35 * ck) * (H < 12 ? 0.6 : 1));
    for (let i = 0; i < pts.length; i++) {
      const p0 = pts[i], p1 = pts[(i + 1) % pts.length];
      if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) > 0.8) EL.add(p0[0], H, p0[1], p1[0], H, p1[1], col, 1, cx, cz, 1.4);
      const na = wn[(i + pts.length - 1) % pts.length], nb = wn[i];
      if (H > 14 && na && nb) EL.add(p0[0], 0, p0[1], p0[0], H, p0[1], col, 0, cx, cz, 1.1, [na[0], na[1], nb[0], nb[1]]);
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

  const edges = fatLines(EL, U, 3);

  // contact shadows: multiply-blended skirts that seat every building on the ground
  const ag = new THREE.BufferGeometry();
  ag.setAttribute('position', new THREE.Float32BufferAttribute(ao.pos, 3));
  ag.setAttribute('aT', new THREE.Float32BufferAttribute(ao.t, 1));
  ag.setAttribute('aC', new THREE.Float32BufferAttribute(ao.c, 2));
  const aoMesh = new THREE.Mesh(ag, new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor,
    vertexShader: `uniform float uReveal; attribute float aT; attribute vec2 aC; varying float vT; varying float vG;
      void main(){ vT = aT; vG = smoothstep(uReveal, uReveal - 260.0, length(aC)); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying float vT; varying float vG;
      void main(){ float f = mix(0.18, 1.0, smoothstep(0.0, 1.0, vT)); gl_FragColor = vec4(vec3(mix(1.0, f, vG)), 1.0); }`,
  }));
  aoMesh.renderOrder = 1;

  towers.sort((a, b) => b.h - a.h);
  return { mesh, edges, ao: aoMesh, towers, count: aTop.length ? city.buildings.length : 0 };
}

// ---------------------------------------------------------------- roads
const ROAD_W = { motorway: 18, trunk: 16, primary: 12, secondary: 9, tertiary: 7, residential: 4.5, unclassified: 4.5, living_street: 3.5, service: 2.5 };
const ROAD_CLS = { motorway: 0, trunk: 0, primary: 0, secondary: 1, tertiary: 2, residential: 3, unclassified: 3, living_street: 3, service: 4 };

const ROAD_VS = /* glsl */ `
attribute float aU; attribute float aM; attribute float aCls; attribute vec2 aWid; attribute vec2 aLane; attribute vec2 aMed;
varying vec3 vW; varying float vU; varying float vM; varying float vCls; varying vec2 vWid; varying vec2 vLane; varying vec2 vMed;
void main(){
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz; vU = aU; vM = aM; vCls = aCls; vWid = aWid; vLane = aLane; vMed = aMed;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
// Colour-coded hierarchy (reference hues): arterials magenta-pink, secondaries cyan, tertiaries
// violet, residential teal, service faint; every class warms to amber/gold in the core.
// Real carriageways: width from OSM lanes, lane dividers at the real count, centre line on two-way
// roads, and dual carriageways (paired one-way ways) drawn as ONE road with a median island:
// outer edge lines only on the outside, a crisp pale kerb + dark hatched island in the middle.
// Glow lives on the outer edge lines; lane interiors stay dark so vehicle lights pop.
const ROAD_FS = /* glsl */ `
${GLSL_COMMON}
uniform float uReveal;
varying vec3 vW; varying float vU; varying float vM; varying float vCls; varying vec2 vWid; varying vec2 vLane; varying vec2 vMed;
float hline(float x, float c, float wpx, float px){ return 1.0 - smoothstep(wpx * 0.5 * px, (wpx * 0.5 + 1.0) * px, abs(x - c)); }
void main(){
  float d = length(vW.xz);
  int c = int(vCls + 0.5);
  float hw = vWid.x, ow = vWid.y;
  float sm = vM;                                   // signed metres from the carriageway centre line
  float m = abs(sm);
  float px = max(fwidth(sm), 1e-4);                // metres per pixel
  float legible = smoothstep(3.0, 12.0, 2.0 * hw / px);
  float medSide = (vMed.x != 0.0 && sign(sm) == vMed.x) ? 1.0 : 0.0;   // this half faces the median
  float conn = step(1.5, vLane.y);                  // short connector across another road: no glowing edges
  float oneway = mod(vLane.y, 2.0);
  vec3 hue; float edgeK, centreK, curbK;
  if (c == 0)      { hue = vec3(1.0,0.22,0.68); edgeK = 0.65; centreK = 0.2;  curbK = 0.025; }
  else if (c == 1) { hue = vec3(0.2,0.85,1.0);  edgeK = 0.55; centreK = 0.14; curbK = 0.025; }
  else if (c == 2) { hue = vec3(0.55,0.45,1.0); edgeK = 0.38; centreK = 0.08; curbK = 0.03; }
  else if (c == 3) { hue = vec3(0.15,0.65,0.85); edgeK = 0.17; centreK = 0.0; curbK = 0.016; }
  else             { hue = vec3(0.2,0.45,0.75); edgeK = 0.07; centreK = 0.0;  curbK = 0.0; }
  float core = 1.0 - smoothstep(280.0, 760.0, d);
  hue = mix(hue, vec3(1.0,0.64,0.2), core * (c <= 2 ? 0.9 : 0.7));
  edgeK *= 1.0 + 0.5 * core;
  if (c <= 1) edgeK *= 0.85 + 0.15 * sin(vU / 160.0 - uTime * 0.5);   // slow breathing, no dashes
  float surf = 1.0 - smoothstep(hw - px, hw, m);
  vec3 col = hue * edgeK * 0.05 * surf;                                // dark tinted asphalt
  // outer edge: crisp line + soft inner falloff; on the median side a quiet pale kerb instead
  float edge = hline(m, hw - 0.45, 1.3, px);
  float inner = exp(-max(hw - m, 0.0) / max(hw * 0.12, 0.5)) * surf;
  col += hue * edgeK * (edge * legible + inner * 0.18) * (1.0 - medSide) * (1.0 - 0.85 * conn);
  col += vec3(0.62,0.72,0.85) * 0.09 * hline(m, hw + 0.15, 1.1, px) * medSide * legible;
  // far away: the road collapses to a coloured line of the same energy
  col += hue * edgeK * surf * (1.0 - legible);
  // lane markings at the real lane count
  float lanes = max(vLane.x, 1.0);
  float dash = step(0.5, fract(vU / 8.0));
  vec3 laneC = vec3(0.72,0.78,0.9) * 0.07;
  float marks = 0.0;
  if (oneway > 0.5) {
    // one-way: dashed dividers between lanes
    float lw = 2.0 * hw / lanes;
    float k = (sm + hw) / lw;                     // lane coordinate 0..lanes
    float kk = floor(k + 0.5);
    marks = hline((k - kk) * lw, 0.0, 1.0, px) * step(0.5, kk) * step(kk, lanes - 0.5) * dash;
  } else {
    // two-way: solid centre line (double on wide roads) + dashed dividers when lanes > 2
    float dbl = step(3.5, lanes) + (c <= 1 ? 1.0 : 0.0);
    float centre = dbl > 0.5 ? max(hline(m, 0.22, 0.9, px), 0.0) : hline(m, 0.0, 1.0, px);
    col += hue * max(centreK, 0.05) * centre * legible;
    float nd = floor(lanes * 0.5);
    if (nd > 1.5) {
      float lw = hw / nd;
      float k = m / lw, kk = floor(k + 0.5);
      marks = hline((k - kk) * lw, 0.0, 1.0, px) * step(0.5, kk) * step(kk, nd - 0.5) * dash;
    }
  }
  col += laneC * marks * surf * legible;
  // outside: sidewalk band + curb hairline; median side: dark island with a hatched, planted look
  float outside = step(hw, m);
  float walk = outside * (1.0 - medSide) * (1.0 - smoothstep(ow - px, ow, m));
  col += vec3(0.55,0.65,0.8) * curbK * (hline(m, ow - 0.6, 1.0, px) * legible + 0.08 * walk);
  float island = outside * medSide * (1.0 - smoothstep(vMed.y - px, vMed.y, m));
  float hatch = step(0.82, fract((vU + m * 1.0) / 4.0));
  float plant = smoothstep(0.45, 0.75, vnoise(vec2(vU * 0.25, m * 0.5)));
  col += island * (vec3(0.004, 0.009, 0.007) + vec3(0.3,0.55,0.5) * hatch * 0.025 * legible + vec3(0.1,0.6,0.3) * plant * 0.03 * legible);
  // wet-asphalt sheen near the spire
  col += vec3(0.25,0.55,1.0) * 0.02 * exp(-d / 320.0) * surf * smoothstep(0.35, 0.8, vnoise(vec2(vU * 0.05, sm * 0.3)));
  // radar scan wave
  vec2 sw = scanWave(d);
  col += vec3(0.4,0.95,1.0) * (sw.x * 1.2 + sw.y * 0.05) * surf;
  col *= edgeFade(vW) * smoothstep(uReveal + 50.0, uReveal - 150.0, d);
  gl_FragColor = vec4(addFog(col, vW), 1.0);
}`;
const maxBlend = () => ({
  transparent: true, depthWrite: false, side: THREE.DoubleSide,
  // max blending: overlapping ribbons at junctions don't double up; ground below is darker anyway
  blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendEquationAlpha: THREE.MaxEquation,
});

const LANE_W = 3.2, SHOULDER = 1.0;
/** carriageway width (m): from OSM lanes when tagged, else by class */
export const roadWidth = (r) => (r.l ? r.l * LANE_W + SHOULDER : (ROAD_W[r.t] ?? 3));

// Pair one-way segments with an antiparallel one-way twin of the same name 5-40 m away
// (dual carriageways). Returns per-road arrays of { side, half } per segment, or null.
function findMedians(city) {
  const CELL = 50, grid = new Map();
  const segs = [];
  city.roads.forEach((r, ri) => {
    if (!r.o || !r.n || (ROAD_CLS[r.t] ?? 4) > 3) return;
    const p = r.p;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3];
      const l = Math.hypot(bx - ax, bz - az);
      if (l < 0.5) continue;
      const s = { ri, i: i / 2, ax, az, bx, bz, dx: (bx - ax) / l * r.o, dz: (bz - az) / l * r.o, n: r.n };
      segs.push(s);
      const minX = Math.floor(Math.min(ax, bx) / CELL), maxX = Math.floor(Math.max(ax, bx) / CELL);
      const minZ = Math.floor(Math.min(az, bz) / CELL), maxZ = Math.floor(Math.max(az, bz) / CELL);
      for (let gx = minX; gx <= maxX; gx++) for (let gz = minZ; gz <= maxZ; gz++) {
        const k = gx + ',' + gz;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(s);
      }
    }
  });
  const out = new Map(); // ri -> array per segment index
  for (const s of segs) {
    const mx = (s.ax + s.bx) / 2, mz = (s.az + s.bz) / 2;
    let best = null, bd = 40;
    const gx = Math.floor(mx / CELL), gz = Math.floor(mz / CELL);
    for (let ox = -1; ox <= 1; ox++) for (let oz = -1; oz <= 1; oz++) {
      for (const t of grid.get(gx + ox + ',' + (gz + oz)) || []) {
        if (t.ri === s.ri || t.n !== s.n || s.dx * t.dx + s.dz * t.dz > -0.8) continue;
        // distance from midpoint to segment t
        const vx = t.bx - t.ax, vz = t.bz - t.az, l2 = vx * vx + vz * vz;
        const k = Math.max(0, Math.min(1, ((mx - t.ax) * vx + (mz - t.az) * vz) / l2));
        const px = t.ax + vx * k, pz = t.az + vz * k;
        const dd = Math.hypot(px - mx, pz - mz);
        if (dd > 5 && dd < bd) { bd = dd; best = [px, pz]; }
      }
    }
    if (!best) continue;
    // which side of the drawn direction the twin lies on (+1 = ribbon's +M side = left normal)
    const tx = s.bx - s.ax, tz = s.bz - s.az;
    const side = Math.sign(-tz * (best[0] - mx) + tx * (best[1] - mz)) || 1;
    if (!out.has(s.ri)) out.set(s.ri, []);
    out.get(s.ri)[s.i] = { side, half: bd / 2 };
  }
  return out;
}

// Short ways that are not a straight continuation of any neighbour at either end (median U-turn
// openings, turn connectors) would otherwise draw bright edge lines straight across a road.
function findConnectors(city) {
  const ends = new Map();
  const key = (x, z) => x + ',' + z;
  const len = (p) => { let L = 0; for (let i = 0; i + 3 < p.length; i += 2) L += Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]); return L; };
  city.roads.forEach((r, ri) => {
    const p = r.p, n = p.length;
    for (const [x, z, ox, oz] of [[p[0], p[1], p[2], p[3]], [p[n - 2], p[n - 1], p[n - 4], p[n - 3]]]) {
      const k = key(x, z);
      if (!ends.has(k)) ends.set(k, []);
      ends.get(k).push([ri, ox - x, oz - z]); // direction leaving this endpoint
    }
  });
  const conn = new Set();
  city.roads.forEach((r, ri) => {
    if ((ROAD_CLS[r.t] ?? 4) > 2 || r.p.length < 4 || len(r.p) > 40) return;
    const p = r.p, n = p.length;
    const dirs = [[p[0], p[1], p[2] - p[0], p[3] - p[1]], [p[n - 2], p[n - 1], p[n - 4] - p[n - 2], p[n - 3] - p[n - 1]]];
    let continues = false;
    for (const [x, z, dx, dz] of dirs) {
      const dl = Math.hypot(dx, dz) || 1;
      for (const [oi, ex, ez] of ends.get(key(x, z)) || []) {
        if (oi === ri) continue;
        const el = Math.hypot(ex, ez) || 1;
        if ((dx * ex + dz * ez) / (dl * el) < -0.82) continues = true; // neighbour leaves straight on
      }
    }
    if (!continues) conn.add(ri);
  });
  return conn;
}

function buildRoads(city, U) {
  const pos = [], aU = [], aM = [], aCls = [], aWid = [], aLane = [], aMed = [], idx = [];
  const connectors = findConnectors(city);
  let vi = 0;
  const roads = [];
  const medians = findMedians(city);
  let paired = 0;
  city.roads.forEach((r, ri) => {
    const w = roadWidth(r);
    const cls = ROAD_CLS[r.t] ?? 4;
    const hw = w / 2, ow = cls <= 3 ? hw + 3 : hw; // sidewalk band outside the carriageway
    const lanes = r.l ?? (r.o ? Math.max(1, Math.round(w / LANE_W)) : Math.max(2, Math.round(w / LANE_W)));
    const y = 0.25 + (4 - cls) * 0.06;
    const pts = toPts(r.p);
    const med = medians.get(ri);
    roads.push({ cls, pts, name: r.n, o: r.o ?? 0, l: r.l ?? 0, w });
    let u = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, z0] = pts[i], [x1, z1] = pts[i + 1];
      const dx = x1 - x0, dz = z1 - z0;
      const len = Math.hypot(dx, dz);
      if (len < 0.01) continue;
      if (Math.hypot(x0, z0) > RADIUS && Math.hypot(x1, z1) > RADIUS) { u += len; continue; }
      const tx = dx / len, tz = dz / len;
      const mi = med && med[i];
      if (mi) paired++;
      // asymmetric extents: the median side reaches the middle of the island, the other the sidewalk
      const extP = mi && mi.side > 0 ? Math.max(mi.half, hw) : ow;
      const extN = mi && mi.side < 0 ? Math.max(mi.half, hw) : ow;
      const ex = tx * hw * 0.6, ez = tz * hw * 0.6; // extend to cover joints
      const ax = x0 - ex, az = z0 - ez, bx = x1 + ex, bz = z1 + ez;
      const nx = -tz, nz = tx;
      pos.push(ax + nx * extP, y, az + nz * extP, ax - nx * extN, y, az - nz * extN, bx + nx * extP, y, bz + nz * extP, bx - nx * extN, y, bz - nz * extN);
      aU.push(u, u, u + len, u + len);
      aM.push(extP, -extN, extP, -extN);
      for (let k = 0; k < 4; k++) {
        aCls.push(cls); aWid.push(hw, ow); aLane.push(lanes, (r.o ? 1 : 0) + (connectors.has(ri) ? 2 : 0));
        aMed.push(mi ? mi.side : 0, mi ? Math.max(mi.half, hw) : 0);
      }
      idx.push(vi, vi + 1, vi + 2, vi + 1, vi + 3, vi + 2);
      vi += 4;
      u += len;
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aU', new THREE.Float32BufferAttribute(aU, 1));
  g.setAttribute('aM', new THREE.Float32BufferAttribute(aM, 1));
  g.setAttribute('aCls', new THREE.Float32BufferAttribute(aCls, 1));
  g.setAttribute('aWid', new THREE.Float32BufferAttribute(aWid, 2));
  g.setAttribute('aLane', new THREE.Float32BufferAttribute(aLane, 2));
  g.setAttribute('aMed', new THREE.Float32BufferAttribute(aMed, 2));
  g.setIndex(idx);
  const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: U, vertexShader: ROAD_VS, fragmentShader: ROAD_FS, ...maxBlend() }));
  mesh.renderOrder = 2;
  mesh.userData.pairedSegments = paired;
  mesh.userData.connectors = connectors.size;
  return { mesh, roads };
}

// zebra crossings on every approach of the real OSM signalised junctions
function buildCrosswalks(city, U) {
  const pos = [], uv = [];
  const nodes = new Map();
  for (const r of city.roads) {
    const cls = ROAD_CLS[r.t] ?? 4;
    if (cls > 3) continue;
    const pts = toPts(r.p);
    pts.forEach((p, i) => nodes.set(p[0] + ',' + p[1], (nodes.get(p[0] + ',' + p[1]) || []).concat([[r, pts, i]])));
  }
  for (const s of city.signals || []) {
    if (Math.hypot(s.x, s.z) > RADIUS * 0.95) continue;
    const here = nodes.get(s.x + ',' + s.z);
    if (!here) continue;
    const hwMax = Math.max(...here.map(([r]) => roadWidth(r) / 2));
    for (const [r, pts, i] of here) {
      const hw = roadWidth(r) / 2;
      for (const j of [i - 1, i + 1]) {
        if (j < 0 || j >= pts.length) continue;
        let tx = pts[j][0] - s.x, tz = pts[j][1] - s.z;
        const l = Math.hypot(tx, tz);
        if (l < hwMax + 6) continue;
        tx /= l; tz /= l;
        const cx = s.x + tx * (hwMax + 4), cz = s.z + tz * (hwMax + 4);
        const ax = tx * 1.8, az = tz * 1.8, bx = -tz * hw, bz = tx * hw;
        for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) {
          pos.push(cx + ax * u + bx * v, 0.55, cz + az * u + bz * v);
          uv.push(u, v * hw);
        }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aUv', new THREE.Float32BufferAttribute(uv, 2));
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
    uniforms: U, ...maxBlend(),
    vertexShader: `attribute vec2 aUv; varying vec2 vUv; varying vec3 vW; void main(){ vUv = aUv; vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `${GLSL_COMMON}
      uniform float uReveal; varying vec2 vUv; varying vec3 vW;
      void main(){
        float px = max(fwidth(vUv.y), 1e-4);
        float stripe = smoothstep(0.5 - px, 0.5 + px, abs(fract(vUv.y / 1.2) - 0.5) * 2.0);
        float fade = smoothstep(2.0, 0.6, px * 10.0);           // only once the stripes resolve
        vec3 col = vec3(0.75,0.82,0.95) * 0.085 * stripe * (1.0 - smoothstep(0.8, 1.0, abs(vUv.x))) * fade;
        col *= smoothstep(uReveal + 50.0, uReveal - 150.0, length(vW.xz));
        gl_FragColor = vec4(addFog(col, vW), 1.0);
      }`,
  }));
  m.renderOrder = 2;
  return m;
}

// ---------------------------------------------------------------- water & parks
const FLAT_VS = /* glsl */ `
varying vec3 vW;
void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const WATER_FS = /* glsl */ `
${GLSL_COMMON}
varying vec3 vW;
void main(){
  // deep blue body + sky sheen at grazing angles
  vec3 V = normalize(cameraPosition - vW);
  float fres = 1.0 - max(V.y, 0.0);
  fres = fres * fres * fres;
  vec3 col = vec3(0.0, 0.016, 0.05) + vec3(0.02, 0.08, 0.2) * fres;
  // vertical streak reflections of bank lights: lines through the camera's ground point are
  // iso-lines of 'a', so each light column becomes a streak pointing at the viewer
  vec2 toCam = cameraPosition.xz - vW.xz;
  float tl = length(toCam);
  if (tl > 1.0) {
    vec2 tc = toCam / tl, perp = vec2(-tc.y, tc.x);
    float a = dot(vW.xz, perp), along = dot(vW.xz, tc);
    float id = floor(a / 9.0), fa = fract(a / 9.0);
    float hh = h21(vec2(id, 3.7));
    float on = step(0.78, hh) * (1.0 - smoothstep(0.1, 0.32, abs(fa - 0.5)));
    vec3 lc = hh < 0.75 ? vec3(1.0,0.6,0.22) : hh < 0.86 ? vec3(0.25,0.8,1.0) : hh < 0.94 ? vec3(1.0,0.3,0.75) : vec3(0.9,0.95,1.0);
    float br = smoothstep(0.45, 0.85, vnoise(vec2(a * 0.11, along * 0.05 - uTime * 0.9)));
    col += lc * on * br * 0.26 * (0.4 + 0.6 * fres);
  }
  // animated ripples catching the city's lights (amber / cyan / magenta)
  float n = vnoise(vec2(vW.x * 0.03, vW.z * 0.25 + uTime * 0.6)) * vnoise(vec2(vW.x * 0.11 + uTime * 0.2, vW.z * 0.05));
  float glint = pow(max(n, 0.0), 3.0);
  float pick = vnoise(vW.xz * 0.004);
  vec3 gc = pick < 0.4 ? vec3(1.0,0.55,0.2) : pick < 0.7 ? vec3(0.2,0.7,1.0) : vec3(1.0,0.3,0.75);
  col += gc * glint * 0.2;
  float fine = pow(max(vnoise(vec2(vW.x * 0.35 - uTime * 0.8, vW.z * 0.35)), 0.0), 8.0);
  col += vec3(0.5,0.8,1.0) * fine * 0.08 * fres;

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
  // land-use tint: deep green fill, a canopy-noise texture and a dotted planting grid
  vec2 cell = fract(vW.xz / 5.0) - 0.5;
  float dotp = 1.0 - smoothstep(0.08, 0.16, length(cell));
  float canopy = vnoise(vW.xz * 0.06) * vnoise(vW.xz * 0.17 + 7.0);
  vec3 col = vec3(0.0, 0.010, 0.006) + vec3(0.05, 0.4, 0.2) * canopy * 0.03 + vec3(0.1, 0.9, 0.45) * dotp * 0.04;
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

  // ground linework: riverbanks (cyan) and park borders (green), as crisp screen-space lines
  const L = lineSet();
  const bank = new THREE.Color(0.3, 0.8, 1.0).multiplyScalar(0.5), park = new THREE.Color(0.2, 0.85, 0.45).multiplyScalar(0.07);
  const inDisc = (x0, z0, x1, z1) => Math.hypot(x0, z0) < RADIUS || Math.hypot(x1, z1) < RADIUS;
  for (const r of city.rivers) {
    const pts = toPts(r.p), w = (W[r.n] ?? 35) / 2;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, z0] = pts[i], [x1, z1] = pts[i + 1];
      const l = Math.hypot(x1 - x0, z1 - z0);
      if (l < 0.01 || !inDisc(x0, z0, x1, z1)) continue;
      const nx = -(z1 - z0) / l * w, nz = (x1 - x0) / l * w;
      L.add(x0 + nx, 0.3, z0 + nz, x1 + nx, 0.3, z1 + nz, bank, 2, 0, 0, 1.4);
      L.add(x0 - nx, 0.3, z0 - nz, x1 - nx, 0.3, z1 - nz, bank, 2, 0, 0, 1.4);
    }
  }
  const outline = (flat, c, y) => {
    const pts = toPts(flat);
    for (let i = 0; i < pts.length; i++) {
      const [x0, z0] = pts[i], [x1, z1] = pts[(i + 1) % pts.length];
      if (inDisc(x0, z0, x1, z1)) L.add(x0, y, z0, x1, y, z1, c, 2, 0, 0, 1.0);
    }
  };
  for (const w of city.water) outline(w.p, bank, 0.3);
  for (const pk of city.parks) outline(pk.p, park, 0.3);
  const lines = fatLines(L, U, 2);
  return { water, parks, lines };
}

// ---------------------------------------------------------------- ground
// A cartographic / holographic surface: near-black matte with a gentle centre lift, warped
// topographic contours, a graticule of '+' marks, dashed range rings, a warm golden core with
// concentric rings around the spire base, the radar sweep and the scan wave. Fades at the rim.
const GROUND_FS = /* glsl */ `
${GLSL_COMMON}
varying vec3 vW;
float gridLine(vec2 p, float s, float w){
  vec2 g = abs(fract(p / s + 0.5) - 0.5) * s;
  vec2 fw = fwidth(p) * w;
  vec2 l = 1.0 - smoothstep(vec2(0.0), fw, g);
  return max(l.x, l.y);
}
float isoLine(float v, float wpx){
  float f = abs(fract(v + 0.5) - 0.5);
  float px = max(fwidth(v), 1e-5);
  return 1.0 - smoothstep(wpx * 0.5 * px, (wpx * 0.5 + 1.0) * px, f);
}
void main(){
  float d = length(vW.xz);
  float camD = length(cameraPosition - vW);
  float gf = smoothstep(3600.0, 600.0, camD);
  vec3 col = mix(vec3(0.0032, 0.0048, 0.0085), vec3(0.0011, 0.0017, 0.003), smoothstep(0.0, uR * 1.05, d));
  // topographic contours of a slow warped field (index contour every 5th)
  vec2 q = vW.xz * 0.0011;
  q += vec2(vnoise(q * 2.3 + 4.0), vnoise(q * 2.3 - 2.0)) * 0.6;
  float h = vnoise(q) * 0.65 + vnoise(q * 2.7 + 9.0) * 0.35;
  float lv = h * 22.0;
  col += vec3(0.12,0.32,0.55) * (isoLine(lv, 0.8) * 0.022 + isoLine(lv / 5.0, 1.0) * 0.03) * gf;
  // graticule: '+' marks every 250 m plus a whisper of the full grid
  vec2 f = (fract(vW.xz / 250.0 + 0.5) - 0.5) * 250.0;
  float pxm = max(fwidth(vW.x), 1e-4);
  float arm = step(abs(f.x), 14.0) * (1.0 - smoothstep(0.5 * pxm, 1.5 * pxm, abs(f.y)))
            + step(abs(f.y), 14.0) * (1.0 - smoothstep(0.5 * pxm, 1.5 * pxm, abs(f.x)));
  col += vec3(0.25,0.6,1.0) * (min(arm, 1.0) * 0.09 + gridLine(vW.xz, 250.0, 1.0) * 0.008) * gf;
  // dashed range rings every 500 m
  float ang = atan(vW.z, vW.x);
  float ring = isoLine(d / 500.0, 1.0) * step(0.5, fract(ang * 38.0 / 6.2831853));
  col += vec3(0.2,0.6,1.0) * ring * 0.05 * gf;
  // warm golden core: glow pool + concentric rings around the spire base
  float core = 1.0 - smoothstep(120.0, 560.0, d);
  col += vec3(1.0,0.56,0.16) * (exp(-d / 300.0) * 0.16 + exp(-d / 120.0) * 0.12);
  col += vec3(1.0,0.7,0.3) * isoLine(d / 45.0, 1.0) * core * 0.16 * step(110.0, d);
  // three hero rings (150 / 300 / 450 m), slowly pulsing
  for (int k = 1; k <= 3; k++) {
    float rr = float(k) * 150.0;
    float ringK = (1.0 - smoothstep(0.0, 2.5 + fwidth(d) * 1.5, abs(d - rr))) * (0.8 + 0.2 * sin(uTime * 0.8 - float(k)));
    col += vec3(1.0,0.66,0.25) * ringK * (0.55 - float(k) * 0.12);
  }
  // boundary ring + ticks
  float ticks = step(0.85, fract(ang / 6.2831853 * 180.0));
  float ringR = abs(d - uR * 0.98);
  col += vec3(0.2,0.8,1.0) * (1.0 - smoothstep(0.0, 3.0, ringR)) * 0.3;
  col += vec3(0.2,0.8,1.0) * ticks * (1.0 - smoothstep(10.0, 40.0, abs(d - uR * 0.98 - 25.0))) * 0.1;
  // radar sweep
  float sweepA = mod(uTime * 0.45, 6.2831853);
  float da = mod(sweepA - ang + 6.2831853, 6.2831853);
  col += vec3(0.1,0.7,1.0) * exp(-da * 3.5) * 0.04 * step(d, uR);
  // scan wave: razor front + a fine grid that lights up in its wake
  vec2 sw = scanWave(d);
  float fine = gridLine(vW.xz, 25.0, 1.2);
  col += vec3(0.3,0.9,1.0) * (sw.x * 1.7 + sw.y * (0.02 + fine * 0.35)) * step(d, uR * 1.02);
  col *= smoothstep(uR * 1.45, uR * 0.85, d);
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
  const { water, parks, lines } = buildWater(city, U);
  const b = buildBuildings(city, U);
  const r = buildRoads(city, U);
  group.add(ground, parks, water, lines, b.ao, b.mesh, b.edges, r.mesh, buildCrosswalks(city, U));
  return { group, towers: b.towers, roads: r.roads, stats: { buildings: city.buildings.length, roads: city.roads.length } };
}

// Real OSM traffic signals (baked into city.json as `signals`), each with a deterministic
// green/amber/red cycle. Signals on the navigation route are loosely coordinated (green wave
// with jitter) and act as stop lines for the vehicle. Rendering: 3 draw calls total, all phase
// colours computed on the GPU from per-signal cycle attributes (same formula as state()).
import * as THREE from 'three';
import { GLSL_COMMON, RADIUS, mulberry32 } from './util.js';

const AMBER = 4;            // s
const ON_ROUTE_DIST = 11;   // m: signal node within this of the route polyline -> on route
const STOP_BACK = 11;       // m: stop line sits this far before the signal node
const LOOKAHEAD = 600;      // m: `ahead` horizon
const PROGRESSION = 13;     // m/s: design speed of the green wave

const ascii = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toUpperCase();

// GLSL twin of state(): aSig = (cycle, offset, green, amber). Phase order: green -> amber -> red.
const PHASE_GLSL = /* glsl */ `
vec3 sigColor(vec4 s, out float red){
  float ph = mod(uTime + s.y, s.x);
  red = step(s.z + s.w, ph);
  if (ph < s.z) return vec3(0.08, 1.0, 0.42);
  if (ph < s.z + s.w) return vec3(1.0, 0.52, 0.04);
  return vec3(1.0, 0.05, 0.03);
}`;

export function buildSignals(city, route, U) {
  const rnd = mulberry32(2024);
  const raw = (city.signals || []).filter((s) => Math.hypot(s.x, s.z) < RADIUS * 0.97);

  // ---- route placement: distance along the route for signals sitting on it
  const rp = route.points, L = route.state.length, step = L / (rp.length - 1);
  const onRoute = raw.map((s) => {
    let bd = Infinity, bi = -1;
    for (let i = 0; i < rp.length; i++) {
      const d = (rp[i].x - s.x) ** 2 + (rp[i].z - s.z) ** 2;
      if (d < bd) { bd = d; bi = i; }
    }
    const along = bi * step;
    return Math.sqrt(bd) < ON_ROUTE_DIST && along > STOP_BACK + 25 && along < L - 40 ? along : -1;
  });

  // ---- deterministic cycles
  const ROUTE_CYCLE = 90;
  const list = [], sig = [];
  raw.forEach((s, i) => {
    const r1 = rnd(), r2 = rnd(), r3 = rnd();
    let cycle, green, offset;
    if (onRoute[i] >= 0) {
      // corridor: shared cycle, offsets follow travel time (green wave) plus jitter so some reds happen
      cycle = ROUTE_CYCLE;
      green = 44 + r2 * 8;
      offset = (((-onRoute[i] / PROGRESSION + (r3 - 0.5) * 0.8 * cycle) % cycle) + cycle) % cycle;
    } else {
      cycle = Math.round(60 + r1 * 50);
      green = Math.round(cycle * (0.38 + r2 * 0.2));
      offset = r3 * cycle;
    }
    const red = cycle - green - AMBER;
    const id = 'TS-' + String(101 + i * 3).padStart(4, '0');
    list.push({ id, x: s.x, z: s.z, name: s.n ? ascii(s.n) : 'JUNCTION ' + id });
    sig.push({ cycle, green, amber: AMBER, red, offset, along: onRoute[i] });
  });
  const routeIdx = sig.map((s, i) => i).filter((i) => sig[i].along >= 0).sort((a, b) => sig[a].along - sig[b].along);

  function state(i, t) {
    const s = sig[i];
    const ph = (((t + s.offset) % s.cycle) + s.cycle) % s.cycle;
    let color, remain;
    if (ph < s.green) { color = 'green'; remain = s.green - ph; }
    else if (ph < s.green + s.amber) { color = 'amber'; remain = s.green + s.amber - ph; }
    else { color = 'red'; remain = s.cycle - ph; }
    return { color, remain, cycle: s.cycle, green: s.green, amber: s.amber, red: s.red };
  }

  // ---- governor: tells the route where to stop (stop line of the next red/amber signal)
  let committed = -1; // signal index we decided to run through on amber (dilemma zone)
  route.setGovernor((s, v, t) => {
    for (const i of routeIdx) {
      const stop = sig[i].along - STOP_BACK;
      if (stop < s - 0.5) { if (committed === i) committed = -1; continue; }
      const d = stop - s;
      if (d > 260) return null;
      const st = state(i, t);
      if (st.color === 'green' || committed === i) return null;
      const need = (v * v) / (2 * Math.max(d, 0.01));
      if (need > (st.color === 'amber' ? 3.2 : 6.0)) { committed = i; return null; } // too late to stop: go
      return stop;
    }
    return null;
  });

  // ---- visuals
  const group = new THREE.Group();
  const sigAttr = (i) => [sig[i].cycle, sig[i].offset, sig[i].green, sig[i].amber];

  // (1) signal heads: one Points object; HDR only near the route or near the camera
  {
    const pos = [], a4 = [], on = [];
    raw.forEach((s, i) => { pos.push(s.x, 7, s.z); a4.push(...sigAttr(i)); on.push(sig[i].along >= 0 ? 1 : 0); });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aSig', new THREE.Float32BufferAttribute(a4, 4));
    g.setAttribute('aOn', new THREE.Float32BufferAttribute(on, 1));
    const pts = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `${GLSL_COMMON} ${PHASE_GLSL}
        uniform float uReveal;
        attribute vec4 aSig; attribute float aOn; varying vec3 vC;
        void main(){
          vec4 w = modelMatrix * vec4(position, 1.0);
          vec4 mv = viewMatrix * w;
          float dist = length(cameraPosition - w.xyz);
          float red; vec3 c = sigColor(aSig, red);
          float hot = max(aOn, 1.0 - smoothstep(250.0, 550.0, dist));
          c *= mix(0.4, 2.6, hot);
          c = hdrByDist(c, w.xyz, 0.5);
          vC = c * (1.0 - fogF(w.xyz)) * step(length(w.xz), uReveal - 200.0);
          gl_PointSize = clamp((aOn > 0.5 ? 9.0 : 6.0) * 600.0 / max(-mv.z, 1.0), 1.5, 9.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `varying vec3 vC;
        void main(){ float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard; gl_FragColor = vec4(vC * exp(-d * d * 22.0), 1.0); }`,
    }));
    pts.frustumCulled = false;
    group.add(pts);
  }

  // (2) on-route: ground ring at the node + stop-line bar + halo flourish (one merged mesh)
  const haloU = { uHaloIdx: { value: -1 }, uHaloK: { value: 0 } };
  if (routeIdx.length) {
    const pos = [], uv = [], a4 = [], kind = [], idx = [];
    const quad = (cx, cz, ax, az, bx, bz, k, i) => {
      // corners c ± a ± b, uv in [-1,1]^2
      for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) {
        pos.push(cx + ax * u + bx * v, 0.9, cz + az * u + bz * v);
        uv.push(u, v); a4.push(...sigAttr(i)); kind.push(k); idx.push(i);
      }
    };
    const tan = new THREE.Vector3();
    for (const i of routeIdx) {
      const s = raw[i];
      quad(s.x, s.z, 42, 0, 0, 42, 0, i); // ring + halo canvas
      const p = (sig[i].along - STOP_BACK) / L;
      const c = route.curve.getPointAt(p);
      route.curve.getTangentAt(p, tan);
      // bar across the lane: half-length 10 m across, 1.2 m along
      quad(c.x, c.z, -tan.z * 10, tan.x * 10, tan.x * 1.2, tan.z * 1.2, 1, i);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aUv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('aSig', new THREE.Float32BufferAttribute(a4, 4));
    g.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 1));
    g.setAttribute('aIdx', new THREE.Float32BufferAttribute(idx, 1));
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: { ...U, ...haloU }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: /* glsl */ `${GLSL_COMMON} ${PHASE_GLSL}
        attribute vec2 aUv; attribute vec4 aSig; attribute float aKind; attribute float aIdx;
        varying vec2 vUv; varying vec3 vW; varying vec3 vC; varying float vKind; varying float vHalo; varying float vRed;
        uniform float uHaloIdx; uniform float uHaloK;
        void main(){
          vec4 w = modelMatrix * vec4(position, 1.0);
          float red; vC = sigColor(aSig, red); vRed = red;
          vUv = aUv; vW = w.xyz; vKind = aKind;
          vHalo = (abs(aIdx - uHaloIdx) < 0.5 ? 1.0 : 0.0) * uHaloK;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `${GLSL_COMMON}
        uniform float uReveal;
        varying vec2 vUv; varying vec3 vW; varying vec3 vC; varying float vKind; varying float vHalo; varying float vRed;
        void main(){
          vec3 col;
          if (vKind < 0.5) {
            float r = length(vUv) * 42.0;                         // metres from the node
            float ring = 1.0 - smoothstep(0.0, 0.7, abs(r - 9.0));
            float ang = atan(vUv.y, vUv.x);
            float ticks = step(0.75, fract(ang * 1.909859 + uTime * 0.15)) * (1.0 - smoothstep(0.0, 0.5, abs(r - 11.5)));
            col = vC * (ring * 0.9 + ticks * 0.35);
          } else {
            float bar = (1.0 - smoothstep(0.75, 1.0, abs(vUv.x))) * (1.0 - smoothstep(0.5, 1.0, abs(vUv.y)));
            col = vC * bar * 1.3;
          }
          col = hdrByDist(col, vW, 0.45);
          if (vKind < 0.5 && vHalo > 0.001) {
            // flourish: the signal the car waits at breathes two expanding halos + a soft floor glow.
            // Deliberately allowed a little over the bloom threshold, even in chase.
            float r = length(vUv) * 42.0;
            float halo = 0.0;
            for (int k = 0; k < 2; k++) {
              float p = fract(uTime * 0.55 + float(k) * 0.5);
              halo += (1.0 - smoothstep(0.0, 1.4, abs(r - mix(9.0, 40.0, p)))) * (1.0 - p) * (1.0 - p);
            }
            col += vC * vHalo * (halo * 1.5 + exp(-r / 10.0) * 0.18) * (1.0 - smoothstep(38.0, 42.0, r));
          }
          col *= step(length(vW.xz), uReveal - 200.0);
          gl_FragColor = vec4(col * (1.0 - 0.6 * fogF(vW)), 1.0);
        }`,
    }));
    m.renderOrder = 6;
    group.add(m);

    // (3) thin vertical ticks (pole) for on-route signals
    const lp = [], la = [];
    for (const i of routeIdx) { const s = raw[i]; lp.push(s.x, 0.5, s.z, s.x, 7, s.z); la.push(...sigAttr(i), ...sigAttr(i)); }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    lg.setAttribute('aSig', new THREE.Float32BufferAttribute(la, 4));
    group.add(new THREE.LineSegments(lg, new THREE.ShaderMaterial({
      uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `${GLSL_COMMON} ${PHASE_GLSL}
        attribute vec4 aSig; varying vec3 vC; varying vec3 vW; varying float vY;
        void main(){ vec4 w = modelMatrix * vec4(position, 1.0); float red; vC = sigColor(aSig, red); vW = w.xyz; vY = position.y; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: /* glsl */ `${GLSL_COMMON}
        uniform float uReveal;
        varying vec3 vC; varying vec3 vW; varying float vY;
        void main(){ vec3 c = vC * (0.15 + 0.6 * smoothstep(1.0, 7.0, vY)); c *= step(length(vW.xz), uReveal - 200.0); gl_FragColor = vec4(addFog(hdrByDist(c, vW, 0.6), vW), 1.0); }`,
    })));
  }

  // ---- per-frame: ahead / upcoming for the HUD, halo flourish
  const api = {
    group, list, state,
    onRoute: routeIdx.slice(), // extra (not in the HUD contract): list indices on the route, in driving order
    ahead: null,
    upcoming: [],
    update(t, dt, camera) {
      const s = route.state.s ?? route.state.progress * L;
      const up = [];
      for (const i of routeIdx) {
        const dist = sig[i].along - s;
        if (dist < -2) continue;
        const st = state(i, t);
        up.push({ i, dist: Math.max(dist, 0), color: st.color, remain: st.remain, name: list[i].name });
        if (up.length >= 4) break;
      }
      api.upcoming = up;
      api.ahead = up.length && up[0].dist <= LOOKAHEAD ? up[0] : null;
      const waiting = api.ahead && route.state.stopped && api.ahead.color !== 'green' && api.ahead.dist < STOP_BACK + 25;
      haloU.uHaloIdx.value = api.ahead ? api.ahead.i : -1;
      haloU.uHaloK.value += ((waiting ? 1 : 0) - haloU.uHaloK.value) * Math.min(1, dt * 3);
    },
  };
  return api;
}

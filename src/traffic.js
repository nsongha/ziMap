// Discrete vehicle traffic on the real OSM road graph: motorbike swarms, cars and a few buses
// driving on the right, car-following (IDM), turning at junctions and queueing at the real
// traffic signals (signals.js). One Points draw call; each vehicle is drawn in the fragment
// shader as a headlight pair at the front, a red taillight at the back (brighter when braking),
// a faint dark body and, up close, a headlight pool and blinking turn indicators.
//
// CPU side: typed arrays only, no per-frame allocation. Per frame: one Float64 sort to find
// leaders (lane-major, position-minor), one pass of IDM, one pass writing the interleaved
// instance buffer.
import * as THREE from 'three';
import { GLSL_COMMON, RADIUS } from './util.js';

// ---------------------------------------------------------------- tuning
const CLS = { motorway: 0, trunk: 0, primary: 0, secondary: 1, tertiary: 2, residential: 3, unclassified: 3, living_street: 3 };
const WIDTH = { motorway: 18, trunk: 16, primary: 12, secondary: 9, tertiary: 7, residential: 4.5, unclassified: 4.5, living_street: 3.5 };
const VMAX = [12.5, 10.5, 8.5, 6.2];            // m/s free speed by class (urban Saigon)
const DENS = [1 / 20, 1 / 50, 1 / 150, 1 / 420]; // vehicles per lane-metre at spawn
const PREF = [3.2, 2.0, 1.1, 0.5];               // junction preference by class
const STOP_BACK = 10;                            // m: stop line before the junction node
const SIG_R = 25;                                // m: signal -> graph nodes radius
const DOMAIN = RADIUS * 1.04;
const MAX_V = 4096;                              // sort-key packing limit
const TARGET = 3000;

// kinds: 0 motorbike, 1 car, 2 bus
const K_LEN = [1.9, 4.4, 11.5], K_S0 = [0.7, 2.0, 2.8], K_T = [0.55, 1.1, 1.5], K_A = [2.6, 2.0, 1.1], K_B = [3.2, 2.8, 2.2];
const K_Y = [0.95, 0.75, 1.3];

const smooth = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };

// ---------------------------------------------------------------- graph
function buildGraph(city) {
  const nX = [], nZ = [], grid = new Map();
  const snap = (x, z) => {
    const cx = Math.floor(x), cz = Math.floor(z);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const arr = grid.get((cx + a) * 8192 + (cz + b));
      if (arr) for (const id of arr) if ((nX[id] - x) ** 2 + (nZ[id] - z) ** 2 < 0.5625) return id;
    }
    const id = nX.length; nX.push(x); nZ.push(z);
    const k = cx * 8192 + cz;
    let arr = grid.get(k); if (!arr) grid.set(k, (arr = []));
    arr.push(id);
    return id;
  };

  // --- one-way heuristic (OSM tags were not baked): split carriageways = a same-named way running
  // antiparallel 5-40 m to the side (each carriageway is drawn in its travel direction), plus
  // roundabout rings by name.
  const ways = city.roads.filter((r) => r.t in CLS);
  const byName = new Map();
  ways.forEach((r) => { if (r.n) { let a = byName.get(r.n); if (!a) byName.set(r.n, (a = [])); a.push(r); } });
  const ring = /^(Công trường|Ngã (sáu|bảy|tư|năm)|Vòng xoay|Bùng binh)/i;
  const oneway = new Set();
  for (const r of ways) {
    if (!r.n) continue;
    if (ring.test(r.n)) { oneway.add(r); continue; }
    if (CLS[r.t] > 1) continue;
    const mates = byName.get(r.n);
    if (mates.length < 2) continue;
    const p = r.p, n = p.length / 2;
    if (n < 2) continue;
    let hits = 0, tries = 0;
    for (const f of [0.25, 0.5, 0.75]) {
      const i = Math.min(n - 2, Math.floor(f * (n - 1)));
      const x = (p[2 * i] + p[2 * i + 2]) / 2, z = (p[2 * i + 1] + p[2 * i + 3]) / 2;
      let dx = p[2 * i + 2] - p[2 * i], dz = p[2 * i + 3] - p[2 * i + 1];
      const l = Math.hypot(dx, dz); if (l < 1) continue;
      dx /= l; dz /= l; tries++;
      let best = Infinity, bdot = 0;
      for (const o of mates) {
        if (o === r) continue;
        const q = o.p;
        for (let k = 0; k + 3 < q.length; k += 2) {
          const ax = q[k], az = q[k + 1], bx = q[k + 2], bz = q[k + 3];
          const ex = bx - ax, ez = bz - az, el = ex * ex + ez * ez;
          if (el < 1) continue;
          const tt = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / el));
          const d = (ax + ex * tt - x) ** 2 + (az + ez * tt - z) ** 2;
          if (d < best) { best = d; bdot = (ex * dx + ez * dz) / Math.sqrt(el); }
        }
      }
      if (best > 25 && best < 1600 && bdot < -0.8) hits++;
    }
    if (tries && hits >= Math.min(2, tries)) oneway.add(r);
  }

  // --- segments (deduped), clipped to the disc
  const segA = [], segB = [], segC = [], segW = [], segO = [];
  const seen = new Set();
  for (const r of ways) {
    const cls = CLS[r.t], w = WIDTH[r.t], ow = oneway.has(r) ? 1 : 0, p = r.p;
    let prev = -1;
    for (let k = 0; k < p.length; k += 2) {
      const x = p[k], z = p[k + 1];
      if (Math.hypot(x, z) > DOMAIN) { prev = -1; continue; }
      const id = snap(x, z);
      if (prev >= 0 && prev !== id) {
        const key = prev < id ? prev * 1e6 + id : id * 1e6 + prev;
        if (!seen.has(key)) { seen.add(key); segA.push(prev); segB.push(id); segC.push(cls); segW.push(w); segO.push(ow); }
      }
      prev = id;
    }
  }
  const NN = nX.length, NS = segA.length;
  const inc = Array.from({ length: NN }, () => []);
  for (let s = 0; s < NS; s++) { inc[segA[s]].push(s); inc[segB[s]].push(s); }
  return { nX, nZ, NN, NS, segA, segB, segC, segW, segO, inc, onewayWays: oneway.size };
}

// ---------------------------------------------------------------- build
export function buildTraffic(city, signals, U) {
  const G = buildGraph(city);
  const { nX, nZ, NN, NS, segA, segB, segC, segW, segO, inc } = G;

  // --- signals -> graph nodes (junction nodes within SIG_R; else the nearest node)
  const sigList = signals ? signals.list : [];
  const NSIG = sigList.length;
  const nodeSig = new Int32Array(NN).fill(-1);
  const forced = new Uint8Array(NN);
  for (let i = 0; i < NSIG; i++) {
    const s = sigList[i];
    let any = false, best = -1, bd = SIG_R * SIG_R;
    for (let n = 0; n < NN; n++) {
      const d = (nX[n] - s.x) ** 2 + (nZ[n] - s.z) ** 2;
      if (d > SIG_R * SIG_R) continue;
      if (d < bd) { bd = d; best = n; }
      if (inc[n].length >= 3 && nodeSig[n] < 0) { nodeSig[n] = i; any = true; }
    }
    if (!any && best >= 0 && nodeSig[best] < 0) { nodeSig[best] = i; forced[best] = 1; }
  }

  // --- contract degree-2 chains into links between junction nodes
  const isJ = new Uint8Array(NN);
  for (let n = 0; n < NN; n++) {
    const e = inc[n];
    isJ[n] = e.length !== 2 || segC[e[0]] !== segC[e[1]] || segO[e[0]] !== segO[e[1]] || forced[n] || nodeSig[n] >= 0 ? 1 : 0;
  }
  const used = new Uint8Array(NS);
  const links = []; // {nodes:[...], cls, w, dir: 0 two-way | 1 forward only | -1 backward only}
  const trace = (start, s0) => {
    const nodes = [start];
    let cur = start, s = s0, dir = 0;
    if (segO[s0]) dir = segA[s0] === start ? 1 : -1;
    for (;;) {
      used[s] = 1;
      const nxt = segA[s] === cur ? segB[s] : segA[s];
      nodes.push(nxt);
      cur = nxt;
      if (isJ[cur] || cur === start) break;
      const e = inc[cur];
      const ns = e[0] === s ? e[1] : e[0];
      if (used[ns]) break;
      s = ns;
    }
    links.push({ nodes, cls: segC[s0], w: segW[s0], dir });
  };
  for (let n = 0; n < NN; n++) if (isJ[n]) for (const s of inc[n]) if (!used[s]) trace(n, s);
  for (let s = 0; s < NS; s++) if (!used[s]) { isJ[segA[s]] = 1; trace(segA[s], s); } // pure loops

  // --- directed lanes with right-hand offset polylines
  const PX = [], PZ = [], PS = [], PDX = [], PDZ = [];
  const L = { start: [], count: [], len: [], cls: [], from: [], to: [], rev: [], halfW: [] };
  const addLane = (nodes, cls, w, ow) => {
    // drop near-duplicate points
    const xs = [], zs = [];
    for (const n of nodes) {
      const x = nX[n], z = nZ[n];
      if (xs.length && (xs[xs.length - 1] - x) ** 2 + (zs[zs.length - 1] - z) ** 2 < 0.09) continue;
      xs.push(x); zs.push(z);
    }
    if (xs.length < 2) return -1;
    const off = ow ? 0 : w / 4;
    const m = xs.length, dX = new Float64Array(m - 1), dZ = new Float64Array(m - 1);
    for (let k = 0; k < m - 1; k++) { const dx = xs[k + 1] - xs[k], dz = zs[k + 1] - zs[k], l = Math.hypot(dx, dz) || 1; dX[k] = dx / l; dZ[k] = dz / l; }
    const start = PX.length;
    let acc = 0;
    for (let k = 0; k < m; k++) {
      const a = Math.max(0, k - 1), b = Math.min(m - 2, k);
      // right of heading (x east, z south): (-dz, dx); mitre-averaged at interior vertices
      let rx = -(dZ[a] + dZ[b]), rz = dX[a] + dX[b];
      const rl = Math.hypot(rx, rz);
      if (rl < 1e-6) { rx = -dZ[b]; rz = dX[b]; } else { rx /= rl; rz /= rl; }
      const mit = off / Math.max(0.5, rx * -dZ[b] + rz * dX[b]);
      const x = xs[k] + rx * mit, z = zs[k] + rz * mit;
      if (k > 0) acc += Math.hypot(x - PX[PX.length - 1], z - PZ[PZ.length - 1]);
      PX.push(x); PZ.push(z); PS.push(acc);
    }
    for (let k = 0; k < m; k++) {
      const j = start + Math.min(k, m - 2);
      const dx = PX[j + 1] - PX[j], dz = PZ[j + 1] - PZ[j], l = Math.hypot(dx, dz) || 1;
      PDX.push(dx / l); PDZ.push(dz / l);
    }
    const id = L.start.length;
    L.start.push(start); L.count.push(m); L.len.push(Math.max(acc, 0.5)); L.cls.push(cls);
    L.from.push(nodes[0]); L.to.push(nodes[nodes.length - 1]); L.rev.push(-1); L.halfW.push(ow ? w / 2 : w / 4);
    return id;
  };
  for (const lk of links) {
    const f = lk.dir >= 0 ? addLane(lk.nodes, lk.cls, lk.w, lk.dir !== 0) : -1;
    const b = lk.dir <= 0 ? addLane(lk.nodes.slice().reverse(), lk.cls, lk.w, lk.dir !== 0) : -1;
    if (f >= 0 && b >= 0) { L.rev[f] = b; L.rev[b] = f; }
  }
  const NL = L.start.length;
  const lStart = Int32Array.from(L.start), lCount = Int32Array.from(L.count), lLen = Float32Array.from(L.len);
  const lCls = Uint8Array.from(L.cls), lFrom = Int32Array.from(L.from), lTo = Int32Array.from(L.to), lRev = Int32Array.from(L.rev);
  const lHalfW = Float32Array.from(L.halfW);
  const pX = Float32Array.from(PX), pZ = Float32Array.from(PZ), pS = Float32Array.from(PS), pDX = Float32Array.from(PDX), pDZ = Float32Array.from(PDZ);
  const endDX = (l) => pDX[lStart[l] + lCount[l] - 1], endDZ = (l) => pDZ[lStart[l] + lCount[l] - 1];

  // node -> outgoing lanes (CSR)
  const outStart = new Int32Array(NN + 1);
  for (let l = 0; l < NL; l++) outStart[lFrom[l] + 1]++;
  for (let n = 0; n < NN; n++) outStart[n + 1] += outStart[n];
  const outList = new Int32Array(NL), fill = outStart.slice(0, NN);
  for (let l = 0; l < NL; l++) outList[fill[lFrom[l]]++] = l;
  const degree = (n) => inc[n].length;

  // portals: dead ends at the faded disc edge. Vehicles leaving through one re-enter at another.
  const portal = new Uint8Array(NN);
  for (let n = 0; n < NN; n++) if (degree(n) === 1 && Math.hypot(nX[n], nZ[n]) > RADIUS * 0.82) portal[n] = 1;
  const entryLanes = [];
  for (let l = 0; l < NL; l++) if (portal[lFrom[l]] && lCls[l] <= 2) entryLanes.push(l);
  const entries = Int32Array.from(entryLanes);

  // --- signal control per approach lane. Phase A = signals.state() (the colour the heads show);
  // phase B = the crossing axis, green while A is red (1 s all-red each side).
  const lSig = new Int32Array(NL).fill(-1), lAxisB = new Uint8Array(NL), lStop = new Float32Array(NL);
  const sigCycle = new Float32Array(NSIG), sigOff = new Float32Array(NSIG), sigG = new Float32Array(NSIG), sigA = new Float32Array(NSIG);
  const sigCol = new Uint8Array(NSIG * 2); // [A, B] 0 green, 1 amber, 2 red
  if (signals) {
    for (let i = 0; i < NSIG; i++) {
      const st = signals.state(i, 0);
      const ph0 = st.color === 'green' ? st.green - st.remain : st.color === 'amber' ? st.green + st.amber - st.remain : st.cycle - st.remain;
      sigCycle[i] = st.cycle; sigG[i] = st.green; sigA[i] = st.amber; sigOff[i] = ph0;
    }
  }
  const clusterOf = (n) => nodeSig[n];
  // approach lanes: end in a signal cluster, start outside it
  const approaches = Array.from({ length: NSIG }, () => []);
  for (let l = 0; l < NL; l++) {
    const i = clusterOf(lTo[l]);
    if (i < 0 || clusterOf(lFrom[l]) === i) continue;
    approaches[i].push(l);
  }
  for (let i = 0; i < NSIG; i++) {
    const ap = approaches[i];
    if (!ap.length) continue;
    // axis A: given by the hero route if it passes here, else the most important approach
    let ax = 0, az = 0;
    {
      let best = -1, bs = -Infinity;
      for (const l of ap) { const sc = (4 - lCls[l]) * 1000 + Math.min(lLen[l], 900); if (sc > bs) { bs = sc; best = l; } }
      ax = endDX(best); az = endDZ(best);
    }
    for (const l of ap) {
      lSig[l] = i;
      lAxisB[l] = Math.abs(endDX(l) * ax + endDZ(l) * az) < 0.7 ? 1 : 0;
      lStop[l] = lLen[l] > STOP_BACK + 4 ? lLen[l] - STOP_BACK : lLen[l] * 0.3;
    }
  }
  const setRouteAxes = (route) => {
    // signals.js decides which signals are on the route; we only need the route's heading there
    if (!route || !signals || !signals.onRoute) return;
    const pts = route.points;
    for (const i of signals.onRoute) {
      const s = sigList[i];
      let bd = Infinity, bi = 0;
      for (let k = 0; k < pts.length; k++) { const d = (pts[k].x - s.x) ** 2 + (pts[k].z - s.z) ** 2; if (d < bd) { bd = d; bi = k; } }
      const a = pts[Math.max(0, bi - 2)], b = pts[Math.min(pts.length - 1, bi + 2)];
      const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1;
      for (const ln of approaches[i]) lAxisB[ln] = Math.abs(endDX(ln) * dx / l + endDZ(ln) * dz / l) < 0.7 ? 1 : 0;
    }
  };
  const updateSignals = (t) => {
    for (let i = 0; i < NSIG; i++) {
      const C = sigCycle[i], g = sigG[i], a = sigA[i];
      let ph = (t + sigOff[i]) % C; if (ph < 0) ph += C;
      sigCol[2 * i] = ph < g ? 0 : ph < g + a ? 1 : 2;
      const bg0 = g + a + 1, ba0 = C - 1 - a;
      sigCol[2 * i + 1] = ba0 - bg0 < 4 ? 2 : ph >= bg0 && ph < ba0 ? 0 : ph >= ba0 && ph < C - 1 ? 1 : 2;
    }
  };

  // ---------------------------------------------------------------- vehicles
  const vLane = new Int32Array(MAX_V), vNext = new Int32Array(MAX_V), vSeg = new Int32Array(MAX_V);
  const vS = new Float32Array(MAX_V), vV = new Float32Array(MAX_V), vAcc = new Float32Array(MAX_V), vFac = new Float32Array(MAX_V);
  const vKind = new Uint8Array(MAX_V), vLat = new Float32Array(MAX_V), vSeed = new Float32Array(MAX_V);
  const vBrake = new Float32Array(MAX_V), vCommit = new Uint8Array(MAX_V), vStuck = new Float32Array(MAX_V), vGhost = new Float32Array(MAX_V);
  const vTrX = new Float32Array(MAX_V), vTrZ = new Float32Array(MAX_V), vTrDX = new Float32Array(MAX_V), vTrDZ = new Float32Array(MAX_V), vTrL = new Float32Array(MAX_V);
  const vTurn = new Int8Array(MAX_V), vWaitSig = new Uint8Array(MAX_V);

  const rnd = (() => { let a = 0x9e3779b9; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();

  const chooseNext = (l, kind) => {
    const n = lTo[l];
    if (portal[n]) return -2;
    const ex = endDX(l), ez = endDZ(l);
    let tot = 0;
    for (let k = outStart[n]; k < outStart[n + 1]; k++) {
      const o = outList[k]; if (o === lRev[l]) continue;
      tot += laneW(o, ex, ez, kind);
    }
    if (tot <= 0) return lRev[l] >= 0 ? lRev[l] : -2; // dead end: U-turn
    let r = rnd() * tot;
    for (let k = outStart[n]; k < outStart[n + 1]; k++) {
      const o = outList[k]; if (o === lRev[l]) continue;
      r -= laneW(o, ex, ez, kind);
      if (r <= 0) return o;
    }
    return lRev[l] >= 0 ? lRev[l] : -2;
  };
  function laneW(o, ex, ez, kind) {
    const c = ex * pDX[lStart[o]] + ez * pDZ[lStart[o]];
    let w = PREF[lCls[o]] * (c > 0.7 ? 1 : c > -0.3 ? 0.5 : 0.12);
    if (kind === 2 && lCls[o] >= 2) w *= 0.08;               // buses stay on the big roads
    const tn = lTo[o]; if (portal[tn]) w *= 0.35;             // linger in the city a little
    return w;
  }
  const setTurn = (i) => {
    const l = vLane[i], o = vNext[i];
    if (o < 0) { vTurn[i] = 0; return; }
    const cr = endDX(l) * pDZ[lStart[o]] - endDZ(l) * pDX[lStart[o]]; // >0: right turn (x east, z south)
    vTurn[i] = cr > 0.5 ? -1 : cr < -0.5 ? 1 : 0;
  };

  // --- spawn: per-lane counts from class density, scaled to TARGET
  let want = 0;
  const laneWant = new Float32Array(NL);
  for (let l = 0; l < NL; l++) {
    // only the part inside the visible disc counts
    let inside = 0;
    const s0 = lStart[l];
    for (let k = 0; k < lCount[l] - 1; k++) {
      const x = (pX[s0 + k] + pX[s0 + k + 1]) / 2, z = (pZ[s0 + k] + pZ[s0 + k + 1]) / 2;
      if (Math.hypot(x, z) < RADIUS * 0.98) inside += pS[s0 + k + 1] - pS[s0 + k];
    }
    laneWant[l] = inside * DENS[lCls[l]];
    want += laneWant[l];
  }
  const scale = Math.min(1, TARGET / Math.max(want, 1));
  let N = 0;
  const kindFor = (cls, prevBike) => {
    if (prevBike && rnd() < 0.55) return 0;                     // motorbike swarms
    const r = rnd();
    if (cls <= 1) return r < 0.7 ? 0 : r < 0.97 ? 1 : 2;
    if (cls === 2) return r < 0.78 ? 0 : r < 0.995 ? 1 : 2;
    return r < 0.86 ? 0 : 1;
  };
  const initVehicle = (i, l, s, kind) => {
    vLane[i] = l; vS[i] = s; vKind[i] = kind; vSeed[i] = rnd();
    vFac[i] = kind === 0 ? 0.85 + rnd() * 0.3 : kind === 1 ? 0.9 + rnd() * 0.2 : 0.75 + rnd() * 0.1;
    const hw = lHalfW[l];
    vLat[i] = kind === 0 ? (rnd() - 0.5) * Math.min(hw * 1.4, 3.4) : (rnd() - 0.5) * Math.min(hw * 0.25, 0.6);
    vV[i] = VMAX[lCls[l]] * vFac[i] * (0.4 + rnd() * 0.5);
    vNext[i] = chooseNext(l, kind); setTurn(i);
    vSeg[i] = lStart[l]; vTrL[i] = 0; vCommit[i] = 0; vStuck[i] = 0; vGhost[i] = 0; vBrake[i] = 0;
  };
  for (let l = 0; l < NL && N < MAX_V; l++) {
    const exp = laneWant[l] * scale;
    let n = Math.floor(exp) + (rnd() < exp - Math.floor(exp) ? 1 : 0);
    if (!n) continue;
    const len = lLen[l];
    const ss = [];
    for (let k = 0; k < n; k++) ss.push(rnd() * len);
    ss.sort((a, b) => a - b);
    let last = -Infinity, lastKind = -1;
    for (const s0 of ss) {
      if (N >= MAX_V) break;
      const kind = kindFor(lCls[l], lastKind === 0);
      let s = s0;
      if (kind === 0 && lastKind === 0 && rnd() < 0.6) s = last + 0.6 + rnd() * 2.2;   // cluster right behind
      const minGap = (K_LEN[kind] + (lastKind >= 0 ? K_LEN[lastKind] : 0)) / 2 + (kind === 0 && lastKind === 0 ? 0.3 : K_S0[kind]);
      if (s < last + minGap) s = last + minGap;
      if (s > len - 1) break;
      initVehicle(N++, l, s, kind);
      last = s; lastKind = kind;
    }
  }

  // ---------------------------------------------------------------- per-frame scratch
  const keys = new Float64Array(N), order = new Int32Array(N), leader = new Int32Array(N);
  const laneTail = new Int32Array(NL).fill(-1), touched = new Int32Array(N);
  let nTouched = 0;

  const STRIDE = 9; // x y z | dx dz | brake kind turn cls
  const buf = new Float32Array(N * STRIDE);
  const ib = new THREE.InterleavedBuffer(buf, STRIDE).setUsage(THREE.DynamicDrawUsage);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.InterleavedBufferAttribute(ib, 3, 0));
  geo.setAttribute('aDir', new THREE.InterleavedBufferAttribute(ib, 2, 3));
  geo.setAttribute('aInfo', new THREE.InterleavedBufferAttribute(ib, 4, 5));

  function respawn(i) {
    for (let tries = 0; tries < 6 && entries.length; tries++) {
      const l = entries[Math.floor(rnd() * entries.length)];
      const tl = laneTail[l];
      if (tl >= 0 && vS[tl] < 14) continue;
      const kind = kindFor(lCls[l], false);
      initVehicle(i, l, 0, kind);
      vV[i] = VMAX[lCls[l]] * vFac[i] * 0.7;
      return;
    }
    // nowhere free: U-turn instead
    const r = lRev[vLane[i]];
    if (r >= 0) { enterLane(i, r, 0); } else { vS[i] = lLen[vLane[i]]; vV[i] = 0; }
  }
  function enterLane(i, l, carry) {
    const old = vLane[i];
    const e = lStart[old] + lCount[old] - 1;
    vTrX[i] = pX[e]; vTrZ[i] = pZ[e]; vTrDX[i] = pDX[e]; vTrDZ[i] = pDZ[e];
    vLane[i] = l; vS[i] = carry; vSeg[i] = lStart[l];
    vTrL[i] = Math.min(9, lLen[l] * 0.6);
    vCommit[i] = 0;
    vNext[i] = chooseNext(l, vKind[i]); setTurn(i);
  }

  // ---------------------------------------------------------------- simulation step
  function step(t, dt) {
    updateSignals(t);
    // --- leaders: sort by (lane, s)
    for (let k = 0; k < nTouched; k++) laneTail[touched[k]] = -1;
    nTouched = 0;
    for (let i = 0; i < N; i++) {
      const sq = Math.min(32767, Math.max(0, (vS[i] * 16) | 0));
      keys[i] = (vLane[i] * 32768 + sq) * 4096 + i;
    }
    keys.sort();
    for (let j = 0; j < N; j++) { const k = keys[j]; order[j] = k - Math.floor(k / 4096) * 4096; }
    for (let j = 0; j < N; j++) {
      const i = order[j], l = vLane[i];
      const nx = j + 1 < N ? order[j + 1] : -1;
      leader[i] = nx >= 0 && vLane[nx] === l ? nx : -1;
      if (j === 0 || vLane[order[j - 1]] !== l) { laneTail[l] = i; touched[nTouched++] = l; }
    }

    let sumV = 0, stopped = 0, atRed = 0;
    for (let i = 0; i < N; i++) {
      const l = vLane[i], kind = vKind[i], len = lLen[l];
      const s = vS[i], v = vV[i];
      const v0 = VMAX[lCls[l]] * vFac[i];
      const aMax = K_A[kind], bC = K_B[kind], halfL = K_LEN[kind] * 0.5;
      const sqab = 2 * Math.sqrt(aMax * bC);
      // turn slowdown: limit speed so the vehicle can reach the turn speed at the lane end
      let vDes = v0;
      const o = vNext[i];
      const dEnd = len - s;
      if (o >= 0 && dEnd < 45) {
        const c = endDX(l) * pDX[lStart[o]] + endDZ(l) * pDZ[lStart[o]];
        const vt = v0 * (1 - 0.6 * smooth(0.6, -0.6, c) - 0.25 * smooth(1, 0.6, c));
        vDes = Math.min(vDes, Math.sqrt(vt * vt + 2.2 * dEnd));
      }
      const r = v / Math.max(vDes, 0.1);
      let inter = 0;
      // leader (motorbikes slip past laterally-separated motorbikes)
      const ghost = vGhost[i] > 0;
      if (!ghost) {
        let j = leader[i], skips = 0;
        while (j >= 0 && kind === 0 && vKind[j] === 0 && Math.abs(vLat[j] - vLat[i]) > 0.8 && skips < 3) { j = leader[j]; skips++; }
        let gap = 0, dv = 0, has = false;
        if (j >= 0) { gap = vS[j] - s - K_LEN[vKind[j]] * 0.5 - halfL; dv = v - vV[j]; has = true; }
        else if (o >= 0) {
          const k = laneTail[o];
          if (k >= 0 && k !== i) { gap = dEnd + vS[k] - K_LEN[vKind[k]] * 0.5 - halfL; dv = v - vV[k]; has = true; }
        }
        if (has) {
          const ss = K_S0[kind] + Math.max(0, v * K_T[kind] + (v * dv) / sqab);
          const q = ss / Math.max(gap, 0.2);
          inter = q * q;
        }
      }
      // signal stop line
      vWaitSig[i] = 0;
      const sg = lSig[l];
      if (sg >= 0) {
        const front = s + halfL, stop = lStop[l];
        if (front < stop + 0.5) {
          const col = sigCol[2 * sg + lAxisB[l]];
          if (col !== 0 && !vCommit[i]) {
            const gap = stop - front;
            const need = (v * v) / (2 * Math.max(gap, 0.05));
            if (col === 1 ? need > 3.4 : need > 7.5) vCommit[i] = 1;         // dilemma zone: go
            else {
              const ss = 0.3 + Math.max(0, v * 0.4 + (v * v) / sqab);
              const q = ss / Math.max(gap, 0.2);
              inter = Math.max(inter, q * q);
              if (gap < 25) vWaitSig[i] = 1;
            }
          }
        }
      }
      let acc = aMax * (1 - r * r * r * r - inter);
      if (acc < -9) acc = -9;
      let nv = v + acc * dt;
      if (nv < 0) nv = 0;
      vAcc[i] = (nv - v) / Math.max(dt, 1e-4);
      vV[i] = nv;
      vS[i] = s + nv * dt;
      // stuck (gridlock on a loop, spill-back deadlock): ghost through for a moment
      if (nv < 0.15 && !vWaitSig[i]) { vStuck[i] += dt; if (vStuck[i] > 18) { vGhost[i] = 3; vStuck[i] = 0; } } else vStuck[i] = 0;
      if (vGhost[i] > 0) vGhost[i] -= dt;
      // brake lamps: on fast, off slower
      const bt = vAcc[i] < -0.9 || nv < 0.5 ? 1 : 0;
      vBrake[i] += (bt - vBrake[i]) * Math.min(1, dt * (bt ? 14 : 3));
      // lane change at the end
      let guard = 0;
      while (vS[i] >= lLen[vLane[i]] && guard++ < 4) {
        const nl = vNext[i], carry = vS[i] - lLen[vLane[i]];
        if (nl < 0) { respawn(i); break; }
        enterLane(i, nl, carry);
      }
      sumV += nv;
      if (nv < 0.5) { stopped++; if (vWaitSig[i]) atRed++; }
    }
    stats.count = N;
    stats.avgSpeed = N ? (sumV / N) * 3.6 : 0;
    stats.stopped = stopped;
    stats.atRed = atRed;
  }

  // ---------------------------------------------------------------- write instance buffer
  function writeBuffer(t) {
    for (let i = 0; i < N; i++) {
      const l = vLane[i], s = Math.min(vS[i], lLen[l]);
      const end = lStart[l] + lCount[l] - 2;
      let k = vSeg[i];
      if (k < lStart[l] || k > end) k = lStart[l];
      while (k < end && pS[k + 1] < s) k++;
      vSeg[i] = k;
      let dx = pDX[k], dz = pDZ[k];
      const u = s - pS[k];
      let x = pX[k] + dx * u, z = pZ[k] + dz * u;
      // smooth turn through the junction: blend from the previous lane's extrapolated end
      const tl = vTrL[i];
      if (tl > 0 && s < tl) {
        const w = smooth(0, 1, s / tl);
        const ax = vTrX[i] + vTrDX[i] * s, az = vTrZ[i] + vTrDZ[i] * s;
        x = ax + (x - ax) * w; z = az + (z - az) * w;
        dx = vTrDX[i] + (dx - vTrDX[i]) * w; dz = vTrDZ[i] + (dz - vTrDZ[i]) * w;
        const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
      }
      let lat = vLat[i];
      if (vKind[i] === 0) lat += Math.sin(t * 0.45 + vSeed[i] * 40) * 0.22; // motorbikes weave
      x += -dz * lat; z += dx * lat;
      const o = i * STRIDE;
      buf[o] = x; buf[o + 1] = K_Y[vKind[i]]; buf[o + 2] = z;
      buf[o + 3] = dx; buf[o + 4] = dz;
      buf[o + 5] = vBrake[i];
      buf[o + 6] = vKind[i] + vSeed[i] * 0.5;
      const blink = vTurn[i] !== 0 && (lLen[l] - s < 35 || (tl > 0 && s < tl)) ? 1 : 0;
      buf[o + 7] = vTurn[i] * blink;
      buf[o + 8] = lCls[l];
    }
    ib.needsUpdate = true;
  }

  // ---------------------------------------------------------------- material
  const uRes = { value: new THREE.Vector2(1920, 1080) };
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...U, uRes },
    transparent: true, depthWrite: false, depthTest: true,
    // premultiplied: lights add, the dark body/halo (alpha) darkens the road ribbon under it
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    vertexShader: /* glsl */ `${GLSL_COMMON}
      uniform float uReveal; uniform vec2 uRes;
      attribute vec2 aDir; attribute vec4 aInfo;
      varying vec2 vAx; varying vec4 vGeo; varying vec3 vHead; varying vec3 vTail;
      varying vec3 vMisc; // body alpha, beam length (px), turn
      varying vec2 vKS;   // kind, seed
      void main(){
        float kind = floor(aInfo.y + 0.01); float seed = fract(aInfo.y) * 2.0;
        float L = kind < 0.5 ? 1.9 : kind < 1.5 ? 4.4 : 11.5;
        float W = kind < 0.5 ? 0.8 : kind < 1.5 ? 1.8 : 2.5;
        vec3 c = position;
        vec3 d3 = vec3(aDir.x, 0.0, aDir.y);
        mat4 VP = projectionMatrix * viewMatrix;
        vec4 cc = VP * vec4(c, 1.0);
        vKS = vec2(kind, seed);
        if (cc.w < 2.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vGeo = vec4(0.0); vHead = vTail = vec3(0.0); vMisc = vec3(0.0); vAx = vec2(0.0, 1.0); return; }
        vec4 cf = VP * vec4(c + d3 * L * 0.5, 1.0), cb = VP * vec4(c - d3 * L * 0.5, 1.0);
        vec2 pf = cf.xy / max(cf.w, 0.5) * 0.5 * uRes, pb = cb.xy / max(cb.w, 0.5) * 0.5 * uRes;
        vec2 ax = pf - pb; float lp = length(ax);
        vAx = lp > 1e-3 ? ax / lp : vec2(0.0, 1.0);
        float depth = cc.w;
        float focal = 0.5 * uRes.y * projectionMatrix[1][1];
        float wp = W * focal / depth;
        float lightR = max(1.1, (kind < 0.5 ? 0.45 : 0.55) * focal / depth);
        float hl = max(lp * 0.5, lightR * 1.15);
        float hw = wp * 0.5;
        float big = smoothstep(10.0, 40.0, hl * 2.0);
        float beam = big * min(hl * 2.0 * 1.8, 90.0);
        float half_ = max(hl + beam, hw) + lightR * 4.5;
        float size = clamp(2.0 * half_, 3.0, 200.0);
        vGeo = vec4(hl, hw, lightR, size);

        // view-dependent lamps: headlights point forward, taillights backward (timelapse read:
        // one carriageway white, the other red)
        vec3 toCam = normalize(cameraPosition - c);
        float f = dot(d3, toCam);
        float headK = mix(0.2, 1.0, smoothstep(-0.25, 0.8, f));
        float tailK = mix(0.3, 1.0, smoothstep(-0.25, 0.8, -f));
        float cls = aInfo.w;
        float roadK = cls < 0.5 ? 1.0 : cls < 1.5 ? 0.85 : cls < 2.5 ? 0.7 : 0.55;
        // golden halogen on motorbikes / older cars, a few cool LED heads
        vec3 hc = seed > 0.72 && kind > 0.5 ? vec3(0.86, 0.93, 1.05) : vec3(1.0, 0.78, 0.46);
        vec3 head = hc * (kind < 0.5 ? 0.95 : 1.25) * headK * roadK;
        float brake = aInfo.x;
        vec3 tail = vec3(1.0, 0.022, 0.008) * (0.7 + 1.5 * brake) * tailK * roadK * (kind < 0.5 ? 0.8 : 1.0);
        // the city grows in with uReveal, melts into the dark at the disc edge and in fog
        float vis = edgeFade(c) * smoothstep(uReveal, uReveal - 200.0, length(c.xz));
        // hdrByDist keeps near vehicles under the bloom threshold; the 1.3 lift near the camera
        // stays below it too (warm-white luminance < 0.8) but keeps them readable in chase
        float nearLift = mix(1.3, 1.0, smoothstep(450.0, 1500.0, depth));
        vHead = addFog(hdrByDist(head, c, 1.0) * nearLift, c) * vis;
        vTail = addFog(hdrByDist(tail, c, 1.0) * nearLift, c) * vis;
        float fogK = 1.0 - fogF(c);
        vMisc = vec3((0.35 + 0.4 * big) * vis * fogK, beam, aInfo.z);
        // points have one depth for the whole sprite: pull it toward the camera so the ground
        // never clips the rear half (same screen position, it moves along the view ray)
        vec3 pulled = c + toCam * min(L * 0.5 + 2.5, depth * 0.3);
        gl_Position = VP * vec4(pulled, 1.0);
        gl_PointSize = size;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vAx; varying vec4 vGeo; varying vec3 vHead; varying vec3 vTail; varying vec3 vMisc; varying vec2 vKS;
      float blob(vec2 p, vec2 c, float r){ vec2 q = p - c; return exp(-dot(q, q) / (r * r)); }
      void main(){
        float size = vGeo.w;
        if (size < 0.5) discard;
        vec2 pc = (gl_PointCoord - 0.5) * size; pc.y = -pc.y;
        vec2 p = vec2(dot(pc, vAx), dot(pc, vec2(-vAx.y, vAx.x)));   // along, left
        float hl = vGeo.x, hw = vGeo.y, r = vGeo.z;
        float kind = vKS.x;
        float twin = step(0.5, kind);
        float lx = hw * 0.66 * twin;
        float uf = hl - r * 0.5, ub = -hl + r * 0.5;
        float head = blob(p, vec2(uf, lx), r) + twin * blob(p, vec2(uf, -lx), r);
        float tail = blob(p, vec2(ub, lx), r) + twin * blob(p, vec2(ub, -lx), r);
        if (kind > 1.5) tail += 0.5 * blob(p, vec2(ub, 0.0), r);                 // bus: third lamp
        // soft sparkle halo so beads hold up on bright ribbons
        head += 0.26 * blob(p, vec2(uf, 0.0), r * 3.2);
        tail += 0.22 * blob(p, vec2(ub, 0.0), r * 3.0);
        vec3 col = vHead * head + vTail * tail;

        // body: dark rounded rectangle (premultiplied alpha), plus a dark halo around tiny beads
        vec2 q = abs(p) - vec2(hl, max(hw, r * 0.8)) * 0.96;
        float sd = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
        float body = 1.0 - smoothstep(-0.6, 0.6, sd);
        float halo = exp(-max(sd, 0.0) * max(sd, 0.0) / (r * r * 3.0));
        float a = vMisc.x * max(body * 0.85, halo * 0.7);
        // up close: a faint blue-glass body with a thin cyan rim (matches the building outlines)
        float bigK = smoothstep(8.0, 30.0, hl * 2.0);
        col += vec3(0.010, 0.024, 0.045) * body * bigK * vMisc.x;
        col += vec3(0.2, 0.55, 0.8) * (1.0 - smoothstep(0.0, 1.1, abs(sd))) * 0.10 * bigK * vMisc.x;
        // bus: warm lit window strip
        if (kind > 1.5) col += vec3(1.0, 0.7, 0.4) * 0.06 * bigK * step(abs(p.y), hw * 0.75) * step(hw * 0.45, abs(p.y)) * step(-hl * 0.85, p.x) * step(p.x, hl * 0.7) * step(0.35, fract(p.x / max(hl * 0.18, 1.0)));
        // headlight pool on the road ahead (only up close)
        float bl = vMisc.y;
        if (bl > 1.0 && p.x > hl) {
          float tt = (p.x - hl) / bl;
          float wdt = hw * (0.9 + 1.4 * tt) + r;
          float cone = (1.0 - smoothstep(0.55, 1.0, abs(p.y) / wdt)) * exp(-tt * 2.6) * (1.0 - smoothstep(0.7, 1.0, tt));
          col += vHead * cone * 0.09;
        }
        // turn indicator (amber, blinking) on the turning side, front and rear corners
        float turn = vMisc.z;
        if (abs(turn) > 0.5) {
          float on = step(0.5, fract(uTime * 1.6 + vKS.y * 7.0));
          float side = sign(turn) * max(hw, r) * 0.95;
          float ind = blob(p, vec2(hl * 0.9, side), r * 0.9) + blob(p, vec2(-hl * 0.9, side), r * 0.9);
          col += vec3(1.0, 0.42, 0.04) * ind * on * 0.9 * smoothstep(4.0, 12.0, hl * 2.0) * min(1.0, vMisc.x * 2.0);
        }
        gl_FragColor = vec4(col, a);
      }`,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 4;
  const tmpRes = new THREE.Vector2();
  points.onBeforeRender = (renderer) => { renderer.getDrawingBufferSize(tmpRes); uRes.value.copy(tmpRes); };
  const group = new THREE.Group();
  group.add(points);

  // ---------------------------------------------------------------- api
  const stats = { count: N, avgSpeed: 0, stopped: 0, atRed: 0, ms: 0, msMax: 0, lanes: NL, nodes: NN, onewayWays: G.onewayWays, signalsMapped: 0 };
  for (let i = 0; i < NSIG; i++) if (approaches[i].length) stats.signalsMapped++;
  const perf = new Float32Array(240);
  let perfI = 0;

  // warm-up: let queues and platoons form before the first frame
  for (let k = 0; k < 120; k++) step(-12 + k * 0.1, 0.1);

  const api = {
    group, stats,
    update(t, dt, camera) {
      const t0 = performance.now();
      if (dt > 0) step(t, Math.min(dt, 0.05));
      writeBuffer(t);
      const ms = performance.now() - t0;
      perf[perfI++ % perf.length] = ms;
      stats.ms += (ms - stats.ms) * 0.05;
      if (perfI % 240 === 0) { let m = 0; for (let k = 0; k < perf.length; k++) m = Math.max(m, perf[k]); stats.msMax = m; }
    },
    /** align phase A with the hero route's heading at on-route signals (call once) */
    setRoute: setRouteAxes,
    // ---- dev helpers
    perf() { const a = Array.from(perf.slice(0, Math.min(perfI, perf.length))).sort((x, y) => x - y); return a.length ? { n: a.length, avg: a.reduce((x, y) => x + y, 0) / a.length, p50: a[a.length >> 1], p95: a[Math.floor(a.length * 0.95)], max: a[a.length - 1] } : null; },
    /** vehicles queued (v < 0.5, within 60 m of the stop line) on each approach of signal i */
    queueAt(i) {
      let a = 0, b = 0;
      for (let v = 0; v < N; v++) {
        const l = vLane[v];
        if (lSig[l] !== i || vV[v] > 0.5 || lStop[l] - vS[v] > 60) continue;
        if (lAxisB[l]) b++; else a++;
      }
      return { A: a, B: b, colA: ['green', 'amber', 'red'][sigCol[2 * i]], colB: ['green', 'amber', 'red'][sigCol[2 * i + 1]] };
    },
    /** signals ranked by number of approaching arterial lanes (good camera targets) */
    busiestSignals(n = 5) {
      const sc = approaches.map((ap, i) => ({ i, x: sigList[i].x, z: sigList[i].z, name: sigList[i].name, lanes: ap.length, score: ap.reduce((s, l) => s + (4 - lCls[l]), 0) }));
      return sc.sort((a, b) => b.score - a.score).slice(0, n);
    },
  };
  return api;
}

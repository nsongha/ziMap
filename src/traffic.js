// Discrete vehicle traffic on the real OSM road graph: motorbike swarms, cars and a few buses
// driving on the right in real lanes, car-following (IDM, lane-aware), lane changes, turning at
// junctions, queueing at the real traffic signals (signals.js) and behind the hero vehicle.
//
// Draw calls: 2. One Points object (each vehicle drawn in the fragment shader as a headlight pair
// at the front, a red taillight at the back, a faint dark body and, up close, a headlight pool and
// turn indicators) and one congestion-tint ribbon mesh under the queues.
//
// CPU side: typed arrays only, no per-frame allocation. Per frame: one Float64 sort to find
// leaders (carriageway-major, position-minor), one pass of IDM, one pass writing the interleaved
// instance buffer. HUD aggregates (density grid, hotspots, tint) run at 1-4 Hz.
//
// Lane geometry matches city.js road rendering (lane width 3.2 m, centre-based): a road is
// l * 3.2 + 1 m wide around the OSM centreline. One-way: l lanes spread evenly over the width.
// Two-way: a centre line; each direction owns its half, split into floor(l / 2) lanes (min 1).
import * as THREE from 'three';
import { GLSL_COMMON, RADIUS } from './util.js';

// ---------------------------------------------------------------- tuning
const CLS = { motorway: 0, trunk: 0, primary: 0, secondary: 1, tertiary: 2, residential: 3, unclassified: 3, living_street: 3 };
const TYPE = { motorway: 0, trunk: 0, primary: 1, secondary: 2, tertiary: 3, residential: 4, unclassified: 4, living_street: 4 };
const TYPE_NAMES = ['trunk', 'primary', 'secondary', 'tertiary', 'residential'];
const VMAX = [12.5, 10.5, 8.5, 6.2];            // m/s free speed by class (urban Saigon)
const DENS = [1 / 20, 1 / 50, 1 / 150, 1 / 420]; // vehicles per carriageway-metre at spawn (per lane of a 1-lane road)
const PREF = [2.6, 2.0, 1.1, 0.5];               // junction preference by class
// carriageway geometry, identical to city.js buildRoads: width = lanes * 3.2 + 1 m shoulder (else
// by class), one-way lanes split the width evenly, two-way roads give each direction half the width
// split into floor(lanes / 2) lanes (min 1)
const LANE_W = 3.2, SHOULDER = 1.0;
const ROAD_W = { motorway: 18, trunk: 16, primary: 12, secondary: 9, tertiary: 7, residential: 4.5, unclassified: 4.5, living_street: 3.5 };
const STOP_BACK = 10;                            // m: stop line before the junction node
const SIG_R = 25;                                // m: signal -> graph nodes radius
const DOMAIN = RADIUS * 1.04;
const MAX_V = 4096;                              // sort-key packing limit
const TARGET = 3000;
const HERO_BACK = 7;                             // m: hero obstacle, centre to rear bumper

// kinds: 0 motorbike, 1 car, 2 bus
const K_LEN = [1.9, 4.4, 11.5], K_W = [0.8, 1.8, 2.5], K_S0 = [0.7, 2.0, 2.8], K_T = [0.55, 1.1, 1.5], K_A = [2.6, 2.0, 1.1], K_B = [3.2, 2.8, 2.2];
const K_Y = [0.95, 0.75, 1.3];

const smooth = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
const ascii = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toUpperCase();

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

  const ways = city.roads.filter((r) => r.t in CLS);
  const hasTags = ways.some((r) => 'o' in r || 'l' in r);
  // per way: travel direction relative to the drawing (0 two-way, 1 forward, -1 reversed) and
  // lanes forward / backward relative to the drawing
  const wayDir = new Map();
  if (hasTags) {
    for (const r of ways) wayDir.set(r, r.o === 1 ? 1 : r.o === -1 ? -1 : 0);
  } else {
    // fallback heuristic: split carriageways = a same-named way running antiparallel 5-40 m to the
    // side (each carriageway is drawn in its travel direction) + roundabout rings by name
    const byName = new Map();
    ways.forEach((r) => { if (r.n) { let a = byName.get(r.n); if (!a) byName.set(r.n, (a = [])); a.push(r); } });
    const ring = /^(Công trường|Ngã (sáu|bảy|tư|năm)|Vòng xoay|Bùng binh)/i;
    for (const r of ways) {
      wayDir.set(r, 0);
      if (!r.n) continue;
      if (ring.test(r.n)) { wayDir.set(r, 1); continue; }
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
      if (tries && hits >= Math.min(2, tries)) wayDir.set(r, 1);
    }
  }
  let oneways = 0;
  const wayN = new Map(), wayLW = new Map(), wayOff = new Map();
  for (const r of ways) {
    const dir = wayDir.get(r);
    const w = r.l ? r.l * LANE_W + SHOULDER : ROAD_W[r.t];
    if (dir !== 0) {
      const n = r.l ? r.l : Math.max(1, Math.round(w / LANE_W));
      wayN.set(r, n); wayLW.set(r, w / n); wayOff.set(r, 0);
      oneways++;
    } else {
      const lanes = r.l ? r.l : Math.max(2, Math.round(w / LANE_W));
      const n = Math.max(1, Math.floor(lanes / 2));
      wayN.set(r, n); wayLW.set(r, w / 2 / n); wayOff.set(r, w / 4);
    }
  }

  // --- segments (deduped), clipped to the disc
  const segA = [], segB = [], segC = [], segT = [], segDir = [], segSub = [], segLW = [], segOff = [], segN = [];
  const seen = new Set();
  for (const r of ways) {
    const cls = CLS[r.t], typ = TYPE[r.t], dir = wayDir.get(r), nsub = wayN.get(r), lw = wayLW.get(r), off = wayOff.get(r), p = r.p;
    let prev = -1;
    for (let k = 0; k < p.length; k += 2) {
      const x = p[k], z = p[k + 1];
      if (Math.hypot(x, z) > DOMAIN) { prev = -1; continue; }
      const id = snap(x, z);
      if (prev >= 0 && prev !== id) {
        const key = prev < id ? prev * 1e6 + id : id * 1e6 + prev;
        if (!seen.has(key)) {
          seen.add(key);
          // stored a -> b in the drawn direction
          segA.push(prev); segB.push(id); segC.push(cls); segT.push(typ); segDir.push(dir); segSub.push(nsub); segLW.push(lw); segOff.push(off); segN.push(r.n || '');
        }
      }
      prev = id;
    }
  }
  const NN = nX.length, NS = segA.length;
  const inc = Array.from({ length: NN }, () => []);
  for (let s = 0; s < NS; s++) { inc[segA[s]].push(s); inc[segB[s]].push(s); }
  return { nX, nZ, NN, NS, segA, segB, segC, segT, segDir, segSub, segLW, segOff, segN, inc, oneways, hasTags };
}

// ---------------------------------------------------------------- build
export function buildTraffic(city, signals, U) {
  const G = buildGraph(city);
  const { nX, nZ, NN, NS, segA, segB, segC, segT, segDir, segSub, segLW, segOff, segN, inc } = G;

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
  // (a node also splits a chain where class, direction or lane counts change)
  const isJ = new Uint8Array(NN);
  const sameCfg = (a, b, n) => {
    if (segC[a] !== segC[b]) return false;
    // compare in a common orientation: both oriented away from node n
    const fa = segA[a] === n, fb = segA[b] === n;
    const da = fa ? segDir[a] : -segDir[a], db = fb ? segDir[b] : -segDir[b];
    if (da !== -db) return false; // continuing through n flips one of them
    return segSub[a] === segSub[b] && Math.abs(segLW[a] - segLW[b]) < 0.01;
  };
  for (let n = 0; n < NN; n++) {
    const e = inc[n];
    isJ[n] = e.length !== 2 || !sameCfg(e[0], e[1], n) || forced[n] || nodeSig[n] >= 0 ? 1 : 0;
  }
  const used = new Uint8Array(NS);
  const links = []; // {nodes, cls, typ, dir: 0 two-way | 1 along nodes | -1 against, nSub (per direction), lw, off, name}
  const trace = (start, s0) => {
    const nodes = [start];
    let cur = start, s = s0;
    const along = segA[s0] === start; // traversing s0 in its drawn direction?
    const dir = along ? segDir[s0] : -segDir[s0];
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
    links.push({ nodes, cls: segC[s0], typ: segT[s0], dir, nSub: segSub[s0], lw: segLW[s0], off: segOff[s0], name: segN[s0] });
  };
  for (let n = 0; n < NN; n++) if (isJ[n]) for (const s of inc[n]) if (!used[s]) trace(n, s);
  for (let s = 0; s < NS; s++) if (!used[s]) { isJ[segA[s]] = 1; trace(segA[s], s); } // pure loops

  // --- directed carriageways ("lanes" below): polyline at the centre of that direction's lanes
  const PX = [], PZ = [], PS = [], PDX = [], PDZ = [];
  const L = { start: [], count: [], len: [], cls: [], typ: [], from: [], to: [], rev: [], nSub: [], lw: [], name: [] };
  const names = [''], nameIdx = new Map([['', 0]]);
  const addLane = (nodes, cls, typ, off, nSub, lw, name) => {
    const xs = [], zs = [];
    for (const n of nodes) {
      const x = nX[n], z = nZ[n];
      if (xs.length && (xs[xs.length - 1] - x) ** 2 + (zs[zs.length - 1] - z) ** 2 < 0.09) continue;
      xs.push(x); zs.push(z);
    }
    if (xs.length < 2) return -1;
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
    let ni = nameIdx.get(name);
    if (ni === undefined) { ni = names.length; names.push(name); nameIdx.set(name, ni); }
    const id = L.start.length;
    L.start.push(start); L.count.push(m); L.len.push(Math.max(acc, 0.5)); L.cls.push(cls); L.typ.push(typ);
    L.from.push(nodes[0]); L.to.push(nodes[nodes.length - 1]); L.rev.push(-1); L.nSub.push(nSub); L.lw.push(lw); L.name.push(ni);
    return id;
  };
  for (const lk of links) {
    // the polyline runs down the middle of that direction's lanes (right half on two-way roads)
    if (lk.dir === 0) {
      const f = addLane(lk.nodes, lk.cls, lk.typ, lk.off, lk.nSub, lk.lw, lk.name);
      const b = addLane(lk.nodes.slice().reverse(), lk.cls, lk.typ, lk.off, lk.nSub, lk.lw, lk.name);
      if (f >= 0 && b >= 0) { L.rev[f] = b; L.rev[b] = f; }
    } else if (lk.dir === 1) addLane(lk.nodes, lk.cls, lk.typ, 0, lk.nSub, lk.lw, lk.name);
    else addLane(lk.nodes.slice().reverse(), lk.cls, lk.typ, 0, lk.nSub, lk.lw, lk.name);
  }
  const NL = L.start.length;
  const lStart = Int32Array.from(L.start), lCount = Int32Array.from(L.count), lLen = Float32Array.from(L.len);
  const lCls = Uint8Array.from(L.cls), lTyp = Uint8Array.from(L.typ), lFrom = Int32Array.from(L.from), lTo = Int32Array.from(L.to), lRev = Int32Array.from(L.rev);
  const lSub = Uint8Array.from(L.nSub, (n) => Math.max(1, Math.min(6, n))), lName = Int32Array.from(L.name);
  const lLW = Float32Array.from(L.lw);
  const lHalfW = Float32Array.from(lSub, (n, l) => (n * lLW[l]) / 2);
  const pX = Float32Array.from(PX), pZ = Float32Array.from(PZ), pS = Float32Array.from(PS), pDX = Float32Array.from(PDX), pDZ = Float32Array.from(PDZ);
  const endDX = (l) => pDX[lStart[l] + lCount[l] - 1], endDZ = (l) => pDZ[lStart[l] + lCount[l] - 1];
  const subLat = (l, j) => (j - (lSub[l] - 1) / 2) * lLW[l]; // j = 0 leftmost (inner) .. nSub-1 rightmost (kerb)
  const hudNames = names.map((n) => (n ? ascii(n) : ''));

  // node -> outgoing lanes (CSR)
  const outStart = new Int32Array(NN + 1);
  for (let l = 0; l < NL; l++) outStart[lFrom[l] + 1]++;
  for (let n = 0; n < NN; n++) outStart[n + 1] += outStart[n];
  const outList = new Int32Array(NL), fill = outStart.slice(0, NN);
  for (let l = 0; l < NL; l++) outList[fill[lFrom[l]]++] = l;
  const inDeg = new Uint16Array(NN);
  for (let l = 0; l < NL; l++) inDeg[lTo[l]]++;

  // portals: road ends at the faded disc edge. Vehicles leaving through one re-enter at another.
  const portal = new Uint8Array(NN);
  for (let n = 0; n < NN; n++) if (inc[n].length === 1 && Math.hypot(nX[n], nZ[n]) > RADIUS * 0.82) portal[n] = 1;
  const entryLanes = [];
  for (let l = 0; l < NL; l++) if (portal[lFrom[l]] && lCls[l] <= 2) entryLanes.push(l);
  const entries = Int32Array.from(entryLanes);

  // --- spatial grid of polyline segments (hero lookup)
  const GC = 25, GN = Math.ceil((DOMAIN * 2) / GC);
  const gHead = new Int32Array(GN * GN).fill(-1), gNext = new Int32Array(PX.length).fill(-1);
  const pLane = new Int32Array(PX.length).fill(-1);
  for (let l = 0; l < NL; l++) for (let k = lStart[l]; k < lStart[l] + lCount[l] - 1; k++) {
    pLane[k] = l;
    const mx = (pX[k] + pX[k + 1]) / 2, mz = (pZ[k] + pZ[k + 1]) / 2;
    const gx = Math.floor((mx + DOMAIN) / GC), gz = Math.floor((mz + DOMAIN) / GC);
    if (gx < 0 || gz < 0 || gx >= GN || gz >= GN) continue;
    const c = gz * GN + gx; gNext[k] = gHead[c]; gHead[c] = k;
  }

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
  const approaches = Array.from({ length: NSIG }, () => []);
  for (let l = 0; l < NL; l++) {
    const i = nodeSig[lTo[l]];
    if (i < 0 || nodeSig[lFrom[l]] === i) continue;
    approaches[i].push(l);
  }
  for (let i = 0; i < NSIG; i++) {
    const ap = approaches[i];
    if (!ap.length) continue;
    let best = -1, bs = -Infinity;
    for (const l of ap) { const sc = (4 - lCls[l]) * 1000 + Math.min(lLen[l], 900); if (sc > bs) { bs = sc; best = l; } }
    const ax = endDX(best), az = endDZ(best);
    for (const l of ap) {
      // a short link squeezed between two signalised junctions is part of the junction box:
      // no stop line there (otherwise it fills up and locks both junctions)
      if (lLen[l] < 22 && nodeSig[lFrom[l]] >= 0) continue;
      lSig[l] = i;
      lAxisB[l] = Math.abs(endDX(l) * ax + endDZ(l) * az) < 0.7 ? 1 : 0;
      lStop[l] = lLen[l] > STOP_BACK + 4 ? lLen[l] - STOP_BACK : lLen[l] * 0.3;
    }
  }
  let heroRoute = null;
  const setRouteAxes = (route) => {
    heroRoute = route;
    // on-route signals: phase A = the route's heading there (the hero obeys A)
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

  // --- screenlines for the flow count: arterial carriageways crossing 4 lines through the city
  const SCREEN = [[0, -450], [0, 420], [1, -380], [1, 480]]; // [axis 0: x = c | 1: z = c, c]
  const lGate = new Float32Array(NL).fill(-1);
  for (let l = 0; l < NL; l++) {
    if (lCls[l] > 1) continue;
    for (let k = lStart[l]; k < lStart[l] + lCount[l] - 1 && lGate[l] < 0; k++) {
      for (const [ax, c] of SCREEN) {
        const a0 = ax ? pZ[k] : pX[k], a1 = ax ? pZ[k + 1] : pX[k + 1];
        const o0 = ax ? pX[k] : pZ[k];
        if ((a0 - c) * (a1 - c) < 0 && Math.abs(o0) < RADIUS * 0.8) {
          lGate[l] = pS[k] + (pS[k + 1] - pS[k]) * ((c - a0) / (a1 - a0));
          break;
        }
      }
    }
  }

  // ---------------------------------------------------------------- vehicles
  const vLane = new Int32Array(MAX_V), vNext = new Int32Array(MAX_V), vSeg = new Int32Array(MAX_V);
  const vS = new Float32Array(MAX_V), vV = new Float32Array(MAX_V), vAcc = new Float32Array(MAX_V), vFac = new Float32Array(MAX_V);
  const vKind = new Uint8Array(MAX_V), vLat = new Float32Array(MAX_V), vLatT = new Float32Array(MAX_V), vSeed = new Float32Array(MAX_V);
  const vSub = new Int8Array(MAX_V), vLC = new Float32Array(MAX_V), vWeave = new Float32Array(MAX_V);
  const vBrake = new Float32Array(MAX_V), vCommit = new Uint8Array(MAX_V), vStuck = new Float32Array(MAX_V), vGhost = new Float32Array(MAX_V);
  const vTrX = new Float32Array(MAX_V), vTrZ = new Float32Array(MAX_V), vTrDX = new Float32Array(MAX_V), vTrDZ = new Float32Array(MAX_V), vTrL = new Float32Array(MAX_V);
  const vTurn = new Int8Array(MAX_V), vWaitSig = new Uint8Array(MAX_V);

  const rnd = (() => { let a = 0x9e3779b9; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();

  function laneW(o, ex, ez, kind) {
    const c = ex * pDX[lStart[o]] + ez * pDZ[lStart[o]];
    let w = PREF[lCls[o]] * (c > 0.7 ? 1 : c > -0.3 ? 0.5 : 0.12);
    if (kind === 2 && lCls[o] >= 2) w *= 0.08;               // buses stay on the big roads
    if (portal[lTo[o]]) w *= 0.35;                           // linger in the city a little
    return w;
  }
  const chooseNext = (l, kind) => {
    const n = lTo[l];
    if (portal[n]) return -2;
    const ex = endDX(l), ez = endDZ(l);
    let tot = 0;
    for (let k = outStart[n]; k < outStart[n + 1]; k++) { const o = outList[k]; if (o !== lRev[l]) tot += laneW(o, ex, ez, kind); }
    if (tot <= 0) return lRev[l] >= 0 ? lRev[l] : -2;        // dead end: U-turn (or leave)
    let r = rnd() * tot;
    for (let k = outStart[n]; k < outStart[n + 1]; k++) {
      const o = outList[k]; if (o === lRev[l]) continue;
      r -= laneW(o, ex, ez, kind);
      if (r <= 0) return o;
    }
    return lRev[l] >= 0 ? lRev[l] : -2;
  };
  const setTurn = (i) => {
    const l = vLane[i], o = vNext[i];
    if (o < 0) { vTurn[i] = 0; return; }
    const cr = endDX(l) * pDZ[lStart[o]] - endDZ(l) * pDX[lStart[o]]; // >0: right turn (x east, z south)
    vTurn[i] = cr > 0.5 ? -1 : cr < -0.5 ? 1 : 0;
  };
  // lane choice on a carriageway: turners keep to their side, motorbikes swarm across the width
  const pickSub = (i) => {
    const l = vLane[i], n = lSub[l];
    if (vKind[i] === 0) {
      vSub[i] = -1;
      const hw = Math.max(lHalfW[l] - 0.55, 0.3);
      vLatT[i] = (rnd() * 2 - 1) * hw * (vTurn[i] < 0 ? 0.3 : 1) + (vTurn[i] < 0 ? hw * 0.6 : vTurn[i] > 0 ? -hw * 0.3 : 0);
      return;
    }
    let j = vTurn[i] < 0 ? n - 1 : vTurn[i] > 0 ? 0 : Math.floor(rnd() * n);
    if (vKind[i] === 2) j = n - 1; // buses use the kerb lane
    vSub[i] = j;
    vLatT[i] = subLat(l, j) + (rnd() - 0.5) * 0.3;
  };

  // --- spawn: per-carriageway counts from class density x lane count, scaled to TARGET
  let want = 0;
  const laneWant = new Float32Array(NL);
  for (let l = 0; l < NL; l++) {
    let inside = 0;
    const s0 = lStart[l];
    for (let k = 0; k < lCount[l] - 1; k++) {
      const x = (pX[s0 + k] + pX[s0 + k + 1]) / 2, z = (pZ[s0 + k] + pZ[s0 + k + 1]) / 2;
      if (Math.hypot(x, z) < RADIUS * 0.98) inside += pS[s0 + k + 1] - pS[s0 + k];
    }
    laneWant[l] = inside * DENS[lCls[l]] * (0.6 + 0.4 * lSub[l]);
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
    vV[i] = VMAX[lCls[l]] * vFac[i] * (0.4 + rnd() * 0.5);
    vNext[i] = chooseNext(l, kind); setTurn(i);
    pickSub(i); vLat[i] = vLatT[i];
    vSeg[i] = lStart[l]; vTrL[i] = 0; vCommit[i] = 0; vStuck[i] = 0; vGhost[i] = 0; vBrake[i] = 0; vLC[i] = rnd() * 4; vWeave[i] = 4 + rnd() * 8;
  };
  for (let l = 0; l < NL && N < MAX_V; l++) {
    const exp = laneWant[l] * scale;
    const n = Math.floor(exp) + (rnd() < exp - Math.floor(exp) ? 1 : 0);
    if (!n) continue;
    const len = lLen[l], perLane = Math.max(1, lSub[l] * 0.75);
    const ss = [];
    for (let k = 0; k < n; k++) ss.push(rnd() * len);
    ss.sort((a, b) => a - b);
    let last = -Infinity, lastKind = -1;
    for (const s0 of ss) {
      if (N >= MAX_V) break;
      const kind = kindFor(lCls[l], lastKind === 0);
      let s = s0;
      if (kind === 0 && lastKind === 0 && rnd() < 0.6) s = last + 0.4 + rnd() * 1.6;   // cluster right behind
      const minGap = ((K_LEN[kind] + (lastKind >= 0 ? K_LEN[lastKind] : 0)) / 2 + (kind === 0 && lastKind === 0 ? 0.2 : K_S0[kind])) / perLane;
      if (s < last + minGap) s = last + minGap;
      if (s > len - 1) break;
      initVehicle(N++, l, s, kind);
      last = s; lastKind = kind;
    }
  }

  // ---------------------------------------------------------------- per-frame scratch
  const keys = new Float64Array(N), order = new Int32Array(N), rank = new Int32Array(N), leader = new Int32Array(N);
  const laneTail = new Int32Array(NL).fill(-1), touched = new Int32Array(N);
  let nTouched = 0;

  const STRIDE = 9; // x y z | dx dz | brake kind turn cls
  const buf = new Float32Array(N * STRIDE);
  const ib = new THREE.InterleavedBuffer(buf, STRIDE).setUsage(THREE.DynamicDrawUsage);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.InterleavedBufferAttribute(ib, 3, 0));
  geo.setAttribute('aDir', new THREE.InterleavedBufferAttribute(ib, 2, 3));
  geo.setAttribute('aInfo', new THREE.InterleavedBufferAttribute(ib, 4, 5));

  function enterLane(i, l, carry) {
    // remember where we were (incl. lateral position) so the turn blends smoothly
    const old = vLane[i];
    const e = lStart[old] + lCount[old] - 1;
    const lat = vLat[i];
    vTrX[i] = pX[e] - pDZ[e] * lat; vTrZ[i] = pZ[e] + pDX[e] * lat; vTrDX[i] = pDX[e]; vTrDZ[i] = pDZ[e];
    vLane[i] = l; vS[i] = carry; vSeg[i] = lStart[l];
    vTrL[i] = Math.min(9, lLen[l] * 0.6);
    vCommit[i] = 0;
    vNext[i] = chooseNext(l, vKind[i]); setTurn(i);
    pickSub(i); vLat[i] = vLatT[i];
  }
  function respawn(i) {
    for (let tries = 0; tries < 6 && entries.length; tries++) {
      const l = entries[Math.floor(rnd() * entries.length)];
      const tl = laneTail[l];
      if (tl >= 0 && vS[tl] < 14) continue;
      initVehicle(i, l, 0, kindFor(lCls[l], false));
      vV[i] = VMAX[lCls[l]] * vFac[i] * 0.7;
      return;
    }
    const r = lRev[vLane[i]];
    if (r >= 0) enterLane(i, r, 0); else { vS[i] = lLen[vLane[i]]; vV[i] = 0; }
  }

  // --- hero vehicle as an obstacle: which carriageway is it on, how far along, how wide
  const hero = { lane: -1, s: 0, v: 0 };
  function locateHero() {
    hero.lane = -1;
    if (!heroRoute) return;
    const st = heroRoute.state, hx = st.pos.x, hz = st.pos.z;
    let dl = Math.hypot(st.dir.x, st.dir.z); if (dl < 1e-6) return;
    const hdx = st.dir.x / dl, hdz = st.dir.z / dl;
    const gx = Math.floor((hx + DOMAIN) / GC), gz = Math.floor((hz + DOMAIN) / GC);
    let best = 1e9;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const cx = gx + a, cz = gz + b;
      if (cx < 0 || cz < 0 || cx >= GN || cz >= GN) continue;
      for (let k = gHead[cz * GN + cx]; k >= 0; k = gNext[k]) {
        if (pDX[k] * hdx + pDZ[k] * hdz < 0.8) continue;
        const l = pLane[k];
        const segL = pS[k + 1] - pS[k];
        const u = (hx - pX[k]) * pDX[k] + (hz - pZ[k]) * pDZ[k];
        if (u < -1 || u > segL + 1) continue;
        const lat = Math.abs(-(hx - pX[k]) * pDZ[k] + (hz - pZ[k]) * pDX[k]);
        if (lat > lHalfW[l] + 2.5) continue;
        if (lat < best) { best = lat; hero.lane = l; hero.s = pS[k] + Math.max(0, Math.min(segL, u)); }
      }
    }
    hero.v = st.speed || 0;
  }

  // ---------------------------------------------------------------- HUD-facing state (preallocated)
  const stats = {
    count: N, avgSpeed: 0, avgSpeedKmh: 0, stopped: 0, atRed: 0, flowVehH: 0, congestion: 0,
    // diagnostics
    ms: 0, msMax: 0, lanes: NL, nodes: NN, oneways: G.oneways, roadTags: G.hasTags, signalsMapped: 0, heroLane: -1,
  };
  for (let i = 0; i < NSIG; i++) if (approaches[i].length) stats.signalsMapped++;
  const byClass = {};
  for (const n of TYPE_NAMES) byClass[n] = { count: 0, avgSpeedKmh: 0 };
  const byClassArr = TYPE_NAMES.map((n) => byClass[n]);
  const clsCount = new Float32Array(5), clsSum = new Float32Array(5);
  const DN = 64;
  const density = { n: DN, half: RADIUS, data: new Float32Array(DN * DN), version: 0 };
  const dRaw = new Float32Array(DN * DN);
  let dMax = 6;
  const hotspots = [];
  const hotPool = [0, 1, 2].map(() => ({ x: 0, z: 0, name: '', value: 0 }));
  // per-carriageway queue state (congestion tint, hotspots)
  const sigQueue = new Int32Array(NSIG);
  const qCount = new Float32Array(NL), qMin = new Float32Array(NL), qMax = new Float32Array(NL);
  const flowBins = new Float32Array(60);
  let flowBin = 0, flowT = 0, flowElapsed = 0, crossings = 0, simTime = 0;
  let tDensity = 0, tHot = 0, tTint = 0;

  // ---------------------------------------------------------------- simulation step
  function step(t, dt) {
    updateSignals(t);
    locateHero();
    // --- leaders: sort by (carriageway, s)
    for (let k = 0; k < nTouched; k++) laneTail[touched[k]] = -1;
    nTouched = 0;
    for (let i = 0; i < N; i++) {
      const sq = Math.min(32767, Math.max(0, (vS[i] * 16) | 0));
      keys[i] = (vLane[i] * 32768 + sq) * 4096 + i;
    }
    keys.sort();
    for (let j = 0; j < N; j++) { const k = keys[j]; const i = k - Math.floor(k / 4096) * 4096; order[j] = i; rank[i] = j; }
    for (let j = 0; j < N; j++) {
      const i = order[j], l = vLane[i];
      const nx = j + 1 < N ? order[j + 1] : -1;
      leader[i] = nx >= 0 && vLane[nx] === l ? nx : -1;
      if (j === 0 || vLane[order[j - 1]] !== l) { laneTail[l] = i; touched[nTouched++] = l; }
    }

    let sumV = 0, sumV0 = 0, stopped = 0, atRed = 0;
    clsCount.fill(0); clsSum.fill(0);
    for (let i = 0; i < N; i++) {
      const l = vLane[i], kind = vKind[i], len = lLen[l];
      const s = vS[i], v = vV[i];
      const v0 = VMAX[lCls[l]] * vFac[i];
      const aMax = K_A[kind], bC = K_B[kind], halfL = K_LEN[kind] * 0.5, halfW = K_W[kind] * 0.5;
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
      // leader = next vehicle ahead whose lateral footprint overlaps ours
      let j = -1;
      const lat = vLat[i];
      if (vGhost[i] <= 0) {
        j = leader[i];
        let steps = 0;
        while (j >= 0 && steps < 8 && Math.abs(vLat[j] - lat) > halfW + K_W[vKind[j]] * 0.5 + 0.2) { j = leader[j]; steps++; }
        if (steps >= 8) j = -1;
        let gap = 0, dv = 0, has = false;
        if (j >= 0) { gap = vS[j] - s - K_LEN[vKind[j]] * 0.5 - halfL; dv = v - vV[j]; has = true; }
        else if (o >= 0) {
          // first vehicle on the next carriageway that overlaps us sideways (motorbikes fan out)
          let k = laneTail[o], st = 0;
          while (k >= 0 && st < 6 && Math.abs(vLat[k] - lat) > halfW + K_W[vKind[k]] * 0.5 + 0.2) { k = leader[k]; st++; }
          if (k >= 0 && k !== i && st < 6) { gap = dEnd + vS[k] - K_LEN[vKind[k]] * 0.5 - halfL; dv = v - vV[k]; has = true; }
        }
        // the hero vehicle blocks its carriageway (its chevron spans the road)
        if (hero.lane >= 0) {
          let hg = 1e9;
          if (hero.lane === l && hero.s > s) hg = hero.s - s - HERO_BACK - halfL;
          else if (hero.lane === o && hero.s < 40) hg = dEnd + hero.s - HERO_BACK - halfL;
          // (a vehicle already overlapping the hero's footprint just carries on)
          if (hg < 1e8 && hg > -3 && (!has || hg < gap)) { gap = hg; dv = v - hero.v; has = true; }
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
      const ns = s + nv * dt;
      vS[i] = ns;
      if (lGate[l] >= 0 && s < lGate[l] && ns >= lGate[l]) crossings++;

      // --- lateral: motorbikes drift to a new spot now and then; cars change lane behind slow leaders
      if (kind === 0) {
        vWeave[i] -= dt;
        if (vWeave[i] <= 0) {
          vWeave[i] = 4 + rnd() * 8;
          const hw = Math.max(lHalfW[l] - 0.55, 0.3);
          if (dEnd > 40) vLatT[i] = Math.max(-hw, Math.min(hw, vLatT[i] + (rnd() - 0.5) * 2.4));
        }
      } else if (lSub[l] > 1) {
        vLC[i] -= dt;
        if (vLC[i] <= 0 && j >= 0 && dEnd > 40 && (sg < 0 || lStop[l] - s > 40)) {
          const gapL = vS[j] - s;
          if (gapL < 25 && vV[j] < v0 * 0.6) {
            const tgt = vSub[i] + (rnd() < 0.5 ? -1 : 1);
            if (tgt >= 0 && tgt < lSub[l] && laneClear(i, l, subLat(l, tgt))) {
              vSub[i] = tgt; vLatT[i] = subLat(l, tgt) + (rnd() - 0.5) * 0.3; vLC[i] = 5 + rnd() * 4;
            } else vLC[i] = 1;
          }
        }
      }
      const dLat = vLatT[i] - vLat[i], maxStep = (kind === 0 ? 0.9 : 1.2) * dt;
      vLat[i] += dLat > maxStep ? maxStep : dLat < -maxStep ? -maxStep : dLat;

      // stuck (gridlock on a loop, spill-back deadlock): ghost through for a moment
      if (nv < 0.15 && !vWaitSig[i]) { vStuck[i] += dt; if (vStuck[i] > 18) { vGhost[i] = 3; vStuck[i] = 0; } } else vStuck[i] = 0;
      if (vGhost[i] > 0) vGhost[i] -= dt;
      // brake lamps: on fast, off slower
      const bt = vAcc[i] < -0.9 || nv < 0.5 ? 1 : 0;
      vBrake[i] += (bt - vBrake[i]) * Math.min(1, dt * (bt ? 14 : 3));
      // next carriageway at the end
      let guard = 0;
      while (vS[i] >= lLen[vLane[i]] && guard++ < 4) {
        const nl = vNext[i], carry = vS[i] - lLen[vLane[i]];
        if (nl < 0) { respawn(i); break; }
        enterLane(i, nl, carry);
      }
      sumV += nv; sumV0 += v0;
      const ty = lTyp[vLane[i]]; clsCount[ty]++; clsSum[ty] += nv;
      if (nv < 0.5) { stopped++; if (vWaitSig[i]) atRed++; }
    }
    stats.count = N;
    stats.avgSpeed = N ? sumV / N : 0;
    stats.avgSpeedKmh = stats.avgSpeed * 3.6;
    stats.stopped = stopped;
    stats.atRed = atRed;
    const cg = sumV0 > 0 ? Math.min(1, Math.max(0, 1 - sumV / sumV0)) : 0;
    stats.congestion += (cg - stats.congestion) * Math.min(1, dt / 4);
    for (let k = 0; k < 5; k++) { byClassArr[k].count = clsCount[k]; byClassArr[k].avgSpeedKmh = clsCount[k] ? (clsSum[k] / clsCount[k]) * 3.6 : 0; }

    // flow: crossings per 1 s bin over a 60 s window, veh/h per screenline, smoothed
    simTime += dt; flowT += dt; flowElapsed = Math.min(60, flowElapsed + dt);
    if (flowT >= 1) {
      flowT -= 1;
      flowBins[flowBin] = crossings; crossings = 0;
      flowBin = (flowBin + 1) % 60;
      let sum = 0; for (let k = 0; k < 60; k++) sum += flowBins[k];
      const f = (sum / Math.max(flowElapsed, 1)) * 3600 / SCREEN.length;
      stats.flowVehH = stats.flowVehH ? stats.flowVehH + (f - stats.flowVehH) * 0.15 : f;
    }
  }

  // is the strip at lateral `lat` free ~12 m ahead and ~9 m behind vehicle i? (sorted-order scan)
  function laneClear(i, l, lat) {
    const s = vS[i], hw = K_W[vKind[i]] * 0.5 + 0.3;
    for (let j = rank[i] + 1, n = 0; j < N && n < 10; j++, n++) {
      const k = order[j]; if (vLane[k] !== l || vS[k] - s > 12) break;
      if (Math.abs(vLat[k] - lat) < hw + K_W[vKind[k]] * 0.5) return false;
    }
    for (let j = rank[i] - 1, n = 0; j >= 0 && n < 10; j--, n++) {
      const k = order[j]; if (vLane[k] !== l || s - vS[k] > 9) break;
      if (Math.abs(vLat[k] - lat) < hw + K_W[vKind[k]] * 0.5) return false;
    }
    return true;
  }

  // ---------------------------------------------------------------- aggregates for HUD + tint
  function queueScan() {
    // slow vehicles per carriageway and the extent of their queue
    qCount.fill(0); qMin.fill(1e9); qMax.fill(-1); sigQueue.fill(0);
    for (let i = 0; i < N; i++) {
      if (vV[i] > 2.0) continue;
      const l = vLane[i], s = vS[i];
      if (vV[i] <= 0.5 && lSig[l] >= 0 && lStop[l] - s <= 60) sigQueue[lSig[l]]++;
      qCount[l]++;
      if (s < qMin[l]) qMin[l] = s;
      if (s > qMax[l]) qMax[l] = s;
    }
  }
  function updateDensity() {
    dRaw.fill(0);
    const inv = DN / (2 * RADIUS);
    for (let i = 0; i < N; i++) {
      const o = i * STRIDE;
      const gx = Math.floor((buf[o] + RADIUS) * inv), gz = Math.floor((buf[o + 2] + RADIUS) * inv);
      if (gx < 0 || gz < 0 || gx >= DN || gz >= DN) continue;
      dRaw[gz * DN + gx] += vKind[i] === 0 ? 0.6 : vKind[i] === 1 ? 1 : 2;
    }
    // 3x3 blur into data, normalise by a slowly-tracking max
    const d = density.data;
    let m = 0;
    for (let z = 0; z < DN; z++) for (let x = 0; x < DN; x++) {
      let s = 0, w = 0;
      for (let b = -1; b <= 1; b++) { const zz = z + b; if (zz < 0 || zz >= DN) continue; for (let a = -1; a <= 1; a++) { const xx = x + a; if (xx < 0 || xx >= DN) continue; const k = a === 0 && b === 0 ? 4 : a === 0 || b === 0 ? 2 : 1; s += dRaw[zz * DN + xx] * k; w += k; } }
      const v = s / w; d[z * DN + x] = v; if (v > m) m = v;
    }
    dMax += (Math.max(m, 2) - dMax) * 0.3;
    const k = 1 / dMax;
    for (let c = 0; c < DN * DN; c++) d[c] = Math.min(1, d[c] * k);
    density.version++;
  }
  // lane point at distance s (writes px/pz)
  let px = 0, pz = 0;
  function pointAt(l, s) {
    let k = lStart[l]; const end = lStart[l] + lCount[l] - 2;
    while (k < end && pS[k + 1] < s) k++;
    const u = Math.min(s, lLen[l]) - pS[k];
    px = pX[k] + pDX[k] * u; pz = pZ[k] + pDZ[k] * u;
  }
  const hotLane = new Int32Array(3);
  function updateHotspots() {
    let n = 0;
    hotspots.length = 0;
    for (let pick = 0; pick < 3; pick++) {
      let best = -1, bv = 2.5;
      for (let l = 0; l < NL; l++) {
        const c = qCount[l] * (lCls[l] <= 1 ? 1.2 : 1);
        if (c <= bv) continue;
        let ok = true;
        pointAt(l, (qMin[l] + qMax[l]) / 2);
        for (let h = 0; h < n; h++) {
          const o = hotPool[h];
          if ((o.x - px) ** 2 + (o.z - pz) ** 2 < 160 * 160 || (lName[l] && lName[l] === lName[hotLane[h]])) { ok = false; break; }
        }
        if (ok) { bv = c; best = l; }
      }
      if (best < 0) break;
      pointAt(best, (qMin[best] + qMax[best]) / 2);
      const o = hotPool[n];
      o.x = Math.round(px); o.z = Math.round(pz);
      o.name = hudNames[lName[best]] || (lCls[best] <= 1 ? 'ARTERIAL' : 'LOCAL ROAD');
      o.value = Math.round(100 * (1 - Math.exp(-qCount[best] / 18)));
      hotLane[n] = best;
      hotspots.push(o);
      n++;
    }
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
      let lat = vLat[i];
      if (vKind[i] === 0) lat += Math.sin(t * 0.45 + vSeed[i] * 40) * 0.18; // motorbikes weave
      let x = pX[k] + dx * u - dz * lat, z = pZ[k] + dz * u + dx * lat;
      // smooth turn through the junction: blend from the previous carriageway's extrapolated end
      const tl = vTrL[i];
      if (tl > 0 && s < tl) {
        const w = smooth(0, 1, s / tl);
        const ax = vTrX[i] + vTrDX[i] * s, az = vTrZ[i] + vTrDZ[i] * s;
        x = ax + (x - ax) * w; z = az + (z - az) * w;
        dx = vTrDX[i] + (dx - vTrDX[i]) * w; dz = vTrDZ[i] + (dz - vTrDZ[i]) * w;
        const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
      }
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

  // ---------------------------------------------------------------- vehicle material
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

  // ---------------------------------------------------------------- congestion tint (1 draw call)
  // A ground ribbon per carriageway; per-carriageway queue state lives in a float texture
  // (r: intensity, g: queue start s, b: queue end s) refreshed at 4 Hz and eased per lane.
  const TW = 64, TH = Math.ceil(NL / TW);
  const tData = new Float32Array(TW * TH * 4);
  const qTex = new THREE.DataTexture(tData, TW, TH, THREE.RGBAFormat, THREE.FloatType);
  qTex.needsUpdate = true;
  let tint;
  {
    let nv = 0;
    for (let l = 0; l < NL; l++) nv += lCount[l] * 2;
    const pos = new Float32Array(nv * 3), aL = new Float32Array(nv * 3); // lane, s, side
    const idx = [];
    let v = 0;
    for (let l = 0; l < NL; l++) {
      const hw = Math.max(lHalfW[l] - 0.3, 1.2);
      for (let k = lStart[l], e = lStart[l] + lCount[l]; k < e; k++) {
        const a = Math.max(lStart[l], k - 1), b = Math.min(e - 2, k);
        let rx = -(pDZ[a] + pDZ[b]), rz = pDX[a] + pDX[b];
        const rl = Math.hypot(rx, rz) || 1; rx /= rl; rz /= rl;
        for (const sd of [1, -1]) {
          pos[v * 3] = pX[k] + rx * hw * sd; pos[v * 3 + 1] = 0.62; pos[v * 3 + 2] = pZ[k] + rz * hw * sd;
          aL[v * 3] = l; aL[v * 3 + 1] = pS[k]; aL[v * 3 + 2] = sd;
          v++;
        }
        if (k < e - 1) { const q = v - 2; idx.push(q, q + 1, q + 2, q + 1, q + 3, q + 2); }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aL', new THREE.BufferAttribute(aL, 3));
    g.setIndex(idx);
    tint = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: { ...U, uQ: { value: qTex } },
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      vertexShader: /* glsl */ `
        uniform sampler2D uQ; attribute vec3 aL;
        varying vec3 vW; varying vec3 vQ; varying float vS; varying float vSide;
        void main(){
          int l = int(aL.x + 0.5);
          vQ = texelFetch(uQ, ivec2(l % ${TW}, l / ${TW}), 0).rgb;
          vS = aL.y; vSide = aL.z;
          vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `${GLSL_COMMON}
        uniform float uReveal;
        varying vec3 vW; varying vec3 vQ; varying float vS; varying float vSide;
        void main(){
          float k = vQ.r;
          if (k < 0.01) discard;
          // under the queue only, soft at both ends and across the carriageway
          float along = smoothstep(vQ.g - 8.0, vQ.g + 2.0, vS) * (1.0 - smoothstep(vQ.b + 3.0, vQ.b + 9.0, vS));
          float across = 1.0 - smoothstep(0.35, 1.0, abs(vSide));
          float m = k * along * (0.45 + 0.55 * across);
          // deep red at the head of the queue, amber toward its tail; a slow crawl toward the stop line
          float t = clamp((vS - vQ.g) / max(vQ.b - vQ.g, 1.0), 0.0, 1.0);
          vec3 c = mix(vec3(1.0, 0.36, 0.05), vec3(0.95, 0.07, 0.03), t);
          float crawl = 0.85 + 0.15 * sin(vS * 0.35 - uTime * 1.6);
          float vis = edgeFade(vW) * smoothstep(uReveal, uReveal - 200.0, length(vW.xz));
          vec3 col = addFog(hdrByDist(c * 0.26 * m * crawl, vW, 0.7), vW) * vis;
          gl_FragColor = vec4(col, 0.35 * m * vis);
        }`,
    }));
    tint.renderOrder = 3;
    tint.frustumCulled = false;
  }
  const tintK = new Float32Array(NL), tintA = new Float32Array(NL), tintB = new Float32Array(NL);
  function updateTint(dt) {
    const e = Math.min(1, dt * 2.5);
    for (let l = 0; l < NL; l++) {
      const c = qCount[l];
      // need a real queue: several slow vehicles per lane of the carriageway
      const target = c >= 3 ? smooth(2, 9 * lSub[l] * 0.7 + 2, c) : 0;
      tintK[l] += (target - tintK[l]) * e;
      if (c >= 3) {
        if (tintK[l] < 0.03) { tintA[l] = qMin[l]; tintB[l] = qMax[l]; }
        tintA[l] += (qMin[l] - tintA[l]) * e; tintB[l] += (qMax[l] - tintB[l]) * e;
      }
      const o = l * 4;
      tData[o] = tintK[l] < 0.01 ? 0 : tintK[l]; tData[o + 1] = tintA[l]; tData[o + 2] = tintB[l];
    }
    qTex.needsUpdate = true;
  }

  const group = new THREE.Group();
  group.add(tint, points);

  // ---------------------------------------------------------------- api
  const perf = new Float32Array(240);
  let perfI = 0;

  // warm-up: let queues and platoons form before the first frame
  for (let k = 0; k < 120; k++) step(-12 + k * 0.1, 0.1);
  writeBuffer(0); queueScan(); updateDensity(); updateHotspots(); updateTint(10);

  const api = {
    group,
    /** live numbers: count, avgSpeed (m/s), avgSpeedKmh, stopped, atRed, flowVehH, congestion (0..1) */
    stats,
    /** 64x64 normalised vehicle density over [-RADIUS, RADIUS]^2, row-major z then x (~2 Hz) */
    density,
    /** top 3 congested spots [{x, z, name, value 0..100}] (~1 Hz) */
    hotspots,
    /** per highway class: { count, avgSpeedKmh } */
    byClass,
    update(t, dt, camera) {
      const t0 = performance.now();
      const h = Math.min(dt, 0.05);
      if (dt > 0) step(t, h);
      writeBuffer(t);
      tTint += dt; tDensity += dt; tHot += dt;
      if (tTint >= 0.25) { queueScan(); updateTint(tTint); tTint = 0; if (tHot >= 1) { updateHotspots(); tHot = 0; } }
      if (tDensity >= 0.5) { updateDensity(); tDensity = 0; }
      stats.heroLane = hero.lane;
      const ms = performance.now() - t0;
      perf[perfI++ % perf.length] = ms;
      stats.ms += (ms - stats.ms) * 0.05;
      if (perfI % 240 === 0) { let m = 0; for (let k = 0; k < perf.length; k++) m = Math.max(m, perf[k]); stats.msMax = m; }
    },
    /** integer: vehicles queued (stopped within 60 m of the stop line) on all approaches of signal i (4 Hz cache) */
    queueAt(i) { return sigQueue[i] | 0; },
    /** hero route: phase A at on-route signals + the hero as an obstacle (call once) */
    setRoute: setRouteAxes,
    // ---- dev helpers
    perf() { const a = Array.from(perf.slice(0, Math.min(perfI, perf.length))).sort((x, y) => x - y); return a.length ? { n: a.length, avg: a.reduce((x, y) => x + y, 0) / a.length, p50: a[a.length >> 1], p95: a[Math.floor(a.length * 0.95)], max: a[a.length - 1] } : null; },
    queueDetail(i) {
      let a = 0, b = 0;
      for (let v = 0; v < N; v++) {
        const l = vLane[v];
        if (lSig[l] !== i || vV[v] > 0.5 || lStop[l] - vS[v] > 60) continue;
        if (lAxisB[l]) b++; else a++;
      }
      return { A: a, B: b, colA: ['green', 'amber', 'red'][sigCol[2 * i]], colB: ['green', 'amber', 'red'][sigCol[2 * i + 1]] };
    },
    /** vehicles queued behind the hero on its carriageway (within 60 m) */
    behindHero() {
      if (hero.lane < 0) return { lane: -1, n: 0 };
      let n = 0, minGap = 1e9;
      for (let v = 0; v < N; v++) if (vLane[v] === hero.lane && vS[v] < hero.s && hero.s - vS[v] < 60) { n++; minGap = Math.min(minGap, hero.s - vS[v]); }
      return { lane: hero.lane, s: hero.s, n, minGap, heroV: hero.v };
    },
    /** dev: carriageway segments near the hero (lane, heading dot, lateral distance) */
    heroDiag() {
      if (!heroRoute) return null;
      const st = heroRoute.state, hx = st.pos.x, hz = st.pos.z, dl = Math.hypot(st.dir.x, st.dir.z) || 1;
      const out = [];
      for (let k = 0; k < pX.length - 1; k++) {
        const l = pLane[k]; if (l < 0) continue;
        const segL = pS[k + 1] - pS[k], u = (hx - pX[k]) * pDX[k] + (hz - pZ[k]) * pDZ[k];
        if (u < -1 || u > segL + 1) continue;
        const lat = -(hx - pX[k]) * pDZ[k] + (hz - pZ[k]) * pDX[k];
        if (Math.abs(lat) > 20) continue;
        out.push({ l, dot: +((pDX[k] * st.dir.x + pDZ[k] * st.dir.z) / dl).toFixed(2), lat: +lat.toFixed(1), halfW: lHalfW[l], name: names[lName[l]] });
      }
      return { hx: Math.round(hx), hz: Math.round(hz), lane: hero.lane, out };
    },
    /** dev: the front vehicles of carriageway l */
    laneHead(l, n = 6) {
      const out = [];
      for (let v = 0; v < N; v++) if (vLane[v] === l) out.push({ v, s: +vS[v].toFixed(1), sp: +vV[v].toFixed(2), kind: vKind[v], lat: +vLat[v].toFixed(2), next: vNext[v], wait: vWaitSig[v], commit: vCommit[v], lead: leader[v] });
      out.sort((a, b) => b.s - a.s);
      return { len: lLen[l], stop: lStop[l], sig: lSig[l], axisB: lAxisB[l], col: lSig[l] >= 0 ? sigCol[2 * lSig[l] + lAxisB[l]] : -1, head: out.slice(0, n) };
    },
    /** dev: describe the carriageways behind the current hotspots */
    hotDetail() {
      return Array.from(hotLane.slice(0, hotspots.length)).map((l) => {
        let n = 0, st = 0, ghost = 0; for (let v = 0; v < N; v++) if (vLane[v] === l) { n++; if (vV[v] < 0.5) st++; if (vGhost[v] > 0) ghost++; }
        const outs = []; for (let k = outStart[lTo[l]]; k < outStart[lTo[l] + 1]; k++) { const o = outList[k]; let c = 0; for (let v = 0; v < N; v++) if (vLane[v] === o) c++; outs.push({ o, cls: lCls[o], len: Math.round(lLen[o]), sub: lSub[o], veh: c, rev: o === lRev[l] }); }
        return { l, name: names[lName[l]], cls: lCls[l], len: Math.round(lLen[l]), sub: lSub[l], sig: lSig[l], veh: n, stopped: st, ghost, qMin: Math.round(qMin[l]), qMax: Math.round(qMax[l]), toPortal: portal[lTo[l]], inDeg: inDeg[lTo[l]], outs };
      });
    },
    busiestSignals(n = 5) {
      const sc = approaches.map((ap, i) => ({ i, x: sigList[i].x, z: sigList[i].z, name: sigList[i].name, lanes: ap.length, score: ap.reduce((s, l) => s + (4 - lCls[l]), 0) }));
      return sc.sort((a, b) => b.score - a.score).slice(0, n);
    },
  };
  return api;
}

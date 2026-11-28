// Turn-by-turn for the nav console: upcoming turns detected from the route curve's heading,
// road names looked up on a coarse spatial grid of the OSM road network.
import * as THREE from 'three';
import { ic } from './icons.js';
import { bearingOf, wrap180, roadName, txt } from './lib.js';

const GC = 60; // grid cell (m)

export function createRouteNav(E) {
  let grid = null, turns = [], turnKey = '', route = null;

  function buildRoadGrid(roads) {
    grid = new Map();
    for (const r of roads) {
      if (!r.name || r.cls > 4) continue;
      for (const [x, z] of r.pts) {
        const k = Math.floor(x / GC) * 4096 + Math.floor(z / GC);
        let cell = grid.get(k); if (!cell) grid.set(k, (cell = []));
        cell.push(x, z, r);
      }
    }
  }
  /** nearest named road vertex within ~1 cell, or null */
  function roadAt(x, z) {
    if (!grid) return null;
    let best = null, bd = 1e9;
    const gx = Math.floor(x / GC), gz = Math.floor(z / GC);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const cell = grid.get((gx + i) * 4096 + gz + j);
      if (!cell) continue;
      for (let k = 0; k < cell.length; k += 3) { const d = (cell[k] - x) ** 2 + (cell[k + 1] - z) ** 2; if (d < bd) { bd = d; best = cell[k + 2]; } }
    }
    return best;
  }
  function buildTurns() {
    const { curve, state } = route, L = state.length;
    const N = Math.max(120, Math.floor(L / 8)), hd = new Float32Array(N + 1), tan = new THREE.Vector3(), pt = new THREE.Vector3();
    for (let i = 0; i <= N; i++) { curve.getTangentAt(i / N, tan); hd[i] = bearingOf(tan.x, tan.z); }
    const w = Math.max(2, Math.round(24 / (L / N)));
    const dAt = (i) => wrap180(hd[i + w] - hd[i - w]);
    const out = [];
    for (let i = w; i < N - w;) {
      if (Math.abs(dAt(i)) < 38) { i++; continue; }
      let best = i;
      for (let j = i; j < Math.min(N - w, i + 3 * w); j++) if (Math.abs(dAt(j)) > Math.abs(dAt(best))) best = j;
      const ang = dAt(best), u = best / N;
      curve.getPointAt(Math.min(1, u + 35 / L), pt);
      const r = roadAt(pt.x, pt.z);
      out.push({ u, dir: ang > 0 ? 1 : -1, ang: Math.abs(ang), road: r ? roadName(r.name) : '', lanes: r ? (r.cls === 0 ? 4 : r.cls <= 2 ? 3 : 2) : 2 });
      i = best + 3 * w;
    }
    return out;
  }
  function renderLanes(n, dir) {
    let html = '';
    for (let k = 0; k < n; k++) {
      const edge = dir > 0 ? k === n - 1 : dir < 0 ? k === 0 : false;
      const icn = edge ? (dir > 0 ? 'turnR' : 'turnL') : 'straight';
      const on = dir === 0 ? true : edge;
      html += `<span class="lane ${on ? 'on' : ''}">${ic(icn)}</span>`;
    }
    E.lanes.innerHTML = html;
  }

  return {
    attach(roads, r) { route = r; buildRoadGrid(roads); turns = buildTurns(); },
    roadAt,
    /** ASCII name of the road nearest x,z ('' when none) */
    nameAt(x, z) { const r = roadAt(x, z); return r ? roadName(r.name) : ''; },
    /** 1 Hz: next manoeuvre, lane guidance, current road */
    update() {
      const s = route.state, L = s.length;
      const nt = turns.find((x) => x.u > s.progress + 2 / L);
      let dist, act, road, dir, lanes, icn;
      if (nt) {
        dist = (nt.u - s.progress) * L; dir = nt.dir; lanes = nt.lanes;
        act = (nt.ang > 115 ? 'SHARP ' : nt.ang < 60 ? 'BEAR ' : 'TURN ') + (dir > 0 ? 'RIGHT' : 'LEFT');
        road = nt.road ? 'ONTO ' + nt.road : 'UNNAMED LINK · SEG 0x' + ((nt.u * 65535) | 0).toString(16).toUpperCase();
        icn = dir > 0 ? 'turnR' : 'turnL';
      } else {
        dist = (1 - s.progress) * L; dir = 0; lanes = 3; act = 'ARRIVE'; road = 'DESTINATION · CENTRAL SPIRE PLAZA'; icn = 'flag';
      }
      const km = dist >= 1000;
      txt(E['turn-d'], km ? (dist / 1000).toFixed(1) : String(Math.max(10, Math.round(dist / 10) * 10)));
      txt(E['turn-u'], km ? 'km' : 'm');
      const key = `${act}|${road}|${lanes}`;
      if (key !== turnKey) {
        turnKey = key;
        E['turn-ic'].innerHTML = ic(icn);
        E['turn-ic'].animate([{ opacity: 0.2, transform: 'scale(.8)' }, { opacity: 1, transform: 'none' }], { duration: 300 });
        txt(E['turn-act'], act); txt(E['turn-road'], road);
        renderLanes(lanes, dir);
      }
      const cur = roadAt(s.pos.x, s.pos.z);
      txt(E['nav-via'], cur ? roadName(cur.name) : 'OFF-GRID');
    },
  };
}

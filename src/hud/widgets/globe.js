// Orbital-ops globe (#globe): 2D canvas, orthographic projection.
// Dot-matrix landmasses from an embedded 96x48 land mask, graticule with limb fade, live
// day/night terminator, atmosphere rim, three orbital tracks (ORB-7 + two others) with
// a ground track, the Saigon uplink beam (only while ORB-7 is above Saigon's horizon),
// a target ping on Saigon and tiny numeric readouts.
//
// Cost: the globe body (dots, graticule, terminator) is cached in an offscreen layer
// refreshed at ~5 Hz (the view drifts < 0.3 px per refresh); the bezel is cached until
// resize; per call only orbits, satellites, beam and ping are drawn.
import { fit2d, offscreen, PAL, rgba, label, timed } from './common.js';

// 96x48 equirectangular land mask (lon -180..180, lat 90..-90), 6 bits per char, MSB first.
// Rasterised from hand-drawn, approximate continent outlines.
const MASK = 'AAAAAAAAAAAAAAAAAAAAAAMAAAAAAAAAAAAH___gDgAAAAAAAAD_x__gHACA_AAAAAH8OP_gAAMv_8YAD__53H_AD8______H____jwwH_______D___3BgAe______-Bx__HgADO_____-wAAf__4AHP_____hgAAP__4AB______4AAAH__wAB______gAAAH__AAH_zv___YAAAH_8AAHDfv__-QAAAH_8AAD4P___xwAAAB_4AAH_____4AAAAB-IAAP_____wAAAAAcAAAP_____wAAAAAMsAAf__8ffAAAAAAHgAAf__4ceIAAAAAAwAAf__gMOAAAAAAAfwAP__wICEAAAAAAH8AH__gAMwAAAAAAH-AAP_gANwAAAAAAP_gAH-AAFpwAAAAAP_4AH-AAHA4AAAAAH_4AH-AAAAYAAAAAH_wAH-AAABAAAAAAD_wAH-gAAP4AAAAAB_gAH8gAAf8AAAAAB_AAD4gAA_-AAAAAB-AAD4AAA_-AAAAAB8AABwAAA_-AAAAAD4AAAAAAAQcAAAAADwAAAAAAAAIDAAAADgAAAAAAAAEEAAAADAAAAAAAAAAAAAAADAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAD__wAAAAABwAB_______gAAf__wA________8________________________________________________________________';
const MW = 96, MH = 48;
const D2R = Math.PI / 180;
/** unit vectors (earth-fixed: X->lon 0, Y->lon 90E, Z->north) of every land cell */
const LAND = (() => {
  const AL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const out = [];
  for (let k = 0; k < MW * MH; k++) {
    const v = AL.indexOf(MASK[(k / 6) | 0]);
    if (!((v >> (5 - (k % 6))) & 1)) continue;
    const i = k % MW, j = (k / MW) | 0;
    const lo = (-180 + (i + 0.5) * (360 / MW)) * D2R, la = (90 - (j + 0.5) * (180 / MH)) * D2R;
    out.push(Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la));
  }
  return new Float32Array(out);
})();
const ll = (la, lo) => [Math.cos(la * D2R) * Math.cos(lo * D2R), Math.cos(la * D2R) * Math.sin(lo * D2R), Math.sin(la * D2R)];
const SGN = ll(10.77, 106.7);
const CITIES = [[21.03, 105.85], [35.68, 139.69], [1.35, 103.82], [22.32, 114.17], [37.57, 126.98], [13.75, 100.5], [-6.2, 106.85], [28.61, 77.21], [25.2, 55.27], [51.5, -0.12], [48.85, 2.35], [40.71, -74.0], [34.05, -118.24], [-33.87, 151.21], [-23.55, -46.63], [55.75, 37.62], [30.04, 31.23], [19.43, -99.13], [14.6, 120.98], [39.9, 116.4], [31.23, 121.47]].map(([a, b]) => ll(a, b));
// orbits: radius (earth radii), inclination, RAAN, angular rate (rad/s), phase
const ORBITS = [
  // ORB-7: geosynchronous relay parked over the South China Sea (radius compressed for the inset)
  { name: 'ORB-7', r: 1.5, i: 0.6 * D2R, O: 0, w: 0, u0: 134 * D2R, main: true },
  // LEO / MEO traffic with a ground track
  { name: 'ORB-3', r: 1.2, i: 51.6 * D2R, O: 70 * D2R, w: 0.11, u0: 0.6, track: true },
  { name: 'ORB-11', r: 1.34, i: 82 * D2R, O: 150 * D2R, w: -0.075, u0: 2.4 },
];
function orbitPos(o, u, out) {
  const cu = Math.cos(u), su = Math.sin(u), cO = Math.cos(o.O), sO = Math.sin(o.O), ci = Math.cos(o.i), si = Math.sin(o.i);
  out[0] = o.r * (cO * cu - sO * su * ci); out[1] = o.r * (sO * cu + cO * su * ci); out[2] = o.r * su * si;
  return out;
}
function sunVec(d = new Date()) {
  const start = Date.UTC(d.getUTCFullYear(), 0, 0), doy = (d.getTime() - start) / 864e5;
  const dec = -23.44 * Math.cos((2 * Math.PI * (doy + 10)) / 365);
  const hrs = d.getUTCHours() + d.getUTCMinutes() / 60;
  return ll(dec, -15 * (hrs - 12));
}

export function createGlobe(canvas) {
  let st = null, bezel = null, body = null, bodyT = -1, w = 0, h = 0, cx = 0, cy = 0, R = 0;
  let lon0 = 0, lat0 = 0, cl = 1, sl = 0, ct = 1, stt = 0;
  const P = [0, 0, 0];
  /** earth-fixed vector -> [sx, sy, depth] (depth > 0 = facing viewer) */
  const view = (X, Y, Z, out = P) => {
    const x = -X * sl + Y * cl, e = X * cl + Y * sl;
    const y2 = Z * ct - e * stt, z2 = Z * stt + e * ct;
    out[0] = cx + x * R; out[1] = cy - y2 * R; out[2] = z2;
    return out;
  };
  const hidden = (p) => p[2] < 0 && (p[0] - cx) ** 2 + (p[1] - cy) ** 2 < R * R;

  function layout() {
    w = st.w; h = st.h; cx = w / 2; cy = h / 2; R = Math.min(w, h) * 0.3;
    bezel = offscreen(st.bw, st.bh); body = offscreen(st.bw, st.bh); bodyT = -1;
    const g = bezel.getContext('2d'); g.setTransform(st.k, 0, 0, st.k, 0, 0);
    const hl = 1 / st.k, ro = Math.min(w, h) * 0.485;
    // outer tick ring: 5deg minor, 30deg major
    g.lineWidth = hl;
    for (let a = 0; a < 72; a++) {
      const ang = (a / 72) * Math.PI * 2, maj = a % 6 === 0, r1 = ro - (maj ? 5 : 2.5);
      g.strokeStyle = rgba(PAL.cRGB, maj ? 0.5 : 0.22);
      g.beginPath(); g.moveTo(cx + Math.cos(ang) * ro, cy + Math.sin(ang) * ro); g.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1); g.stroke();
    }
    g.strokeStyle = rgba(PAL.cRGB, 0.14);
    g.beginPath(); g.arc(cx, cy, ro - 7, 0, Math.PI * 2); g.stroke();
    // range rings for the orbit shells (very faint)
    g.setLineDash([1, 3]); g.strokeStyle = rgba(PAL.cRGB, 0.09);
    g.beginPath(); g.arc(cx, cy, R * 1.5, 0, Math.PI * 2); g.stroke();
    g.setLineDash([]);
    // cardinal notches
    g.fillStyle = rgba(PAL.cRGB, 0.7);
    for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
      const x = cx + dx * (ro + 1), y = cy + dy * (ro + 1);
      g.beginPath(); g.moveTo(x, y); g.lineTo(x - dy * 2.2 - dx * 3, y + dx * 2.2 - dy * 3); g.lineTo(x + dy * 2.2 - dx * 3, y - dx * 2.2 - dy * 3); g.fill();
    }
  }

  function drawBody(t) {
    const g = body.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, body.width, body.height);
    g.setTransform(st.k, 0, 0, st.k, 0, 0);
    const hl = 1 / st.k;
    // atmosphere: soft outer halo + inner limb brightening
    const atm = g.createRadialGradient(cx, cy, R * 0.92, cx, cy, R * 1.16);
    atm.addColorStop(0, rgba(PAL.cRGB, 0)); atm.addColorStop(0.36, rgba(PAL.cRGB, 0.16)); atm.addColorStop(0.5, rgba(PAL.cRGB, 0.07)); atm.addColorStop(1, rgba(PAL.cRGB, 0));
    g.fillStyle = atm; g.beginPath(); g.arc(cx, cy, R * 1.16, 0, Math.PI * 2); g.fill();
    const disc = g.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.05, cx, cy, R);
    disc.addColorStop(0, '#08192a'); disc.addColorStop(0.75, '#040c16'); disc.addColorStop(1, '#061626');
    g.fillStyle = disc; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill();

    const S = sunVec();
    // graticule: 30deg, alpha by depth (limb fade), 3 buckets
    const buckets = [new Path2D(), new Path2D(), new Path2D()];
    const bk = (z) => (z < 0.3 ? 0 : z < 0.62 ? 1 : 2);
    const poly = (gen, n) => {
      let prev = null;
      for (let k = 0; k <= n; k++) {
        const p = view(...gen(k / n), [0, 0, 0]);
        if (prev && prev[2] > 0 && p[2] > 0) { const b = buckets[bk((prev[2] + p[2]) / 2)]; b.moveTo(prev[0], prev[1]); b.lineTo(p[0], p[1]); }
        prev = p;
      }
    };
    for (let la = -60; la <= 60; la += 30) poly((f) => ll(la, -180 + f * 360), 72);
    for (let lo = -180; lo < 180; lo += 30) poly((f) => ll(-88 + f * 176, lo), 44);
    g.lineWidth = hl;
    [0.05, 0.1, 0.16].forEach((a, i) => { g.strokeStyle = rgba(PAL.cRGB, a); g.stroke(buckets[i]); });

    // land dots: day/night x limb buckets
    const dots = [new Path2D(), new Path2D(), new Path2D(), new Path2D(), new Path2D(), new Path2D()];
    const ds = Math.max(1.1, R * 0.03);
    for (let k = 0; k < LAND.length; k += 3) {
      const X = LAND[k], Y = LAND[k + 1], Z = LAND[k + 2];
      view(X, Y, Z);
      if (P[2] < 0.04) continue;
      const lit = X * S[0] + Y * S[1] + Z * S[2];
      const day = lit > -0.05 ? 1 : 0, b = P[2] < 0.3 ? 0 : P[2] < 0.6 ? 1 : 2;
      const s = ds * (0.55 + 0.45 * P[2]);
      dots[day * 3 + b].rect(P[0] - s / 2, P[1] - s / 2, s, s);
    }
    const dayA = [0.35, 0.62, 0.9], nightA = [0.24, 0.4, 0.56];
    for (let b = 0; b < 3; b++) {
      g.fillStyle = `rgba(80,160,210,${nightA[b]})`; g.fill(dots[b]);
      g.fillStyle = rgba(PAL.cRGB, dayA[b]); g.fill(dots[3 + b]);
    }
    // night-side city lights
    g.fillStyle = rgba(PAL.aRGB, 0.55);
    for (const c of CITIES) {
      view(c[0], c[1], c[2]);
      if (P[2] < 0.1 || c[0] * S[0] + c[1] * S[1] + c[2] * S[2] > -0.05) continue;
      g.fillRect(P[0] - 0.45, P[1] - 0.45, 0.9, 0.9);
    }
    // terminator: the great circle 90deg from the sun
    const u = Math.abs(S[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const a = [S[1] * u[2] - S[2] * u[1], S[2] * u[0] - S[0] * u[2], S[0] * u[1] - S[1] * u[0]];
    const al = Math.hypot(...a); a[0] /= al; a[1] /= al; a[2] /= al;
    const b2 = [S[1] * a[2] - S[2] * a[1], S[2] * a[0] - S[0] * a[2], S[0] * a[1] - S[1] * a[0]];
    g.strokeStyle = rgba(PAL.aRGB, 0.55); g.setLineDash([2, 2]); g.lineWidth = hl;
    g.beginPath();
    let pen = false;
    for (let k = 0; k <= 96; k++) {
      const th = (k / 96) * Math.PI * 2, c = Math.cos(th), s = Math.sin(th);
      view(a[0] * c + b2[0] * s, a[1] * c + b2[1] * s, a[2] * c + b2[2] * s);
      if (P[2] < 0) { pen = false; continue; }
      pen ? g.lineTo(P[0], P[1]) : g.moveTo(P[0], P[1]); pen = true;
    }
    g.stroke(); g.setLineDash([]);
    // night hemisphere veil: darken along the projected sun direction
    view(S[0], S[1], S[2]);
    const sx = (P[0] - cx) / R, sy = (P[1] - cy) / R, sl2 = Math.hypot(sx, sy) || 1;
    const vg = g.createLinearGradient(cx + (sx / sl2) * R, cy + (sy / sl2) * R, cx - (sx / sl2) * R, cy - (sy / sl2) * R);
    const mid = 0.5 - 0.5 * P[2] * 0.9;
    vg.addColorStop(0, 'rgba(0,3,8,0)'); vg.addColorStop(Math.max(0, Math.min(1, mid)), 'rgba(0,3,8,0)'); vg.addColorStop(1, 'rgba(0,3,8,0.45)');
    g.fillStyle = vg; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill();
    // crisp limb
    g.strokeStyle = rgba(PAL.cRGB, 0.55); g.lineWidth = hl;
    g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.stroke();
  }

  const Q = [0, 0, 0], SAT = [0, 0, 0], tmp = [0, 0, 0], SG = [0, 0, 0], SP = [0, 0, 0];
  let rd = { el: 0, az: 0, link: false }, u7 = 0;
  const o7 = ORBITS[0], oT = ORBITS[1];

  /** slow layer extras (5 Hz): orbits, ORB-7 + link geometry, Saigon marker, readouts */
  function drawSlow(t) {
    const g = body.getContext('2d'), hl = 1 / st.k;
    g.drawImage(bezel, 0, 0, w, h);
    g.lineWidth = hl;
    for (const o of ORBITS) {
      const front = new Path2D(), back = new Path2D();
      let prev = null;
      for (let k = 0; k <= 120; k++) {
        orbitPos(o, (k / 120) * Math.PI * 2, tmp);
        const p = view(tmp[0], tmp[1], tmp[2], [0, 0, 0]);
        if (prev) { const path = hidden(p) || hidden(prev) ? back : front; path.moveTo(prev[0], prev[1]); path.lineTo(p[0], p[1]); }
        prev = p;
      }
      g.strokeStyle = rgba(PAL.cRGB, o.main ? 0.42 : 0.22); g.stroke(front);
      g.setLineDash([1, 2]); g.strokeStyle = rgba(PAL.cRGB, o.main ? 0.16 : 0.08); g.stroke(back); g.setLineDash([]);
    }
    // ORB-7 (GEO relay) and the Saigon link geometry
    u7 = o7.u0 + 0.02 * Math.sin(t * 0.05);
    orbitPos(o7, u7, SAT);
    const dx = SAT[0] - SGN[0], dy = SAT[1] - SGN[1], dz = SAT[2] - SGN[2], dl = Math.hypot(dx, dy, dz);
    const el = Math.asin((dx * SGN[0] + dy * SGN[1] + dz * SGN[2]) / dl) / D2R;
    const lo = 106.7 * D2R, la = 10.77 * D2R;
    const E = [-Math.sin(lo), Math.cos(lo), 0], Nn = [-Math.sin(la) * Math.cos(lo), -Math.sin(la) * Math.sin(lo), Math.cos(la)];
    const az = (Math.atan2(dx * E[0] + dy * E[1], dx * Nn[0] + dy * Nn[1] + dz * Nn[2]) / D2R + 360) % 360;
    view(SGN[0], SGN[1], SGN[2], SG);
    view(SAT[0], SAT[1], SAT[2], SP);
    const link = el > 3 && SG[2] > 0 && !hidden(SP);
    rd = { el, az, link };
    if (link) {
      const grd = g.createLinearGradient(SG[0], SG[1], SP[0], SP[1]);
      grd.addColorStop(0, rgba(PAL.cRGB, 0.85)); grd.addColorStop(1, rgba(PAL.cRGB, 0.3));
      g.strokeStyle = grd; g.beginPath(); g.moveTo(SG[0], SG[1]); g.lineTo(SP[0], SP[1]); g.stroke();
    }
    if (!hidden(SP)) {
      g.strokeStyle = rgba(PAL.cRGB, 0.85); g.strokeRect(SP[0] - 3.5, SP[1] - 3.5, 7, 7);
      label(g, 'ORB-7', SP[0] + 5.5, SP[1] - 4, { size: 6.5, color: PAL.hi, weight: 600 });
    }
    if (SG[2] > 0) {
      const x = SG[0], y = SG[1], b = 4, c = 1.6;
      g.strokeStyle = PAL.amber; g.beginPath();
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { g.moveTo(x + sx * b, y + sy * (b - c)); g.lineTo(x + sx * b, y + sy * b); g.lineTo(x + sx * (b - c), y + sy * b); }
      g.stroke();
      g.fillStyle = '#fff2dc'; g.fillRect(x - 0.8, y - 0.8, 1.6, 1.6);
      label(g, 'HCMC', x - 6, y + 2.5, { size: 6, color: PAL.amber, align: 'right', weight: 600 });
    }
    // readouts (corners)
    const fs = 6.5, lh = 8, by = h - 13;
    label(g, 'EL', 3, by - lh, { size: fs, color: PAL.muted });
    label(g, (el >= 0 ? '+' : '') + el.toFixed(1) + '°', 13, by - lh, { size: fs, color: link ? PAL.hi : PAL.mid, weight: 600 });
    label(g, 'AZ', 3, by, { size: fs, color: PAL.muted });
    label(g, String(Math.round(az)).padStart(3, '0') + '°', 13, by, { size: fs, color: PAL.txt, weight: 600 });
    label(g, 'ALT', w - 3, by - lh, { size: fs, color: PAL.muted, align: 'right' });
    label(g, '35,786 km', w - 3, by, { size: fs, color: PAL.txt, align: 'right', weight: 600 });
    label(g, link ? '◆ UPLINK' : '◇ LOS', w - 3, 17, { size: fs, color: link ? PAL.c : PAL.muted, align: 'right', weight: 600 });
    label(g, (link ? 18.4 + 0.6 * Math.sin(t * 1.7) : 0).toFixed(1) + ' dB', 3, 17, { size: fs, color: link ? PAL.txt : PAL.muted, weight: 600 });
  }

  const trk = [new Path2D(), new Path2D(), new Path2D()];
  function draw(t) {
    st = fit2d(canvas);
    if (st.changed || !bezel || st.w !== w || st.h !== h) layout();
    const g = st.g, hl = 1 / st.k;
    // slow drift that keeps Saigon on the visible face
    lon0 = (106.7 - 18 + 34 * Math.sin(t * 0.03)) * D2R; lat0 = 14 * D2R;
    cl = Math.cos(lon0); sl = Math.sin(lon0); ct = Math.cos(lat0); stt = Math.sin(lat0);
    if (t - bodyT > 0.2 || t < bodyT) { bodyT = t; drawBody(t); drawSlow(t); }
    g.clearRect(0, 0, w, h);
    g.drawImage(body, 0, 0, w, h);

    // ---- LEO ground track (sub-satellite path): past fades, future sparse
    const uT = oT.u0 + t * oT.w;
    trk[0] = new Path2D(); trk[1] = new Path2D(); trk[2] = new Path2D();
    for (let k = -27; k < 40; k++) {
      if (k < 0 && k % 3) continue;
      orbitPos(oT, uT - k * 0.045, tmp);
      view(tmp[0] / oT.r, tmp[1] / oT.r, tmp[2] / oT.r);
      if (P[2] < 0.05) continue;
      trk[k < 0 ? 2 : k < 18 ? 0 : 1].rect(P[0] - 0.5, P[1] - 0.5, 1, 1);
    }
    g.fillStyle = 'rgba(238,249,255,0.85)'; g.fill(trk[0]);
    g.fillStyle = 'rgba(238,249,255,0.4)'; g.fill(trk[1]);
    g.fillStyle = 'rgba(238,249,255,0.25)'; g.fill(trk[2]);

    // ---- moving satellites
    g.lineWidth = hl;
    for (let i = 1; i < ORBITS.length; i++) {
      const o = ORBITS[i];
      orbitPos(o, o.u0 + t * o.w, SAT);
      const p = view(SAT[0], SAT[1], SAT[2], Q);
      if (hidden(p)) continue;
      if (o.track) {
        const sp = view(SAT[0] / o.r, SAT[1] / o.r, SAT[2] / o.r, tmp);
        if (sp[2] > 0) { g.strokeStyle = 'rgba(238,249,255,0.35)'; g.setLineDash([1, 1.5]); g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(sp[0], sp[1]); g.stroke(); g.setLineDash([]); }
        g.fillStyle = PAL.hi; g.fillRect(p[0] - 1, p[1] - 1, 2, 2);
        label(g, o.name, p[0] + 3.5, p[1] + 6, { size: 6, color: PAL.txt });
      } else {
        g.fillStyle = rgba(PAL.cRGB, 0.6); g.fillRect(p[0] - 1, p[1] - 1, 2, 2);
      }
    }

    // ---- ORB-7 live point (the glow), uplink packets, Saigon ping
    if (!hidden(SP)) {
      const pulse = 0.75 + 0.25 * Math.sin(t * 5);
      g.fillStyle = rgba(PAL.cRGB, 0.25 * pulse); g.fillRect(SP[0] - 2.5, SP[1] - 2.5, 5, 5);
      g.fillStyle = '#f4fcff'; g.fillRect(SP[0] - 1.25, SP[1] - 1.25, 2.5, 2.5);
    }
    if (rd.link) {
      g.fillStyle = PAL.hi;
      for (let k = 0; k < 3; k++) {
        const f = (t * 0.9 + k / 3) % 1;
        g.fillRect(SG[0] + (SP[0] - SG[0]) * f - 0.75, SG[1] + (SP[1] - SG[1]) * f - 0.75, 1.5, 1.5);
      }
    }
    if (SG[2] > 0) {
      const k = (t * 0.7) % 1;
      g.strokeStyle = rgba(PAL.aRGB, 0.8 * (1 - k));
      g.beginPath(); g.arc(SG[0], SG[1], 2 + k * 9, 0, Math.PI * 2); g.stroke();
    }
  }
  return { draw: timed('globe', draw), readout: () => rd };
}

// Traffic density render (#heat), built from the real OSM road network.
//
// Layout (design px): [ hotspot list | thermal map viewport | legend ramp + scale ].
// The density field lives on a coarse grid over the map viewport: a static road-density
// base (road samples splatted once) modulated by slow travelling waves and a few drifting
// incident blobs, box-blurred twice (~gaussian), tone-mapped and coloured through the
// dark -> teal -> amber -> white ramp. Contours are marching squares on the same grid.
// The road layer (faint hairlines) and the frame are cached per size; only the field,
// contours and markers are redrawn (the HUD calls this at ~4 Hz).
//
// When the live simulation is attached (ctx.traffic), the field is its vehicle density grid
// (resampled + lightly blended with the road base) and is only rebuilt when density.version
// changes; hotspots then come from traffic.hotspots with their real road names.
import { fit2d, offscreen, PAL, rgba, label, hline, vline, RAMP, rampCss, clamp, timed } from './common.js';

const LEVELS = [0.3, 0.5, 0.7, 0.86];
const ascii = (s) => (s || '').replace(/^Hẻm\b/i, 'Alley').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toUpperCase();

export function createHeat(canvas) {
  let roads = null, R = 1550, samples = null, sampleRoad = null, names = [];
  let st = null, lay = null, roadLayer = null, frame = null;
  let GW = 0, GH = 0, base = null, field = null, tmp = null, img = null, imgCv = null;
  let colF = null, rowF = null, incX = null, incXw = null, incZ = null, incZw = null;
  const fieldMax = { v: 1 };

  /** roads: [{cls, pts:[[x,z]...], name}] in scene metres */
  function setRoads(list, radius) {
    R = radius;
    roads = list.filter((r) => r.cls <= 3 && r.pts.some(([x, z]) => Math.hypot(x, z) < radius));
    // samples every ~14 m along each road, weighted by class
    const S = [], SR = [];
    names = [];
    roads.forEach((r, ri) => {
      const wgt = [1, 0.7, 0.45, 0.28][r.cls];
      names.push(ascii(r.name));
      for (let i = 1; i < r.pts.length; i++) {
        const [ax, az] = r.pts[i - 1], [bx, bz] = r.pts[i], len = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.round(len / 14));
        for (let k = 0; k < n; k++) { const f = (k + 0.5) / n; S.push(ax + (bx - ax) * f, az + (bz - az) * f, wgt); SR.push(ri); }
      }
    });
    samples = new Float32Array(S); sampleRoad = new Int32Array(SR);
    lay = null;
  }

  function layout() {
    const w = st.w, h = st.h, k = st.k;
    const vx0 = Math.round(w * 0.235), vx1 = Math.round(w * 0.775), vy0 = 0, vy1 = h;
    const vw = vx1 - vx0, vh = vy1 - vy0;
    // world -> view: fit the city disc's height x 1.45 zoom, centred
    const sc = (vh / (R * 2)) * 1.5, ox = vx0 + vw / 2, oy = vy0 + vh / 2;
    nameCache.clear();
    lay = { w, h, k, vx0, vx1, vy0, vy1, vw, vh, sc, ox, oy };
    // grid ~2.3 design px per cell
    GW = Math.max(16, Math.round(vw / 2.6)); GH = Math.max(8, Math.round(vh / 2.6));
    base = new Float32Array(GW * GH); field = new Float32Array(GW * GH); tmp = new Float32Array(GW * GH);
    imgCv = offscreen(GW, GH); img = imgCv.getContext('2d').createImageData(GW, GH);
    colF = new Float32Array(GW); rowF = new Float32Array(GH);
    incX = new Float32Array(3 * GW); incXw = new Float32Array(3 * GW); incZ = new Float32Array(3 * GH); incZw = new Float32Array(3 * GH);
    const cx = vw / GW, cy = vh / GH;
    lay.cx = cx; lay.cy = cy;
    if (samples) {
      for (let s = 0; s < samples.length; s += 3) {
        const gx = (ox + samples[s] * sc - vx0) / cx - 0.5, gy = (oy + samples[s + 1] * sc - vy0) / cy - 0.5;
        const ix = Math.floor(gx), iy = Math.floor(gy), fx = gx - ix, fy = gy - iy, wv = samples[s + 2];
        const put = (x, y, v) => { if (x >= 0 && y >= 0 && x < GW && y < GH) base[y * GW + x] += v; };
        put(ix, iy, wv * (1 - fx) * (1 - fy)); put(ix + 1, iy, wv * fx * (1 - fy)); put(ix, iy + 1, wv * (1 - fx) * fy); put(ix + 1, iy + 1, wv * fx * fy);
      }
      blur(base, tmp, 1); blur(base, tmp, 1);
      let m = 0; for (let i = 0; i < base.length; i++) m = Math.max(m, base[i]);
      fieldMax.v = m || 1;
    }
    // cached road layer + frame at backing resolution
    roadLayer = offscreen(st.bw, st.bh);
    const g = roadLayer.getContext('2d');
    g.setTransform(k, 0, 0, k, 0, 0);
    g.save(); g.beginPath(); g.rect(vx0, vy0, vw, vh); g.clip();
    g.lineCap = 'round'; g.lineJoin = 'round';
    for (let c = 3; c >= 0; c--) {
      const p = new Path2D();
      for (const r of roads || []) {
        if (r.cls !== c) continue;
        r.pts.forEach(([x, z], i) => (i ? p.lineTo(ox + x * sc, oy + z * sc) : p.moveTo(ox + x * sc, oy + z * sc)));
      }
      g.strokeStyle = `rgba(200,232,248,${[0.34, 0.24, 0.15, 0.09][c]})`;
      g.lineWidth = [1.1, 0.9, 0.7, 0.6][c] / k * (k > 1.5 ? 1.4 : 1);
      g.stroke(p);
    }
    // disc boundary
    g.setLineDash([2, 3]); g.strokeStyle = rgba(PAL.cRGB, 0.18); g.lineWidth = 1 / k;
    g.beginPath(); g.arc(ox, oy, R * sc, 0, Math.PI * 2); g.stroke(); g.setLineDash([]);
    g.restore();
    frame = offscreen(st.bw, st.bh);
    const f = frame.getContext('2d'); f.setTransform(k, 0, 0, k, 0, 0);
    const s2 = { g: f, k };
    // viewport frame: corner ticks + edge scales
    const tk = 5;
    f.fillStyle = rgba(PAL.cRGB, 0.55);
    for (const [x, y, sx, sy] of [[vx0, vy0, 1, 1], [vx1, vy0, -1, 1], [vx0, vy1, 1, -1], [vx1, vy1, -1, -1]]) {
      f.fillRect(sx > 0 ? x : x - tk, sy > 0 ? y : y - 1 / k, tk, 1 / k);
      f.fillRect(sx > 0 ? x : x - 1 / k, sy > 0 ? y : y - tk, 1 / k, tk);
    }
    for (let i = 1; i < 20; i++) { const x = vx0 + (vw * i) / 20; vline(s2, x, vy0, vy0 + (i % 5 ? 1.5 : 3), rgba(PAL.cRGB, 0.3)); }
    for (let i = 1; i < 8; i++) { const y = vy0 + (vh * i) / 8; hline(s2, vx1 - (i % 4 ? 1.5 : 3), vx1, y, rgba(PAL.cRGB, 0.3)); }
    vline(s2, vx0, 0, h, rgba(PAL.cRGB, 0.1)); vline(s2, vx1, 0, h, rgba(PAL.cRGB, 0.1));
    // legend: vertical ramp
    const lx = vx1 + 12, ly0 = 14, ly1 = h - 26, lw = 5;
    for (let y = ly0; y < ly1; y += 1 / k) { f.fillStyle = rampCss(1 - (y - ly0) / (ly1 - ly0)); f.fillRect(lx, y, lw, 1 / k + 0.01); }
    f.strokeStyle = rgba(PAL.cRGB, 0.3); f.lineWidth = 1 / k; f.strokeRect(lx - 0.5 / k, ly0 - 0.5 / k, lw + 1 / k, ly1 - ly0 + 1 / k);
    for (let i = 0; i <= 4; i++) {
      const y = ly0 + ((ly1 - ly0) * i) / 4;
      hline(s2, lx + lw + 1, lx + lw + 4, y, rgba(PAL.cRGB, 0.5));
      label(f, ['100', '75', '50', '25', '0'][i], lx + lw + 6, y + 2.2, { size: 6, color: PAL.mid });
    }
    for (const lv of LEVELS) { const y = ly1 - (ly1 - ly0) * lv; hline(s2, lx - 3, lx - 0.5, y, rgba(PAL.cRGB, 0.6)); }
    label(f, 'VEH/KM', lx - 2, 8, { size: 6, color: PAL.muted });
    label(f, 'DENSITY', lx + 30, 8, { size: 6, color: PAL.muted });
    // scale bar 500 m
    const m500 = 500 * sc, sy = h - 12;
    f.fillStyle = 'rgba(200,225,240,.7)';
    f.fillRect(lx, sy, m500, 1 / k); f.fillRect(lx, sy - 2.5, 1 / k, 3.5); f.fillRect(lx + m500 / 2, sy - 1.5, 1 / k, 2); f.fillRect(lx + m500, sy - 2.5, 1 / k, 3.5);
    label(f, '500 m', lx + m500 + 4, sy + 2, { size: 6, color: PAL.mid });
    // north arrow (map top = north)
    const nx = w - 8, ny = 26;
    f.fillStyle = PAL.mid; f.beginPath(); f.moveTo(nx, ny - 6); f.lineTo(nx - 2.5, ny); f.lineTo(nx + 2.5, ny); f.fill();
    label(f, 'N', nx, ny + 7, { size: 6, color: PAL.mid, align: 'center' });
    // left column header
    label(f, 'HOTSPOTS', 3, 8, { size: 6, color: PAL.muted });
    label(f, 'D1 · 4 HZ', vx0 - 4, 8, { size: 6, color: PAL.dim, align: 'right' });
    hline(s2, 3, vx0 - 4, 11, rgba(PAL.cRGB, 0.15));
  }

  function blur(a, t, r) {
    // separable box blur, radius r, edges clamped
    const n = 2 * r + 1;
    for (let y = 0; y < GH; y++) {
      const o = y * GW;
      for (let x = 0; x < GW; x++) { let s = 0; for (let k = -r; k <= r; k++) s += a[o + clamp(x + k, 0, GW - 1)]; t[o + x] = s / n; }
    }
    for (let x = 0; x < GW; x++) for (let y = 0; y < GH; y++) {
      let s = 0; for (let k = -r; k <= r; k++) s += t[clamp(y + k, 0, GH - 1) * GW + x]; a[y * GW + x] = s / n;
    }
  }

  const hot = [], nameCache = new Map();
  let densV = -1, densLay = null;
  function colourise() {
    const d = img.data;
    for (let i = 0; i < field.length; i++) {
      const v = Math.min(255, Math.max(0, Math.round(field[i] * 255))) * 3;
      d[i * 4] = RAMP[v]; d[i * 4 + 1] = RAMP[v + 1]; d[i * 4 + 2] = RAMP[v + 2]; d[i * 4 + 3] = 255;
    }
    imgCv.getContext('2d').putImageData(img, 0, 0);
  }
  /** live vehicle density (n x n over [-half, half]^2, row-major z then x) -> view grid */
  function fieldFromDensity(D) {
    const { sc, ox, oy, vx0, vy0, cx, cy } = lay, n = D.n, half = D.half, data = D.data, inv = 1 / fieldMax.v, k = n / (2 * half);
    for (let j = 0; j < GH; j++) {
      const wz = (vy0 + (j + 0.5) * cy - oy) / sc, gz = (wz + half) * k - 0.5, z0 = Math.floor(gz), fz = gz - z0;
      const za = clamp(z0, 0, n - 1) * n, zb = clamp(z0 + 1, 0, n - 1) * n;
      for (let i = 0; i < GW; i++) {
        const wx = (vx0 + (i + 0.5) * cx - ox) / sc, gx = (wx + half) * k - 0.5, x0 = Math.floor(gx), fx = gx - x0;
        const xa = clamp(x0, 0, n - 1), xb = clamp(x0 + 1, 0, n - 1);
        const v = (data[za + xa] * (1 - fx) + data[za + xb] * fx) * (1 - fz) + (data[zb + xa] * (1 - fx) + data[zb + xb] * fx) * fz;
        const o = j * GW + i;
        field[o] = base[o] * inv * 0.22 + v * 1.25;
      }
    }
    blur(field, tmp, 1);
    for (let i = 0; i < field.length; i++) field[i] = 1 - Math.exp(-field[i] * 1.7);
    colourise();
  }
  /** live hotspots -> view-grid entries [value 0..1, gi, gj, name] */
  function liveHot(list) {
    const { sc, ox, oy, vx0, vy0, cx, cy } = lay;
    hot.length = 0;
    for (const h of [...list].sort((a, b) => b.value - a.value).slice(0, 3)) {
      hot.push([clamp(h.value / 100, 0, 1), (ox + h.x * sc - vx0) / cx - 0.5, (oy + h.z * sc - vy0) / cy - 0.5, h.name ? ascii(h.name) : null, h.x, h.z]);
    }
  }
  function computeField(tau) {
    const { sc, ox, oy, vx0, vy0, cx, cy } = lay;
    const inv = 1 / fieldMax.v;
    // drifting incidents (world metres)
    const inc = [
      [Math.cos(tau * 0.05) * 420 - 150, Math.sin(tau * 0.04) * 260 + 60, 0.55, 170],
      [Math.cos(tau * 0.03 + 2) * 600 + 250, Math.sin(tau * 0.05 + 1) * 300 - 120, 0.4, 210],
      [-380 + Math.sin(tau * 0.07) * 200, -260, 0.35 + 0.15 * Math.sin(tau * 0.9), 140],
    ];
    // everything here is separable in x / z: per-column and per-row factors, product per cell
    const sx = colF, sz = rowF;
    for (let i = 0; i < GW; i++) { const wx = (vx0 + (i + 0.5) * cx - ox) / sc; sx[i] = Math.sin(wx * 0.0042 + tau * 0.45); for (let q = 0; q < 3; q++) { const d = wx - inc[q][0], r = inc[q][3]; incX[q * GW + i] = Math.exp(-(d * d) / (r * r)); incXw[q * GW + i] = Math.exp(-(d * d) / (r * r * 4)); } }
    for (let j = 0; j < GH; j++) { const wz = (vy0 + (j + 0.5) * cy - oy) / sc; sz[j] = Math.cos(wz * 0.0051 - tau * 0.3); for (let q = 0; q < 3; q++) { const d = wz - inc[q][1], r = inc[q][3]; incZ[q * GH + j] = Math.exp(-(d * d) / (r * r)); incZw[q * GH + j] = Math.exp(-(d * d) / (r * r * 4)); } }
    for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
      const o = j * GW + i, b = base[o] * inv;
      let v = b * (0.45 + 0.75 * (0.5 + 0.5 * sx[i] * sz[j]));
      for (let q = 0; q < 3; q++) { const a = inc[q][2]; v += a * b * 2.2 * incX[q * GW + i] * incZ[q * GH + j] + a * 0.05 * incXw[q * GW + i] * incZw[q * GH + j]; }
      field[o] = v;
    }
    blur(field, tmp, 1);
    // tone-map to 0..1
    for (let i = 0; i < field.length; i++) field[i] = 1 - Math.exp(-field[i] * 1.6);
    colourise();
    computeHot();
  }
  function computeHot() {
    // hotspots: top local maxima, separated
    hot.length = 0;
    const cand = [];
    for (let j = 1; j < GH - 1; j++) for (let i = 1; i < GW - 1; i++) {
      const o = j * GW + i, v = field[o];
      if (v < 0.55) continue;
      if (v >= field[o - 1] && v >= field[o + 1] && v >= field[o - GW] && v >= field[o + GW]) cand.push([v, i, j]);
    }
    cand.sort((a, b) => b[0] - a[0]);
    for (const c of cand) {
      if (hot.length >= 3) break;
      if (hot.some((h) => Math.hypot(h[1] - c[1], h[2] - c[2]) < GW * 0.16)) continue;
      hot.push(c);
    }
  }

  function nearestName(wx, wz) {
    let best = 1e12, bi = -1;
    for (let s = 0, k = 0; s < samples.length; s += 3, k++) {
      const dx = samples[s] - wx, dz = samples[s + 1] - wz, d = dx * dx + dz * dz;
      if (d < best && names[sampleRoad[k]]) { best = d; bi = sampleRoad[k]; }
    }
    return bi >= 0 ? names[bi] : 'SECTOR';
  }

  // marching-squares edge pairs per case (edges: 0 top, 1 right, 2 bottom, 3 left)
  const MS = [null, [3, 0], [0, 1], [3, 1], [1, 2], [3, 0, 1, 2], [0, 2], [3, 2], [2, 3], [0, 2], [0, 1, 2, 3], [1, 2], [1, 3], [0, 1], [0, 3], null];
  const EP = [0, 0];
  function edgePt(e, i, j, a, b, c, d, lv) {
    const { vx0, vy0, cx, cy } = lay, x = vx0 + (i + 0.5) * cx, y = vy0 + (j + 0.5) * cy;
    if (e === 0) { EP[0] = x + cx * ((lv - a) / (b - a)); EP[1] = y; }
    else if (e === 1) { EP[0] = x + cx; EP[1] = y + cy * ((lv - b) / (c - b)); }
    else if (e === 2) { EP[0] = x + cx * ((lv - d) / (c - d)); EP[1] = y + cy; }
    else { EP[0] = x; EP[1] = y + cy * ((lv - a) / (d - a)); }
  }
  function contours(g) {
    const { k } = lay;
    for (const lv of LEVELS) {
      const p = new Path2D();
      for (let j = 0; j < GH - 1; j++) for (let i = 0; i < GW - 1; i++) {
        const a = field[j * GW + i], b = field[j * GW + i + 1], c = field[(j + 1) * GW + i + 1], d = field[(j + 1) * GW + i];
        const seg = MS[(a > lv) | ((b > lv) << 1) | ((c > lv) << 2) | ((d > lv) << 3)];
        if (!seg) continue;
        for (let s = 0; s < seg.length; s += 2) {
          edgePt(seg[s], i, j, a, b, c, d, lv); p.moveTo(EP[0], EP[1]);
          edgePt(seg[s + 1], i, j, a, b, c, d, lv); p.lineTo(EP[0], EP[1]);
        }
      }
      g.strokeStyle = rampCss(Math.min(1, lv + 0.18), lv > 0.8 ? 0.75 : 0.42);
      g.lineWidth = 1 / k;
      g.stroke(p);
    }
  }

  function draw(t, ctx) {
    st = fit2d(canvas, { alpha: false });
    const g = st.g;
    if (!lay || st.changed || lay.w !== st.w || lay.h !== st.h) layout();
    const { w, h, k, vx0, vy0, vw, vh, vx1, sc, ox, oy } = lay;
    g.fillStyle = '#020509'; g.fillRect(0, 0, w, h);
    if (!samples) return;
    // slow time scrub: the playhead sweeps the last 60 min every 30 s
    const SCRUB = 30, ph = (t % SCRUB) / SCRUB, tau = t * 0.35;
    const T = ctx?.traffic ?? (import.meta.env.DEV ? window.__dbg?.traffic : undefined), D = T?.density;
    if (D?.data && D.n) {
      // live: rebuild only when the sim publishes a new grid (or the layout changed)
      if (D.version !== densV || densLay !== lay) { densV = D.version; densLay = lay; fieldFromDensity(D); }
    } else computeField(tau);
    if (T?.hotspots?.length) liveHot(T.hotspots);
    else if (D?.data) computeHot();
    g.save(); g.beginPath(); g.rect(vx0, vy0, vw, vh); g.clip();
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    g.drawImage(imgCv, vx0, vy0, vw, vh);
    g.globalCompositeOperation = 'screen';
    g.drawImage(roadLayer, 0, 0, w, h);
    g.globalCompositeOperation = 'source-over';
    contours(g);
    // route (travelled part dim, remaining bright) + vehicle
    if (ctx?.routePts) {
      const s = ctx.route.state, pts = ctx.routePts, n = pts.length, cut = Math.round(s.progress * (n - 1));
      const path = (a, b) => { g.beginPath(); for (let i = a; i <= b; i++) { const x = ox + pts[i].x * sc, y = oy + pts[i].z * sc; i === a ? g.moveTo(x, y) : g.lineTo(x, y); } };
      g.lineJoin = 'round';
      path(0, cut); g.strokeStyle = rgba(PAL.cRGB, 0.35); g.lineWidth = 1 / k; g.setLineDash([2, 2]); g.stroke(); g.setLineDash([]);
      path(cut, n - 1); g.strokeStyle = 'rgba(0,0,0,0.6)'; g.lineWidth = 3 / k + 1; g.stroke();
      g.strokeStyle = PAL.c; g.lineWidth = 1.4 / k + 0.3; g.stroke();
      const e = pts[n - 1], ex = ox + e.x * sc, ey = oy + e.z * sc;
      g.strokeStyle = PAL.c; g.lineWidth = 1 / k; g.strokeRect(ex - 2.5, ey - 2.5, 5, 5);
      const vx = ox + s.pos.x * sc, vy = oy + s.pos.z * sc, a = Math.atan2(s.dir.z, s.dir.x);
      const pr = (t * 0.8) % 1;
      g.strokeStyle = `rgba(238,249,255,${0.6 * (1 - pr)})`; g.beginPath(); g.arc(vx, vy, 3 + pr * 9, 0, Math.PI * 2); g.stroke();
      g.save(); g.translate(vx, vy); g.rotate(a);
      g.shadowColor = PAL.c; g.shadowBlur = 6; g.fillStyle = '#ffffff';
      g.beginPath(); g.moveTo(4, 0); g.lineTo(-2.5, -2.6); g.lineTo(-1.2, 0); g.lineTo(-2.5, 2.6); g.closePath(); g.fill();
      g.restore(); g.shadowBlur = 0;
      // camera wedge (hairlines)
      const cam = ctx.camera, tg = ctx.controls?.target;
      if (cam && tg) {
        const cxp = ox + cam.position.x * sc, czp = oy + cam.position.z * sc, ang = Math.atan2(tg.z - cam.position.z, tg.x - cam.position.x);
        g.strokeStyle = rgba(PAL.cRGB, 0.3); g.lineWidth = 1 / k; g.beginPath();
        g.moveTo(cxp + Math.cos(ang - 0.38) * 70, czp + Math.sin(ang - 0.38) * 70); g.lineTo(cxp, czp); g.lineTo(cxp + Math.cos(ang + 0.38) * 70, czp + Math.sin(ang + 0.38) * 70); g.stroke();
      }
    }
    // hotspot markers
    hot.forEach((hs, n) => {
      const x = vx0 + (hs[1] + 0.5) * lay.cx, y = vy0 + (hs[2] + 0.5) * lay.cy, b = 3.5;
      g.strokeStyle = n === 0 ? PAL.hi : 'rgba(255,214,150,0.85)'; g.lineWidth = 1 / k;
      g.beginPath();
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { g.moveTo(x + sx * b, y + sy * (b - 1.5)); g.lineTo(x + sx * b, y + sy * b); g.lineTo(x + sx * (b - 1.5), y + sy * b); }
      g.stroke();
      label(g, 'H' + (n + 1), x + 5, y - 3, { size: 6, color: PAL.hi, weight: 600 });
    });
    g.restore();
    g.drawImage(frame, 0, 0, w, h);

    // hotspot list (left column)
    hot.forEach((hs, n) => {
      const y = 21 + n * 17;
      const wx = (vx0 + (hs[1] + 0.5) * lay.cx - ox) / sc, wz = (vy0 + (hs[2] + 0.5) * lay.cy - oy) / sc;
      g.fillStyle = rampCss(hs[0]); g.fillRect(3, y - 4.5, 2, 5);
      label(g, 'H' + (n + 1), 8, y, { size: 6.5, color: PAL.hi, weight: 600 });
      label(g, (hs[0] * 100).toFixed(0), vx0 - 4, y, { size: 6.5, color: n === 0 ? PAL.amber : PAL.txt, weight: 600, align: 'right' });
      const key = Math.round(hs[1]) * 4096 + Math.round(hs[2]);
      let nm = hs[3] || nameCache.get(key);
      if (nm === undefined) { nm = nearestName(wx, wz); nameCache.set(key, nm); }
      label(g, nm.length > 16 ? nm.slice(0, 15) + '…' : nm, 8, y + 7.5, { size: 6, color: PAL.muted });
    });

    // time scrub along the bottom of the viewport
    const ty = h - 4;
    hline(st, vx0 + 4, vx1 - 4, ty, rgba(PAL.cRGB, 0.25));
    for (let i = 0; i <= 12; i++) vline(st, vx0 + 4 + ((vw - 8) * i) / 12, ty - (i % 3 ? 1 : 2.5), ty, rgba(PAL.cRGB, 0.4));
    const hx = vx0 + 4 + (vw - 8) * ph;
    g.fillStyle = PAL.amber; g.beginPath(); g.moveTo(hx, ty - 1); g.lineTo(hx - 2.5, ty - 5); g.lineTo(hx + 2.5, ty - 5); g.fill();
    const mins = Math.round((1 - ph) * 60);
    label(g, mins ? `T-${String(mins).padStart(2, '0')}m` : 'LIVE', clamp(hx, vx0 + 14, vx1 - 14), ty - 7, { size: 6, color: PAL.amber, align: 'center', weight: 600 });
    // frame counter
    label(g, 'F' + String(Math.floor(t * 4)).padStart(6, '0'), 3, h - 3, { size: 5.5, color: PAL.dim });
  }
  return { setRoads, draw: timed('heat', draw) };
}

// Instrument-style charts: traffic histogram (#bars), telemetry scope (#wave), terrain
// profile (canvas injected into .elev-chart), place sparkline (SVG) and the 24 h weather
// curve (SVG markup for the template). Hairlines are 1 device px, labels tiny mono, data
// crisp; glow is reserved for the live point.
import { fit2d, offscreen, PAL, rgba, label, hline, vline, rampCss, clamp, timed } from './common.js';

const TAU = Math.PI * 2;
const glowCache = new Map();
/** live-point marker: cached radial-glow sprite + crisp core (cheaper than shadowBlur) */
function glowDot(g, x, y, rgb, core, r = 1.7) {
  let spr = glowCache.get(rgb);
  if (!spr) {
    spr = offscreen(32, 32);
    const q = spr.getContext('2d'), gr = q.createRadialGradient(16, 16, 0, 16, 16, 16);
    gr.addColorStop(0, `rgba(${rgb},0.75)`); gr.addColorStop(0.35, `rgba(${rgb},0.28)`); gr.addColorStop(1, `rgba(${rgb},0)`);
    q.fillStyle = gr; q.fillRect(0, 0, 32, 32);
    glowCache.set(rgb, spr);
  }
  g.drawImage(spr, x - 7, y - 7, 14, 14);
  g.fillStyle = core; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
}

// ---------------------------------------------------------------- traffic histogram
const barsState = { hgt: null, legend: false, grid: null, col: null, tops: null };
/** draws the 5-min bins; returns the index of the peak bin */
export const drawBars = timed('bars', function drawBars(canvas, bars, t) {
  const st = fit2d(canvas), { g, w, h, k } = st;
  const NB = bars.length;
  if (!barsState.legend) {
    barsState.legend = true;
    // keep the HTML legend swatches in step with the ramp used here
    const sw = canvas.parentElement?.querySelectorAll('.legend i');
    if (sw && sw.length >= 3) [0.42, 0.6, 0.8].forEach((v, i) => sw[i].style.setProperty('--lc', rampCss(v)));
  }
  const H = (barsState.hgt ??= new Float32Array(NB));
  let peak = 0, sum = 0;
  for (let i = 0; i < NB; i++) {
    H[i] = bars[i] * (0.93 + 0.07 * Math.sin(t * 2.2 + i * 0.7));
    if (H[i] > H[peak]) peak = i;
    sum += H[i];
  }
  const L = 20, R = w - 4, T = 9, B = h - 11, cw = R - L, ch = B - T, bw = cw / NB;
  g.clearRect(0, 0, w, h);
  // static frame: grid + axis (cached per size)
  if (st.changed || !barsState.grid || barsState.grid.width !== st.bw) {
    const c = (barsState.grid = offscreen(st.bw, st.bh)), q = c.getContext('2d');
    q.setTransform(k, 0, 0, k, 0, 0);
    const s2 = { g: q, k };
    for (const f of [0.25, 0.5, 0.75, 1]) {
      const y = B - ch * f;
      for (let x = L; x < R; x += 3) hline(s2, x, x + 1, y, rgba(PAL.cRGB, f === 1 ? 0.12 : 0.07));
    }
    hline(s2, L, R, B + 0.5, rgba(PAL.cRGB, 0.35));
    for (let i = 0; i <= NB; i++) {
      const x = L + i * bw, maj = i % 12 === 0;
      vline(s2, x, B + 1, B + (maj ? 4.5 : 2.5), rgba(PAL.cRGB, maj ? 0.5 : 0.2));
    }
    ['-4h', '-3h', '-2h', '-1h', 'NOW'].forEach((s, i) => label(q, s, L + i * 12 * bw, h - 1, { size: 6.5, color: i === 4 ? PAL.txt : PAL.muted, align: i === 0 ? 'left' : i === 4 ? 'right' : 'center' }));
    for (const f of [0, 0.5, 1]) label(q, String(f * 100), L - 4, B - ch * f + 2.3, { size: 6.5, color: PAL.muted, align: 'right' });
    vline(s2, L - 1, T, B, rgba(PAL.cRGB, 0.18));
  }
  g.drawImage(barsState.grid, 0, 0, w, h);

  // segmented bars: 2 px cells, 1 px gaps, coloured by their height (ramp). One cached
  // full-height column sprite per size; each bar is a cropped blit of it.
  const cell = 2, gap = 1, step = cell + gap, nCells = Math.floor(ch / step);
  const snap = (v) => Math.round(v * k) / k;
  const bwPx = Math.max(1, Math.round((bw - 2) * k));
  if (!barsState.col || barsState.col.height !== Math.round(nCells * step * k) || barsState.col.width !== bwPx) {
    const c = (barsState.col = offscreen(bwPx, Math.round(nCells * step * k))), q = c.getContext('2d');
    for (let i = 0; i < nCells; i++) {
      q.fillStyle = rampCss(0.32 + 0.62 * ((i + 1) / nCells), 0.8);
      q.fillRect(0, Math.round((nCells - 1 - i) * step * k + gap * k), bwPx, Math.round(cell * k));
    }
    barsState.tops = Array.from({ length: nCells }, (_, i) => rampCss(0.32 + 0.62 * ((i + 1) / nCells)));
  }
  const col = barsState.col, colH = col.height;
  for (let i = 0; i < NB; i++) {
    const n = Math.max(1, Math.min(nCells, Math.round(H[i] * nCells)));
    const x0 = snap(L + i * bw + 1), sh = (n * colH) / nCells;
    g.globalAlpha = i === NB - 1 ? 1 : 0.55 + 0.45 * (i / NB);
    g.drawImage(col, 0, colH - sh, col.width, sh, x0, B - n * step, col.width / k, sh / k);
    g.fillStyle = barsState.tops[n - 1];
    g.fillRect(x0, snap(B - n * step + gap), col.width / k, cell);
  }
  g.globalAlpha = 1;
  // 30-min moving average trend (hairline)
  g.beginPath();
  for (let i = 0; i < NB; i++) {
    let a = 0, m = 0;
    for (let j = Math.max(0, i - 3); j <= Math.min(NB - 1, i + 3); j++) { a += H[j]; m++; }
    const x = L + (i + 0.5) * bw, y = B - (a / m) * ch;
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  g.strokeStyle = 'rgba(238,249,255,0.45)'; g.lineWidth = 1 / k; g.stroke();
  // mean line
  const my = B - (sum / NB) * ch;
  for (let x = L; x < R; x += 6) hline(st, x, x + 3, my, rgba(PAL.aRGB, 0.4));
  g.fillStyle = 'rgba(3,7,12,0.85)'; g.fillRect(R - 33, my - 3.5, 15, 7);
  label(g, 'AVG', R - 19, my + 2.2, { size: 6, color: rgba(PAL.aRGB, 0.9), align: 'right' });
  // peak marker
  const px = L + (peak + 0.5) * bw, py = B - H[peak] * ch;
  g.fillStyle = PAL.hi;
  g.beginPath(); g.moveTo(px, py - 2); g.lineTo(px - 3, py - 6.5); g.lineTo(px + 3, py - 6.5); g.closePath(); g.fill();
  const pl = 'PK ' + Math.round(H[peak] * 100);
  label(g, pl, peak > NB - 8 ? px - 5 : px + 5, Math.max(T - 1, py - 3), { size: 6.5, color: PAL.hi, weight: 600, align: peak > NB - 8 ? 'right' : 'left' });
  // current-time cursor on the live bin
  const nx = L + (NB - 0.5) * bw;
  vline(st, nx, T - 6, B, rgba(PAL.cRGB, 0.55));
  const ly = B - H[NB - 1] * ch;
  g.fillStyle = rgba(PAL.cRGB, 0.3); g.fillRect(snap(L + (NB - 1) * bw), snap(ly - 2.5), snap(bw), 4.5);
  g.fillStyle = '#f2fbff'; g.fillRect(snap(L + (NB - 1) * bw + 1), snap(ly - 1), snap(bw - 2), 1.5);
  return peak;
});

// ---------------------------------------------------------------- telemetry scope (sweeping beam)
const hash = (n) => { const s = Math.sin(n * 127.1) * 43758.5453; return s - Math.floor(s); };
const sig = (tt, ch) => {
  const n = hash(Math.floor(tt * 40) + ch * 999) - 0.5;
  return ch === 0
    ? Math.sin(tt * 7.1) * 0.42 * Math.sin(tt * 0.9 + 1) + Math.sin(tt * 31) * 0.16 + (Math.abs(((tt * 1.3) % 1) - 0.5) < 0.012 ? 0.7 : 0) + n * 0.08
    : Math.sin(tt * 4.3 + 2) * 0.3 + Math.sin(tt * 17) * 0.1 + n * 0.05;
};
let waveGrid = null;
export const drawWave = timed('wave', function drawWave(canvas, t) {
  const st = fit2d(canvas), { g, w, h, k } = st;
  g.clearRect(0, 0, w, h);
  if (st.changed || !waveGrid || waveGrid.width !== st.bw) {
    waveGrid = offscreen(st.bw, st.bh);
    const q = waveGrid.getContext('2d'); q.setTransform(k, 0, 0, k, 0, 0);
    const s2 = { g: q, k };
    for (let i = 1; i < 10; i++) for (let y = 1; y < h; y += 3) hline(s2, (w * i) / 10, (w * i) / 10 + 1 / k, y, rgba(PAL.cRGB, 0.09));
    hline(s2, 0, w, h / 2, rgba(PAL.cRGB, 0.12));
    for (let i = 0; i <= 50; i++) vline(s2, (w * i) / 50, h / 2 - (i % 5 ? 1 : 2), h / 2 + (i % 5 ? 1 : 2), rgba(PAL.cRGB, 0.22));
    label(q, 'CH1', 9, 8, { size: 6, color: rgba(PAL.gRGB, 0.8), weight: 600 });
    label(q, 'CH2', 25, 8, { size: 6, color: rgba(PAL.cRGB, 0.6), weight: 600 });
  }
  g.drawImage(waveGrid, 0, 0, w, h);
  const sweep = 3.2, speed = w / sweep, head = ((t % sweep) / sweep) * w, gap = 14;
  const at = (x) => (x <= head ? t - (head - x) / speed : t - (head - x + w) / speed);
  const amp = h * 0.42 * 1.7;
  for (let ch = 1; ch >= 0; ch--) {
    const col = ch ? PAL.cRGB : PAL.gRGB;
    // 3 age buckets: fresh, mid, old (fading towards the gap ahead of the beam)
    for (let b = 0; b < 3; b++) {
      g.beginPath();
      let pen = false, px = 0, py = 0;
      for (let x = 0; x <= w; x += 1) {
        const dx = (head - x + w) % w; // distance behind the beam
        const bucket = dx < w * 0.33 ? 0 : dx < w * 0.66 ? 1 : 2;
        const y = h / 2 - Math.max(-0.56, Math.min(0.56, sig(at(x), ch) * (ch ? 0.8 : 1))) * amp;
        if (dx > w - gap || dx < 0.5) pen = false;
        else if (bucket === b) { if (!pen) g.moveTo(px, py); g.lineTo(x, y); pen = true; }
        else pen = false;
        px = x; py = y;
      }
      g.strokeStyle = rgba(col, (ch ? 0.5 : 0.95) * [1, 0.62, 0.3][b]);
      g.lineWidth = (ch ? 1 : 1.25) / k;
      g.stroke();
    }
  }
  // live point (the only glow)
  const hy = h / 2 - Math.max(-0.56, Math.min(0.56, sig(t, 0))) * amp;
  glowDot(g, head, hy, PAL.gRGB, '#eafff4');
  vline(st, head, 0, h, rgba(PAL.gRGB, 0.18));
});

// ---------------------------------------------------------------- terrain profile
let elevCv = null;
/** draws the elevation profile into a canvas injected over the template's SVG */
export const drawElev = timed('elev', function drawElev(anchorEl, pts, { lo = 0, hi = 40, toM = (v) => v } = {}) {
  if (!elevCv) {
    const host = anchorEl?.closest('.elev-chart');
    if (!host) return;
    elevCv = document.createElement('canvas');
    elevCv.className = 'w-elev';
    host.insertBefore(elevCv, host.firstChild);
    host.classList.add('w-on');
  }
  const st = fit2d(elevCv), { g, w, h, k } = st;
  g.clearRect(0, 0, w, h);
  const n = pts.length, T = 3, B = h - 1.5, X0 = 0, X1 = w - 1;
  const X = (i) => X0 + ((X1 - X0) * i) / (n - 1), Y = (v) => B - ((v - lo) / (hi - lo)) * (B - T);
  if (st.changed || !elevCv._grid || elevCv._grid.width !== st.bw) {
    const c = (elevCv._grid = offscreen(st.bw, st.bh)), q = c.getContext('2d');
    q.setTransform(k, 0, 0, k, 0, 0);
    const s2 = { g: q, k };
    for (const f of [0.25, 0.5, 0.75]) { const y = B - (B - T) * f; for (let x = 0; x < w; x += 4) hline(s2, x, x + 1, y, rgba(PAL.cRGB, 0.08)); }
    hline(s2, 0, w, B, rgba(PAL.gRGB, 0.3));
    elevCv._grd = g.createLinearGradient(0, T, 0, B);
    elevCv._grd.addColorStop(0, rgba(PAL.gRGB, 0.2)); elevCv._grd.addColorStop(1, rgba(PAL.gRGB, 0.01));
  }
  g.drawImage(elevCv._grid, 0, 0, w, h);
  const grd = elevCv._grd;
  // area + line
  g.beginPath(); g.moveTo(X(0), B);
  for (let i = 0; i < n; i++) g.lineTo(X(i), Y(pts[i]));
  g.lineTo(X(n - 1), B); g.closePath(); g.fillStyle = grd; g.fill();
  g.beginPath();
  for (let i = 0; i < n; i++) i ? g.lineTo(X(i), Y(pts[i])) : g.moveTo(X(i), Y(pts[i]));
  g.strokeStyle = PAL.green; g.lineWidth = 1.2 / k; g.lineJoin = 'round'; g.stroke();
  // sample ticks on the line every 8 samples
  g.fillStyle = rgba(PAL.gRGB, 0.6);
  for (let i = 0; i < n - 1; i += 8) g.fillRect(X(i) - 0.5 / k, Y(pts[i]) - 1.5, 1 / k, 3);
  // min / max markers
  let mi = 0, ma = 0;
  for (let i = 0; i < n; i++) { if (pts[i] < pts[mi]) mi = i; if (pts[i] > pts[ma]) ma = i; }
  for (const [i, up] of [[ma, true], [mi, false]]) {
    const x = X(i), y = Y(pts[i]);
    g.fillStyle = up ? PAL.hi : PAL.mid;
    g.beginPath();
    if (up) { g.moveTo(x, y - 1.5); g.lineTo(x - 2.2, y - 4.5); g.lineTo(x + 2.2, y - 4.5); }
    else { g.moveTo(x, y + 1.5); g.lineTo(x - 2.2, y + 4.5); g.lineTo(x + 2.2, y + 4.5); }
    g.fill();
    const s = (up ? 'MAX ' : 'MIN ') + Math.round(toM(pts[i]));
    const right = x > w - 40;
    label(g, s, right ? x - 4 : x + 4, up ? Math.max(6, y - 1) : Math.min(h - 1, y + 7), { size: 6, color: up ? PAL.txt : PAL.muted, align: right ? 'right' : 'left' });
  }
  // live point: dashed leader + glow dot
  const lx = X(n - 1), ly = Y(pts[n - 1]);
  g.setLineDash([2, 3]); g.strokeStyle = rgba(PAL.gRGB, 0.3); g.lineWidth = 1 / k;
  g.beginPath(); g.moveTo(0, st.px(ly)); g.lineTo(lx - 4, st.px(ly)); g.stroke(); g.setLineDash([]);
  vline(st, lx - 0.5, 0, h, rgba(PAL.gRGB, 0.5));
  glowDot(g, lx - 1.5, ly, PAL.gRGB, '#eafff4');
});

// ---------------------------------------------------------------- sparkline (SVG, 80 x 12 viewBox)
export function sparkline(pathEl, arr) {
  if (!pathEl) return;
  const svg = pathEl.ownerSVGElement;
  if (!svg._w) {
    svg._w = true;
    svg.classList.add('w-spark');
    const ns = 'http://www.w3.org/2000/svg';
    const mk = (tag, cls) => { const e = document.createElementNS(ns, tag); e.setAttribute('class', cls); return e; };
    svg._base = mk('line', 'w-spark-base'); svg._area = mk('path', 'w-spark-area'); svg._dot = mk('circle', 'w-spark-dot'); svg._hi = mk('line', 'w-spark-hi');
    svg._base.setAttribute('x1', 0); svg._base.setAttribute('x2', 80); svg._base.setAttribute('y1', 11.5); svg._base.setAttribute('y2', 11.5);
    svg._dot.setAttribute('r', 1.4);
    svg.insertBefore(svg._area, pathEl); svg.insertBefore(svg._base, svg._area); svg.insertBefore(svg._hi, pathEl); svg.appendChild(svg._dot);
  }
  const n = arr.length, P = arr.map((v, i) => [((i / (n - 1)) * 78).toFixed(1), (11.5 - v * 10.5).toFixed(1)]);
  const d = 'M' + P.map((p) => p.join(',')).join('L');
  pathEl.setAttribute('d', d);
  svg._area.setAttribute('d', d + `L78,11.5L0,11.5Z`);
  const mx = Math.max(...arr), y = (11.5 - mx * 10.5).toFixed(1);
  svg._hi.setAttribute('x1', 0); svg._hi.setAttribute('x2', 80); svg._hi.setAttribute('y1', y); svg._hi.setAttribute('y2', y);
  svg._dot.setAttribute('cx', P[n - 1][0]); svg._dot.setAttribute('cy', P[n - 1][1]);
}

// ---------------------------------------------------------------- 24 h weather curve (SVG markup)
/**
 * @param F forecast [{c, rain, icon, h}]
 * @param ic icon(name) -> svg markup; pad(n) -> 2-digit string
 */
export function wxCurveSVG(F, W, H, ic, pad) {
  const n = F.length, x0 = 18, x1 = W - 18, base = H - 12;
  const ts = F.map((f) => f.c), lo = Math.min(...ts) - 1, hi = Math.max(...ts) + 1;
  const P = F.map((f, i) => [x0 + ((x1 - x0) * i) / (n - 1), 13 + (1 - (f.c - lo) / (hi - lo)) * (base - 19)]);
  const f1 = (p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`;
  let d = 'M' + f1(P[0]);
  for (let i = 0; i < n - 1; i++) {
    const p0 = P[i - 1] || P[i], p1 = P[i], p2 = P[i + 1], p3 = P[i + 2] || p2;
    d += `C${f1([p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6])} ${f1([p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6])} ${f1(p2)}`;
  }
  const iMax = ts.indexOf(Math.max(...ts)), iMin = ts.indexOf(Math.min(...ts));
  // hairline grid: dotted levels + minor hour ticks on the baseline
  const grid = [13, 13 + (base - 13) / 2].map((y) => `<line x1="${x0}" x2="${x1}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" class="w-wx-grid"/>`).join('');
  const step = (x1 - x0) / (n - 1);
  let ticks = '';
  for (let i = 0; i <= (n - 1) * 3; i++) { const x = (x0 + (step * i) / 3).toFixed(1), maj = i % 3 === 0; ticks += `<line x1="${x}" x2="${x}" y1="${base}" y2="${base + (maj ? 3 : 1.5)}" class="w-wx-tick${maj ? ' maj' : ''}"/>`; }
  // precipitation strip under the baseline: thin bars
  const rain = F.map((f, i) => { const h = Math.max(0.6, (f.rain / 100) * 7); return `<rect x="${(P[i][0] - 1).toFixed(1)}" y="${(H - h).toFixed(1)}" width="2" height="${h.toFixed(1)}"/>`; }).join('');
  const drops = F.map((f, i) => f.rain >= 50 ? `<text x="${(P[i][0] + 3).toFixed(1)}" y="${H - 0.5}" class="w-wx-rp">${f.rain}</text>` : '').join('');
  const dots = P.map((p, i) => i ? `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="1.6"/>` : '').join('');
  const labels = P.map((p, i) => {
    const cls = i === 0 ? 'now' : i === iMax ? 'hi' : i === iMin ? 'lo' : '';
    const pre = i === iMax && i ? '▲' : i === iMin && i ? '▼' : '';
    return `<text x="${p[0].toFixed(1)}" y="${(p[1] - 5).toFixed(1)}" class="${cls}">${pre}${F[i].c}°</text>`;
  }).join('');
  const [nx, ny] = P[0];
  return `<svg class="w-wx" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
    <defs><linearGradient id="wxg2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffb44d" stop-opacity=".16"/><stop offset="1" stop-color="#ffb44d" stop-opacity="0"/></linearGradient></defs>
    ${grid}<line x1="${x0 - 6}" x2="${x1 + 6}" y1="${base}" y2="${base}" class="w-wx-base"/>${ticks}<g class="w-wx-rain">${rain}</g>${drops}
    <path class="w-wx-area" d="${d}L${x1},${base}L${x0},${base}Z"/><path class="w-wx-line" d="${d}"/>
    <line class="w-wx-now" x1="${nx}" x2="${nx}" y1="2" y2="${H}"/>${dots}
    <circle class="w-wx-live" cx="${nx.toFixed(1)}" cy="${ny.toFixed(1)}" r="2.2"/>${labels}</svg>
    <div class="wx-hours">${F.map((f, i) => `<div style="left:${(P[i][0] - 20).toFixed(1)}px">${ic(f.icon)}<small>${i ? pad((new Date().getHours() + f.h) % 24) + 'h' : 'NOW'}</small><em>${f.rain}%</em></div>`).join('')}</div>`;
}
export { clamp };

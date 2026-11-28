// Shared plumbing for the HUD instrument widgets: crisp canvas sizing under the HUD's
// `transform: scale()` + devicePixelRatio, palette, colour ramp, small drawing helpers.
//
// Sizing model: each canvas is drawn in its *layout* (design) pixels, i.e. the CSS box
// before the #hud scale transform. The backing store is that size x (hud scale x dpr), so
// one design pixel maps onto whole device pixels and hairlines stay 1 device px wide.
// The CSS box is tracked with a ResizeObserver (no forced layout per frame); the HUD
// scale is parsed from #hud's inline transform (a string compare per call).
import './widgets.css';

export const PAL = {
  c: '#59d3ff', cRGB: '89,211,255',
  hi: '#eef9ff', txt: '#b3c7d5', mid: '#7d93a5', muted: '#586c7e', dim: '#36475a',
  amber: '#ffb44d', aRGB: '255,180,77',
  red: '#ff5b5b', rRGB: '255,91,91',
  green: '#3ee89c', gRGB: '62,232,156',
  violet: '#b78cff',
  mono: '"JetBrains Mono", ui-monospace, monospace',
};
export const rgba = (rgb, a) => `rgba(${rgb},${a})`;

let scaleStr = null, scaleVal = 1, hudEl = null;
/** current #hud scale (parsed from its inline transform, cached by string) */
export function hudScale() {
  hudEl ??= document.getElementById('hud');
  const s = hudEl ? hudEl.style.transform : '';
  if (s !== scaleStr) { scaleStr = s; const m = /scale\(([^)]+)\)/.exec(s || ''); scaleVal = m ? parseFloat(m[1]) || 1 : 1; }
  return scaleVal;
}

const RO = typeof ResizeObserver !== 'undefined' ? new ResizeObserver((ents) => {
  for (const e of ents) {
    const cv = e.target, st = cv._fit;
    if (!st) continue;
    const w = e.contentRect.width, h = e.contentRect.height;
    if (!w || !h) continue;
    // a canvas with no CSS size takes its intrinsic (backing) size: never chase that
    if (st.k !== 1 && Math.abs(w - cv.width) < 0.5 && Math.abs(h - cv.height) < 0.5) {
      cv.style.width = st.w + 'px'; cv.style.height = st.h + 'px';
      continue;
    }
    st.w = w; st.h = h;
  }
}) : null;

/**
 * Make `cv`'s backing store match its CSS box at the current HUD scale x dpr and return
 * a 2D context transformed to design pixels: { g, w, h, k, px } where w/h are design px,
 * k = device px per design px, px(v) snaps a coordinate to the centre of a device pixel.
 * Returns changed=true when the backing store was resized (caches should rebuild).
 */
export function fit2d(cv, { maxK = 3, alpha = true } = {}) {
  let st = cv._fit;
  if (!st) {
    // first call: one layout read, then the observer keeps it fresh
    const w = cv.clientWidth || cv.width / 2, h = cv.clientHeight || cv.height / 2;
    st = cv._fit = { w, h, k: 0, bw: 0, bh: 0, g: cv.getContext('2d', { alpha }) };
    st.px = (v) => (Math.round(v * st.k - 0.5) + 0.5) / st.k;
    RO?.observe(cv);
  }
  const k = Math.min(maxK, Math.max(0.5, hudScale() * (window.devicePixelRatio || 1)));
  const bw = Math.max(1, Math.round(st.w * k)), bh = Math.max(1, Math.round(st.h * k));
  let changed = false;
  if (bw !== st.bw || bh !== st.bh || k !== st.k) {
    st.k = k; st.bw = bw; st.bh = bh; changed = true;
    if (cv.width !== bw) cv.width = bw;
    if (cv.height !== bh) cv.height = bh;
  }
  st.g.setTransform(bw / st.w, 0, 0, bh / st.h, 0, 0);
  st.g.__k = k;
  st.changed = changed;
  return st;
}

/** CSS (design-pixel) size of a canvas, observer-tracked; for WebGL canvases */
export function cssSize(cv) {
  let st = cv._fit;
  if (!st) { st = cv._fit = { w: cv.clientWidth || cv.width / 2, h: cv.clientHeight || cv.height / 2, k: 1 }; RO?.observe(cv); }
  return st;
}

/** offscreen canvas helper */
export function offscreen(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
}

// ---------------------------------------------------------------- perceptual-ish thermal ramp
// near-black -> deep teal -> teal -> amber -> white (monotonic lightness)
const RAMP_STOPS = [
  [0.0, 2, 5, 9], [0.16, 4, 22, 30], [0.34, 8, 62, 72], [0.5, 22, 128, 132],
  [0.64, 94, 176, 150], [0.76, 228, 168, 74], [0.88, 255, 206, 132], [1.0, 255, 250, 240],
];
/** 256-entry RGB lookup (Uint8 r,g,b triples) */
export const RAMP = (() => {
  const out = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    let j = 0;
    while (j < RAMP_STOPS.length - 2 && v > RAMP_STOPS[j + 1][0]) j++;
    const a = RAMP_STOPS[j], b = RAMP_STOPS[j + 1], f = Math.min(1, Math.max(0, (v - a[0]) / (b[0] - a[0])));
    const s = f * f * (3 - 2 * f) * 0.35 + f * 0.65; // slightly eased between stops
    out[i * 3] = a[1] + (b[1] - a[1]) * s; out[i * 3 + 1] = a[2] + (b[2] - a[2]) * s; out[i * 3 + 2] = a[3] + (b[3] - a[3]) * s;
  }
  return out;
})();
export const rampCss = (v, a = 1) => { const i = Math.max(0, Math.min(255, Math.round(v * 255))) * 3; return `rgba(${RAMP[i]},${RAMP[i + 1]},${RAMP[i + 2]},${a})`; };

/**
 * Tiny monospaced label. Setting ctx.font on a canvas that is in the document forces a
 * synchronous style recalc whenever the DOM is dirty (~0.5 ms here, every frame), so on
 * attached canvases text is rasterised once into a cached sprite on a detached canvas
 * (font set there is free) and blitted, snapped to device pixels. Detached (offscreen
 * layer) canvases draw directly.
 */
const TXT = new Map();
const MEAS = document.createElement('canvas').getContext('2d');
export function label(g, s, x, y, { size = 7, color = PAL.mid, align = 'left', base = 'alphabetic', weight = 500 } = {}) {
  const font = `${weight} ${size}px ${PAL.mono}`;
  if (!g.canvas.isConnected) {
    if (g.__font !== font) { g.font = font; g.__font = font; }
    g.fillStyle = color; g.textAlign = align; g.textBaseline = base;
    g.fillText(s, x, y);
    return;
  }
  const k = g.__k || 1, key = font + '|' + color + '|' + k + '|' + s;
  let sp = TXT.get(key);
  if (!sp) {
    if (MEAS.__font !== font) { MEAS.font = font; MEAS.__font = font; }
    const tw = MEAS.measureText(s).width, pad = 1, hh = Math.ceil(size * 1.45) + pad * 2;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil((tw + pad * 2) * k)); c.height = Math.max(1, Math.ceil(hh * k));
    const q = c.getContext('2d');
    q.setTransform(k, 0, 0, k, 0, 0); q.font = font; q.fillStyle = color; q.textBaseline = 'alphabetic';
    const asc = Math.ceil(size * 1.05) + pad;
    q.fillText(s, pad, asc);
    sp = { c, tw, asc, pad, dw: c.width / k, dh: c.height / k };
    if (TXT.size > 600) TXT.delete(TXT.keys().next().value);
    TXT.set(key, sp);
  }
  let x0 = align === 'center' ? x - sp.tw / 2 : align === 'right' ? x - sp.tw : x;
  let yb = base === 'middle' ? y + size * 0.36 : base === 'top' ? y + size * 0.8 : y;
  x0 = Math.round((x0 - sp.pad) * k) / k; const y0 = Math.round((yb - sp.asc) * k) / k;
  g.drawImage(sp.c, x0, y0, sp.dw, sp.dh);
}

/** hairline (1 device px) horizontal / vertical rules, snapped */
export function hline(st, x0, x1, y, color) { const { g, k } = st; g.fillStyle = color; g.fillRect(x0, Math.round(y * k) / k, x1 - x0, 1 / k); }
export function vline(st, x, y0, y1, color) { const { g, k } = st; g.fillStyle = color; g.fillRect(Math.round(x * k) / k, y0, 1 / k, y1 - y0); }

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// dev-only per-widget cost: window.__wPerf[name] = last 120 call durations (ms)
const WP = import.meta.env?.DEV ? (window.__wPerf = {}) : null;
export function timed(name, fn) {
  if (!WP) return fn;
  const a = (WP[name] = []);
  return function (...args) {
    const t0 = performance.now();
    const r = fn.apply(this, args);
    a.push(performance.now() - t0);
    if (a.length > 120) a.shift();
    return r;
  };
}

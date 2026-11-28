// Small helpers shared by the HUD modules: number / text formatting, compass maths,
// template partials and "write only if changed" DOM setters.

// ---------------------------------------------------------------- maths + formatting
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const wrap360 = (a) => ((a % 360) + 360) % 360;
export const wrap180 = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
/** compass bearing (0 = north = -z, 90 = east = +x) */
export const bearingOf = (dx, dz) => wrap360((Math.atan2(dx, -dz) * 180) / Math.PI);
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const card = (deg) => COMPASS[Math.round(wrap360(deg) / 22.5) % 16];

/** zero-padded integer part of |n| */
export const pad = (n, w = 2) => String(Math.floor(Math.abs(n))).padStart(w, '0');
/** always-signed, zero-padded: signed(-3.2, 2, 1) -> "-03.2" */
export const signed = (v, w = 4, d = 0) => (v < 0 ? '-' : '+') + Math.abs(v).toFixed(d).padStart(w + (d ? d + 1 : 0), '0');
/** 1234567 -> "1,234,567" (toLocaleString is slow per frame) */
export const thousands = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
export const hex = (n = 4) => Array.from({ length: n }, () => '0123456789ABCDEF'[(Math.random() * 16) | 0]).join('');
export const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const hms = (d) => `${hhmm(d)}:${pad(d.getSeconds())}`;
export const mmss = (s) => `${pad(s / 60)}:${pad(s % 60)}`;
/** OSM names are Vietnamese; the HUD speaks plain upper-case ASCII */
export const roadName = (s) => (s || '').replace(/^Hẻm\b/i, 'Alley').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toUpperCase();

/** traffic-light colours shared by the signal panel and the 3D callout */
export const SIGNAL_COLORS = { red: '#ff4b4b', amber: '#ffb44d', green: '#3ee89c' };

// ---------------------------------------------------------------- template partials
export const SYNC = '<span class="sync"><i></i><i></i><i></i><i></i></span>';
export const LIVE = '<span class="tag live">LIVE</span>';
/** panel header: title tab, panel id, tick ruler, right-hand meta */
export const ph = (title, id, right = '') => `<header class="ph"><span class="ph-tab"><i class="led"></i><h3>${title}</h3></span><span class="pid">${id}</span><span class="ph-line"></span><span class="ph-r">${right}</span></header>`;
/** segmented meter with n cells (filled by segSet) */
export const seg = (id, n, cls = '') => `<span class="seg ${cls}" id="${id}" style="width:${n * 6 - 2}px" data-n="${n}"><b></b></span>`;
/** thin bar gauge (filled by bar) */
export const gbar = (id, cls = '') => `<span class="gbar ${cls}"><i id="${id}"></i></span>`;
/** 270° arc path around cx,cy (starts bottom-left, sweeps clockwise to bottom-right) */
export const arc = (cx, cy, r) => { const k = r * Math.SQRT1_2; return `M${(cx - k).toFixed(2)} ${(cy + k).toFixed(2)}A${r} ${r} 0 1 1 ${(cx + k).toFixed(2)} ${(cy + k).toFixed(2)}`; };

// ---------------------------------------------------------------- DOM
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
/** element-by-id lookup, cached once found (a missing id is looked up again next time) */
export const byId = () => new Proxy({}, { get: (o, k) => (o[k] ??= document.getElementById(k)) });

// write-only-if-changed setters: every per-frame / per-tick DOM write goes through these
export const txt = (el, s) => { if (el && el._s !== s) { el._s = s; el.textContent = s; } };
export const setTf = (el, s) => { if (el && el._tf !== s) { el._tf = s; el.style.transform = s; } };
export const bar = (el, f) => setTf(el, `scaleX(${clamp(f, 0, 1).toFixed(3)})`);
export const css = (el, k, v) => { if (el && el['_' + k] !== v) { el['_' + k] = v; el.style.setProperty(k, v); } };
export const segSet = (el, f) => {
  if (!el) return;
  const n = +el.dataset.n, k = Math.round(clamp(f, 0, 1) * n);
  if (el._k !== k) { el._k = k; el.firstChild.style.clipPath = `inset(0 ${(((n - k) * 6) / (n * 6 - 2)) * 100}% 0 0)`; }
};
/** stroke-dasharray "a 100" (+ optional offset) on a pathLength=100 element */
export const dash = (el, a, b = 0) => {
  const s = `${clamp(a, 0, 100).toFixed(1)} 100`, o = (-b).toFixed(1);
  if (el && (el._d !== s || el._o !== o)) { el._d = s; el._o = o; el.style.strokeDasharray = s; el.style.strokeDashoffset = o; }
};

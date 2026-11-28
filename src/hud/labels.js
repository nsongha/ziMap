// World-anchored labels (#labels): POI pins, callouts, the spire reticle, drone tags and the
// target-lock bracket. Everything here lives in screen pixels (outside the scaled #hud).
//
// Layout runs every frame: each label tries a list of candidate offsets around its anchor
// and takes the first that clears the HUD panels and already-placed labels (greedy, by
// priority then depth). The previous choice is kept while it stays valid (hysteresis),
// offsets ease towards their target, and a leader line always runs back to the true anchor.
//
//   const L = createLabels(hudRoot, layerEl, () => hudScale)
//   L.add(kind, cls, html, pos, get, extra)   kind: 'pin' | 'callout' | 'reticle' | 'craft'
//   L.layout(dt, camera)                      per frame
//   L.refresh()                               re-read panel rects + label sizes (resize, page flips)
//   L.select(id) / L.lock(pos, code)          place-card selection, lock-on animation
import * as THREE from 'three';
import { $$, clamp, setTf } from './lib.js';

// HUD elements labels must never cover (screen-space rects, re-read by refresh())
const OBST = '.panel, .navbar, .topbar, .search, .scan-btn, .ticker, .globe-wrap, .alti, .mode-badge, .heading-val, .heading-win, #hud.chase .lb, #hud.chase .ap-strip';

const hit = (x0, y0, x1, y1, list) => { for (const r of list) if (x0 < r[2] && x1 > r[0] && y0 < r[3] && y1 > r[1]) return true; return false; };

/** candidate box offsets (relative to the anchor) in preference order */
function cands(a, w, h) {
  const out = [];
  if (a.kind === 'pin') {
    for (let k = 0; k < 5; k++) for (const sx of [0, -w]) out.push([sx, -16 - h - k * (h + 4)]);
    for (let k = 0; k < 2; k++) for (const sx of [0, -w]) out.push([sx, 16 + k * (h + 4)]);
  } else if (a.side) {
    for (const dy of [0, -46, 46, -92, 92]) out.push([52, -h / 2 + dy], [-52 - w, -h / 2 + dy]);
  } else {
    for (const dy of [0, -40, -80]) out.push([-w / 2, -34 - h + dy]);
    out.push([30, -h / 2], [-30 - w, -h / 2], [-w / 2, 34]);
  }
  return out;
}
/** candidates only depend on the box size, so keep them until it changes */
function candsOf(a, cmp, w, h) {
  const c = cmp ? (a._cc ??= {}) : (a._cf ??= {});
  if (c.w !== w || c.h !== h) { c.w = w; c.h = h; c.list = cands(a, w, h); }
  return c.list;
}

export function createLabels(root, layer, getScale) {
  const anchors = [], pins = [];
  const V = new THREE.Vector3();
  let obstacles = [], zone = [0, 0, 0, 0], on = false;
  let VW = innerWidth, VH = innerHeight;

  function add(kind, cls, html, pos, get, extra = {}) {
    const el = document.createElement('div');
    el.className = `anchor ${kind} ${cls} off`;
    el.innerHTML = (kind === 'pin' || kind === 'callout' ? '<i class="ldr"></i><i class="adot"></i>' : '') + `<div class="box">${html}</div>`;
    layer.appendChild(el);
    const a = { kind, el, box: el.querySelector('.box'), ldr: el.querySelector('.ldr'), pos, get, on: false, snap: true, ci: -1, cmp: false, hold: 0, okT: 0, bx: 0, by: 0, w: 0, h: 0, wc: 0, hc: 0, sel: false, hover: false, ...extra };
    anchors.push(a);
    if (kind === 'pin') pins.push(a);
    return a;
  }

  function measure() {
    for (const a of anchors) {
      if (a.kind === 'pin') {
        a.el.classList.add('cmp'); a.wc = a.box.offsetWidth; a.hc = a.box.offsetHeight;
        a.el.classList.remove('cmp'); a.w = a.box.offsetWidth; a.h = a.box.offsetHeight;
        a.el.classList.toggle('cmp', a.cmp);
      } else { a.w = a.box.offsetWidth; a.h = a.box.offsetHeight; }
    }
  }
  function refresh() {
    const scale = getScale();
    VW = innerWidth; VH = innerHeight;
    obstacles = $$(OBST, root).map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0).map((r) => [r.left - 6, r.top - 6, r.right + 6, r.bottom + 6]);
    const dw = innerWidth / scale, dh = innerHeight / scale;
    zone = [600 * scale, 130 * scale, (dw - 700) * scale, (dh - 200) * scale]; // free centre of the screen
    measure();
  }

  function fits(a, bx, by, w, h, placed) {
    const x0 = a.px + bx - 2, y0 = a.py + by - 2, x1 = x0 + w + 4, y1 = y0 + h + 4;
    if (x0 < 4 || y0 < 4 || x1 > VW - 4 || y1 > VH - 4) return false;
    return !hit(x0, y0, x1, y1, obstacles) && !hit(x0, y0, x1, y1, placed);
  }
  function choose(a, cmp, placed, dt) {
    const w = cmp ? a.wc : a.w, h = cmp ? a.hc : a.h;
    const C = candsOf(a, cmp, w, h);
    if (a.ci >= 0 && a.ci < C.length && a.cmp === cmp && fits(a, C[a.ci][0], C[a.ci][1], w, h, placed)) {
      if (a.ci > 0 && fits(a, C[0][0], C[0][1], w, h, placed)) {
        a.okT += dt;
        if (a.okT > 0.6) { a.okT = 0; return [0, C[0]]; }
      } else a.okT = 0;
      return [a.ci, C[a.ci]];
    }
    a.okT = 0;
    for (let i = 0; i < C.length; i++) if (fits(a, C[i][0], C[i][1], w, h, placed)) return [i, C[i]];
    if (a.kind === 'callout') {
      // nothing fits next to the anchor: park the box in the free central zone, the leader still points home
      const x = clamp(a.px + C[0][0], zone[0], zone[2] - w), y = clamp(a.py + C[0][1], zone[1], zone[3] - h);
      if (fits(a, x - a.px, y - a.py, w, h, placed)) return [99, [x - a.px, y - a.py]];
    }
    return null;
  }
  function show(a, v) {
    if (a.on === v) return;
    a.on = v;
    a.el.classList.toggle('off', !v);
    if (v) a.snap = true;
  }

  function layout(dt, camera) {
    for (const a of anchors) {
      V.copy(a.pos || a.get()).project(camera);
      a.px = ((V.x + 1) / 2) * VW; a.py = ((1 - V.y) / 2) * VH; a.depth = V.z;
      a.vis = !a.hide && on && V.z < 1 && Math.abs(V.x) < 1.05 && Math.abs(V.y) < 1.05;
    }
    pins.sort((p, q) => (q.hover - p.hover) || (q.sel - p.sel) || p.depth - q.depth);
    const placed = [];
    let rank = 0;
    const kf = 1 - Math.exp(-dt * 10);
    const place = (a) => {
      if (!a.vis) return show(a, false);
      if (!a.w) measure();
      if (a.kind === 'reticle') {
        const v = !hit(a.px - 24, a.py - 24, a.px + 24, a.py + 24, obstacles);
        show(a, v);
        if (v) placed.push([a.px + 44, a.py - 70, a.px + 190, a.py - 34]);
      } else if (a.kind === 'craft') {
        const r = [a.px + 4, a.py - 8, a.px + 10 + a.w, a.py + 8];
        const v = !hit(...r, obstacles) && !hit(...r, placed);
        show(a, v);
        if (v) placed.push(r);
      } else {
        let cmp = false, res = null;
        if (a.kind === 'pin') {
          a.hold = Math.max(0, a.hold - dt);
          const prio = a.hover || a.sel;
          cmp = !prio && (rank++ >= 4 || a.hold > 0);
          res = choose(a, cmp, placed, dt);
          if (!res && !cmp) { cmp = true; a.hold = 0.8; res = choose(a, true, placed, dt); }
        } else res = choose(a, false, placed, dt);
        show(a, !!res);
        if (!res) return;
        const [ci, [tx, ty]] = res;
        a.ci = ci;
        if (a.cmp !== cmp) { a.cmp = cmp; a.el.classList.toggle('cmp', cmp); }
        const w = cmp ? a.wc : a.w, h = cmp ? a.hc : a.h;
        if (a.snap) { a.bx = tx; a.by = ty; a.snap = false; } else { a.bx += (tx - a.bx) * kf; a.by += (ty - a.by) * kf; }
        // never let an in-between position cross a panel: jump straight to the target instead
        if (hit(a.px + a.bx, a.py + a.by, a.px + a.bx + w, a.py + a.by + h, obstacles)) { a.bx = tx; a.by = ty; }
        placed.push([a.px + tx - 3, a.py + ty - 3, a.px + tx + w + 3, a.py + ty + h + 3]);
        setTf(a.box, `translate(${a.bx.toFixed(1)}px,${a.by.toFixed(1)}px)`);
        const cx = clamp(0, a.bx, a.bx + w), cy = clamp(0, a.by, a.by + h), L = Math.hypot(cx, cy);
        setTf(a.ldr, L < 2 ? 'scaleX(0)' : `rotate(${Math.atan2(cy, cx).toFixed(3)}rad) scaleX(${L.toFixed(1)})`);
      }
      if (a.on) setTf(a.el, `translate3d(${a.px.toFixed(1)}px,${a.py.toFixed(1)}px,0)`);
    };
    for (const a of anchors) if (a.kind === 'callout' || a.kind === 'reticle') place(a);
    for (const a of pins) place(a);
    for (const a of anchors) if (a.kind === 'craft') place(a);
    drawLock(camera);
  }

  function select(id) {
    for (const a of anchors) if (a.id) { a.sel = a.id === id; a.el.classList.toggle('sel', a.sel); }
  }

  // ---------------------------------------------------------------- target lock
  // a bracket converges from screen size onto the target in world space (~1.2 s)
  const lk = { t0: -1, pos: new THREE.Vector3() };
  const lockEl = document.createElement('div');
  lockEl.className = 'lockon off';
  lockEl.innerHTML = '<i></i><i></i><i></i><i></i><b class="lk-t mono">◆ LOCK</b><span class="lk-c mono" id="lk-c"></span>';
  layer.appendChild(lockEl);
  const lockC = [...lockEl.querySelectorAll('i')], lockCode = lockEl.querySelector('.lk-c');
  const easeOut = (k) => 1 - (1 - k) ** 3;
  function lock(pos, code) {
    lk.pos.copy(pos);
    lk.t0 = performance.now() / 1000;
    lockCode.textContent = code;
    lockEl.classList.remove('hit');
  }
  function drawLock(camera) {
    if (lk.t0 < 0) return;
    const k = performance.now() / 1000 - lk.t0;
    if (k > 1.25) { lk.t0 = -1; lockEl.classList.add('off'); return; }
    lockEl.classList.toggle('off', false);
    V.copy(lk.pos).project(camera);
    const ax = V.z < 1 ? ((V.x + 1) / 2) * VW : VW / 2, ay = V.z < 1 ? ((1 - V.y) / 2) * VH : VH / 2;
    const e = easeOut(clamp(k / 0.75, 0, 1));
    const cx = VW / 2 + (ax - VW / 2) * e, cy = VH / 2 + (ay - VH / 2) * e;
    const h = (Math.min(VW, VH) * 0.32) * (1 - e) + 22 * e;
    lockEl.style.transform = `translate3d(${cx.toFixed(1)}px,${cy.toFixed(1)}px,0)`;
    const q = 12; // corner size, must match .lockon i
    setTf(lockC[0], `translate(${(-h).toFixed(1)}px,${(-h).toFixed(1)}px)`);
    setTf(lockC[1], `translate(${(h - q).toFixed(1)}px,${(-h).toFixed(1)}px)`);
    setTf(lockC[2], `translate(${(-h).toFixed(1)}px,${(h - q).toFixed(1)}px)`);
    setTf(lockC[3], `translate(${(h - q).toFixed(1)}px,${(h - q).toFixed(1)}px)`);
    if (k > 0.75 && !lockEl.classList.contains('hit')) lockEl.classList.add('hit');
    lockEl.style.opacity = k > 1.05 ? String(clamp((1.25 - k) / 0.2, 0, 1)) : '';
  }

  return {
    add, layout, refresh, select, lock,
    /** labels stay hidden until the intro camera hands over */
    setOn(v) { on = v; },
    get on() { return on; },
  };
}

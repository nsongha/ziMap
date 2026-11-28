// The gloriously over-engineered heads-up display. Pure DOM + 2D canvas, plus a tiny
// second WebGL renderer for the wireframe car hologram.
//
// Look: dark glass panels with dim hairlines and corner brackets, muted letter-spaced
// labels, bright tabular numbers. Glow is reserved for focal accents only (status LEDs,
// live values, the active tab, primary buttons, the route knob, alerts).
//
// Perf: every DOM write goes through a "write only if changed" helper, text values are
// refreshed at 5-10 Hz (numbers tween in between), moving bits use transforms, and the
// 2D canvases redraw at their own throttled rates.
//
// Modules: template.js (markup) · boot.js (boot log + power-on sweep) · pages.js (NAV / CITY /
// VEHICLE) · labels.js (world-anchored labels, collision layout, target lock) · routeNav.js
// (turn-by-turn) · features.js (CITY / VEHICLE panels, signal ahead) · widgets/* (canvases).
import * as THREE from 'three';
import { ic } from './icons.js';
import { PLACES, SPIRE, TRANSIT, ALERTS, TICKER, SUBSYSTEMS, walker } from './mock.js';
import { project, unproject, RADIUS } from '../util.js';
import { createFeatures } from './features.js';
import { template } from './template.js';
import { runBoot } from './boot.js';
import { createPages, PAGE_NAMES } from './pages.js';
import { createLabels } from './labels.js';
import { createRouteNav } from './routeNav.js';
import { trafficOf, trafficStats } from './trafficLink.js';
import { createCarHolo } from './widgets/carHolo.js';
import { createGlobe } from './widgets/globe.js';
import { createHeat } from './widgets/heat.js';
import { createAlti } from './widgets/alti.js';
import { grab, cctv } from './widgets/cctv.js';
import { drawBars, drawWave, drawElev, sparkline } from './widgets/charts.js';
import {
  $, $$, byId, txt, setTf, bar, segSet, clamp, wrap180, bearingOf, card, pad, signed, hhmm, hms, thousands, hex, roadName, SIGNAL_COLORS,
} from './lib.js';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const YEAR_OFFSET = 99; // welcome to 2125
const uptime = (s) => `${Math.floor(s / 86400)}d ${pad((s / 3600) % 24)}:${pad((s / 60) % 60)}:${pad(s % 60)}`;
const MODE_NAMES = { intro: 'INTRO · DESCENT', orbit: 'ORBIT · FREE', chase: 'CHASE · LOCKED' };
const NAV_TRACK = 432; // px, must match .nav-track width in hud.css
const NB = 48; // traffic histogram bins (5 min each)
const LOG_VERBS = ['PKT', 'SYNC', 'ACK', 'TRI', 'HASH', 'LIDAR', 'V2X', 'UAV', 'GRID', 'NEURO'];
const GLY = '!<>-_\\/[]{}—=+*^?#ABCDEF0123456789';

export function createHUD() {
  const root = document.getElementById('hud');
  root.innerHTML = template();
  root.dataset.page = 'nav';
  const features = createFeatures();
  for (const el of root.querySelectorAll('[data-sn]')) el.insertAdjacentHTML('beforeend', `<span class="sn mono">${el.dataset.sn}</span>`);
  const bootEl = document.getElementById('boot');

  let api = null, ctx = null;
  let booted = false, glitch = 0, curMode = 'intro';
  const E = byId();
  const kick = (v) => { glitch = Math.max(glitch, v); };

  /** change text with a short vertical flip */
  const flip = (el, s) => {
    if (!el || el._s === s) return;
    const first = el._s === undefined;
    el._s = s; el.textContent = s;
    if (!first) el.animate([{ transform: 'translateY(-45%)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' });
  };
  const gaugeSet = (id, f) => { const el = E['g-' + id]; const s = `${(clamp(f, 0, 1) * 100).toFixed(1)} 100`; if (el && el._s !== s) { el._s = s; el.style.strokeDasharray = s; } };

  // tweened numbers: set a target, the display eases towards it every frame
  const tws = [];
  const tw = (id, fmt, k = 5) => { const o = { el: E[id], fmt, k, v: NaN, t: 0, shown: NaN }; tws.push(o); return o; };
  const to = (o, v) => { o.t = v; if (Number.isNaN(o.v)) o.v = v; };
  const stepTw = (dt) => {
    for (const o of tws) {
      if (Number.isNaN(o.v) || (o.v === o.t && o.shown === o.v)) continue; // settled: nothing to format
      const d = o.t - o.v;
      o.v = Math.abs(d) < 1e-3 ? o.t : o.v + d * (1 - Math.exp(-dt * o.k));
      txt(o.el, o.fmt(o.v));
      o.shown = o.v;
    }
  };
  const f0 = (v) => v.toFixed(0), f1 = (v) => v.toFixed(1), f2 = (v) => v.toFixed(2);
  const T = {
    speed: tw('v-speed', f0), eta: tw('v-eta', f0), route: tw('v-route', f1), batt: tw('v-batt', f1), motor: tw('v-motor', f0), lidar: tw('v-lidar', f1),
    navKm: tw('nav-km', f1), plDist: tw('pl-dist', f2), plAlt: tw('pl-alt', f0, 4), plFloors: tw('pl-floors', f0, 4), plOcc: tw('pl-occ', f0, 4), plFoot: tw('pl-foot', thousands, 4),
    plRate: tw('pl-rate', f1, 4), wxTemp: tw('wx-temp', f1), aqi: tw('aqi', f0), flow: tw('flow', f0), vol: tw('tf-vol', thousands), tfSpd: tw('tf-spd', f0),
    elev: tw('elev', (v) => signed(v, 3)), uv: tw('gv-uv', f1), wind: tw('gv-wind', f0), hum: tw('gv-hum', f0), pres: tw('pres', f0), pm: tw('pm25', f0),
    bus: tw('bus', f2), alt: tw('alt-v', (v) => pad(Math.max(0, v), 4), 10),
  };

  // -------------------------------------------------- scaling to a 1920x1080 design
  let scale = 1;
  const getScale = () => scale;
  const labels = createLabels(root, document.getElementById('labels'), getScale);
  const refreshRects = () => labels.refresh();
  function resize() {
    scale = Math.max(0.5, Math.min(innerWidth / 1920, innerHeight / 1080));
    root.style.transform = `scale(${scale})`;
    root.style.width = innerWidth / scale + 'px';
    root.style.height = innerHeight / scale + 'px';
    if (ctx) refreshRects();
  }
  resize();

  const pages = createPages(root, { getScale, onFlip: () => kick(0.22), onShown: refreshRects });
  const nav = createRouteNav(E);

  // -------------------------------------------------- canvases (created on first draw)
  let car = null, globe = null, heat = null, heatRoads = null, alti = null;

  // traffic histogram: scrolling 5-min bins, the live sim's flow when attached
  const bars = Array.from({ length: NB }, (_, i) => 0.35 + 0.4 * Math.sin(i * 0.18) ** 2 + Math.random() * 0.2);
  let peakIdx = 0, liveFlow = null, flowMax = 1, barsSeeded = false, tkT = 5;
  function shiftBars() {
    bars.shift();
    const last = bars[bars.length - 1];
    bars.push(liveFlow ?? clamp(last + (Math.random() - 0.48) * 0.22, 0.12, 1));
  }
  function drawHeat(t) {
    heat ??= createHeat(E.heat);
    if (heatRoads) { heat.setRoads(heatRoads, RADIUS); heatRoads = null; }
    heat.draw(t, ctx);
  }

  // terrain profile
  const elevPts = Array.from({ length: 64 }, (_, i) => 18 + Math.sin(i * 0.2) * 8 + Math.random() * 4);
  function stepElev() {
    elevPts.shift();
    const last = elevPts[elevPts.length - 1];
    elevPts.push(clamp(last + (Math.random() - 0.5) * 5, 5, 36));
    drawElev(E['elev-line'], elevPts, { lo: 0, hi: 40, toM: (v) => 90 + v * 1.6 });
    const v = elevPts[elevPts.length - 1];
    to(T.elev, 90 + v * 1.6);
    if (changed('elev', v * 1.6, 9)) wake($('.elev', root));
    txt(E['slope'], signed((v - elevPts[elevPts.length - 4]) * 0.8, 1, 1) + '%');
    txt(E['elev-hex'], '0x' + hex(4));
  }

  // -------------------------------------------------- log stream
  let pktN = 0;
  function pushLog() {
    const el = E.log;
    const line = document.createElement('div');
    const v = LOG_VERBS[(Math.random() * LOG_VERBS.length) | 0];
    const ok = Math.random() > 0.08;
    line.innerHTML = `<span class="hx">${hex(4)}</span><span class="vb">${v.padEnd(5, ' ')}</span><b class="${ok ? 'ok' : 'retry'}">${ok ? 'OK' : 'RT'}</b>`;
    el.appendChild(line);
    while (el.children.length > 40) el.firstChild.remove();
    pktN += 1 + ((Math.random() * 40) | 0);
  }

  // -------------------------------------------------- text scramble effect
  function scramble(el, text, dur = 700) {
    const t0 = performance.now();
    el._s = text;
    const tick = () => {
      if (el._s !== text) return; // superseded
      const k = Math.min(1, (performance.now() - t0) / dur);
      el.textContent = text.split('').map((ch, i) => (i / text.length < k || ch === ' ' ? ch : GLY[(Math.random() * GLY.length) | 0])).join('');
      if (k < 1) requestAnimationFrame(tick);
    };
    tick();
  }

  // -------------------------------------------------- toast
  let toastT = 8;
  function toast(msg, kind = 'alert') {
    const el = E.toast;
    el.classList.toggle('info', kind === 'info');
    E['toast-h'].textContent = `${kind === 'info' ? 'NOTICE' : 'ALERT'} · ${hms(new Date())} · 0x${hex(4)}`;
    scramble(E['toast-msg'], msg, 900);
    el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
    if (kind !== 'info') kick(0.35);
  }

  // -------------------------------------------------- heading tape
  (function buildTape() {
    let html = '';
    for (let k = -1; k <= 2; k++) for (let d = 0; d < 360; d += 5) {
      const x = (k * 360 + d) * 4;
      const lab = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[d] ?? (d % 30 === 0 ? pad(d, 3) : '');
      const cls = d % 90 === 0 ? 'maj card' : d % 30 === 0 ? 'maj' : d % 10 === 0 ? 'mid' : '';
      html += `<i style="left:${x}px" class="${cls}">${lab !== '' ? `<b>${lab}</b>` : ''}</i>`;
    }
    E.tape.innerHTML = html;
  })();

  // -------------------------------------------------- ticker
  E.ticker.innerHTML = [0, 1].map(() => `<span><i>◆</i><b class="tk-live">D1 NET · AWAITING SIM FEED</b></span>` + TICKER.map((t) => `<span><i>◆</i>${t}</span>`).join('')).join('');
  const tkLive = $$('.tk-live', root);

  // -------------------------------------------------- place card
  let curPlace = SPIRE, placeAnchor = new THREE.Vector3(0, 380, 0);
  const saved = new Set(), nearby = [];
  const spark = Array.from({ length: 24 }, () => 0.4 + Math.random() * 0.4);
  const anchorOf = (id) => ctx?.pins.pins.find((x) => x.place.id === id)?.anchor;
  function showPlace(id) {
    const p = (id && PLACES.find((x) => x.id === id)) || SPIRE;
    curPlace = p;
    const a = p === SPIRE ? null : anchorOf(p.id);
    placeAnchor = a ? a.clone() : new THREE.Vector3(0, 380, 0);
    scramble(E['pl-name'], p.name.toUpperCase(), 650);
    txt(E['pl-kind'], p.kind.toUpperCase());
    txt(E['pl-cls'], p.cls);
    txt(E['pl-rev'], p.reviews + ' REV');
    txt(E['pl-status'], p.status);
    txt(E['pl-coord'], `${p.lat.toFixed(4)} N · ${p.lon.toFixed(4)} E`);
    txt(E['pl-desc'], p.desc);
    to(T.plAlt, p.alt); to(T.plFloors, p.floors); to(T.plOcc, p.occ); to(T.plFoot, p.foot); to(T.plRate, p.rating);
    segSet(E['pl-occ-seg'], p.occ / 100);
    E['act-save'].classList.toggle('on', saved.has(p.id));
    for (const n of nearby) n.li.classList.toggle('sel', n.p.id === p.id);
    labels.select(p.id);
  }
  function focus(id) { api.focusPlace(id); showPlace(id); retarget(); }

  // target lock: the card re-acquires (frame redraw, ACQUIRING..., counters from 0) while a bracket
  // converges from screen-size onto the target in world space. ~1.2 s, a new lock interrupts the old one.
  let lockTok = 0;
  const placeCard = $('.place', root), placeTitle = $('.place .ph h3', root), placeThumb = $('.place .thumb-wrap', root);
  function retarget() {
    const tok = ++lockTok;
    const cardEl = placeCard, h3 = placeTitle;
    h3.textContent = 'ACQUIRING…';
    cardEl.classList.remove('locked'); cardEl.classList.add('acq');
    cardEl.animate([{ maskSize: '0% 100%', webkitMaskSize: '0% 100%', opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 0.3, offset: 0.25 }, { maskSize: '100% 100%', webkitMaskSize: '100% 100%', opacity: 1 }],
      { duration: 650, easing: 'cubic-bezier(.7,0,.2,1)', pseudoElement: '::after' });
    cardEl.animate([{ opacity: 0.25 }, { opacity: 1 }], { duration: 450, easing: 'steps(5)', pseudoElement: '::before' });
    placeThumb.animate([{ filter: 'brightness(3) saturate(0)' }, { filter: 'none' }], { duration: 500 });
    for (const o of [T.plAlt, T.plFloors, T.plOcc, T.plFoot, T.plRate, T.plDist]) o.v = 0;
    setTimeout(() => { if (tok !== lockTok) return; h3.textContent = 'TARGET LOCKED'; cardEl.classList.remove('acq'); cardEl.classList.add('locked'); }, 820);
    setTimeout(() => { if (tok !== lockTok) return; h3.textContent = 'PLACE INTEL'; cardEl.classList.remove('locked'); }, 2100);
    const sp = curPlace === SPIRE;
    labels.lock(sp ? new THREE.Vector3(0, 470, 0) : placeAnchor.clone().setY(placeAnchor.y + 18), sp ? 'LMK-001' : 'POI-' + pad(PLACES.indexOf(curPlace) + 1));
  }

  // -------------------------------------------------- live values
  const speedW = walker(64, 38, 88, 1.2), tempW = walker(32, 31, 33.5, 0.05), aqiW = walker(42, 34, 55, 0.6), humW = walker(68, 60, 75, 0.3), windW = walker(12, 6, 22, 0.4);
  const motorW = walker(61, 52, 78, 0.4), lidarW = walker(99.2, 98.1, 99.9, 0.05), windDirW = walker(42, 20, 70, 0.8), uvW = walker(8.2, 7.4, 9.1, 0.05), presW = walker(1008, 1005, 1011, 0.1);
  const pmW = walker(12, 8, 19, 0.3), latW = walker(12, 7, 19, 0.4), busW = walker(4.2, 3.6, 4.9, 0.03), footW = walker(1, 0.9, 1.1, 0.01);
  const loadW = SUBSYSTEMS.map(() => walker(0.3 + Math.random() * 0.4, 0.08, 0.95, 0.05));
  const transitEta = TRANSIT.map((t) => t.eta);
  const t0 = performance.now() / 1000;
  let flickT = 4, slow = 0, mid = 0, sec = 1, logT = 0, elevT = 0, shiftT = 0, frameN = 0, heatT = 0, fpsAcc = 0, fpsN = 0, battery = 78.4, speed = 64, fps = 60;
  let headingNow = 0, tNow = 0, prevAlt = null, vsS = 0;
  const V = new THREE.Vector3(), DIR = new THREE.Vector3();
  const stampEls = $$('.ts', root).filter((el) => !el.closest('#log'));
  const craftTags = [];

  function setModeBadge(m) {
    const k = (s) => `<kbd>${s}</kbd>`;
    E['mode-badge'].innerHTML = m === 'chase'
      ? `<i class="led"></i><b>CHASE CAM</b><span>AUTOPILOT ENGAGED</span><span>${k('C')} RELEASE</span><span>${k('H')} HOME</span>`
      : `<i class="led cyan"></i><b>${m === 'intro' ? 'DESCENT' : 'ORBIT CAM'}</b><span>DRAG TO ROTATE</span><span>SCROLL TO ZOOM</span><span>${k('C')} CHASE</span><span>${k('H')} HOME</span><span>${k('/')} SEARCH</span><span>${k('1')}${k('2')}${k('3')} PAGE</span>`;
  }
  setModeBadge('intro');

  // a panel briefly brightens ("wakes") when one of its values moves noticeably
  const wake = (el) => {
    if (!el) return;
    el.classList.add('wake');
    clearTimeout(el._wk);
    el._wk = setTimeout(() => el.classList.remove('wake'), 1100);
  };
  const WK = {};
  const changed = (k, v, d) => { const o = WK[k]; WK[k] = o === undefined || Math.abs(v - o) >= d ? v : o; return o !== undefined && WK[k] !== o; };

  /** 5 Hz: clocks, data panels, distances */
  function slowUpdate(edt, mode) {
    const s = ctx.route.state, d = new Date();
    const yr = d.getFullYear() + YEAR_OFFSET;
    flip(E['clk-hm'], hhmm(d));
    txt(E['clk-s'], ':' + pad(d.getSeconds()));
    txt(E['clk-d'], `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${pad(d.getDate())} ${yr}`);
    const stamp = hms(d);
    for (const el of stampEls) txt(el, stamp);

    // vehicle + navigation
    speed = s.speed != null ? s.speed * 3.6 : speedW();
    const TRF = trafficOf(ctx), ts = trafficStats(TRF);
    features.slow(edt, { speed, page: pages.page, t: tNow, traffic: ts });
    battery = Math.max(12, battery - 0.002);
    const remain = s.length * (1 - s.progress);
    const mins = Math.max(1, Math.round((remain / 1000 / Math.max(speed, 10)) * 60 * 6)); // 6x: traffic is terrible in 2125 too
    const arr = new Date(d.getTime() + mins * 60000);
    const motor = motorW(), lidar = lidarW();
    to(T.speed, speed); to(T.eta, mins); to(T.route, remain / 1000); to(T.batt, battery); to(T.motor, motor); to(T.lidar, lidar); to(T.navKm, remain / 1000);
    bar(E['vg-speed'], speed / 120); bar(E['vg-eta'], mins / 40); bar(E['vg-route'], 1 - s.progress); segSet(E['vg-batt'], battery / 100); bar(E['vg-motor'], motor / 100); bar(E['vg-lidar'], lidar / 100);
    flip(E['nav-min'], String(mins));
    flip(E['nav-arr'], hhmm(arr));
    txt(E['co-min'], mins + ' min');
    txt(E['co-km'], (remain / 1000).toFixed(1) + ' km · ' + pad(s.progress * 100, 2) + '%');
    txt(E['v-state'], mode === 'chase' ? 'ENGAGED' : 'ONLINE');
    if (mode === 'chase') {
      txt(E['aps-spd'], pad(speed, 3));
      txt(E['aps-hdg'], pad(bearingOf(s.dir.x, s.dir.z), 3) + '°');
      txt(E['aps-gap'], (1.4 + (speed % 7) / 10).toFixed(1));
      txt(E['aps-eta'], String(mins));
    }

    // place card: live distance + bearing from the vehicle
    const pa = placeAnchor;
    to(T.plDist, Math.hypot(pa.x - s.pos.x, pa.z - s.pos.z) / 1000);
    const pb = bearingOf(pa.x - s.pos.x, pa.z - s.pos.z);
    txt(E['pl-brg'], `${pad(pb, 3)}° ${card(pb)}`);
    turnArrow(E['pl-arr'], pb - headingNow);
    const sd = Math.hypot(s.pos.x, s.pos.z);
    txt(E['co-spire'], `${(sd / 1000).toFixed(2)} km · BRG ${pad(bearingOf(-s.pos.x, -s.pos.z), 3)}°`);
    to(T.plFoot, curPlace.foot * footW());
    spark.shift(); spark.push(clamp(spark[spark.length - 1] + (Math.random() - 0.5) * 0.25, 0.1, 0.95));
    sparkline(E['pl-spark'], spark);

    // weather / environment
    const temp = tempW();
    to(T.wxTemp, temp);
    txt(E['wx-feel'], Math.round(temp + 4) + '°');
    txt(E['top-temp'], temp.toFixed(0) + '°');
    txt(E['top-batt'], battery.toFixed(0) + '%');
    const aqi = aqiW(); to(T.aqi, aqi); segSet(E['aqi-seg'], aqi / 100);
    const uv = uvW(), wind = windW(), hum = humW(), wdir = windDirW();
    to(T.uv, uv); to(T.wind, wind); to(T.hum, hum); to(T.pres, presW()); to(T.pm, pmW());
    gaugeSet('uv', uv / 11); gaugeSet('wind', wind / 40); gaugeSet('hum', hum / 100);
    if (changed('temp', Math.round(temp), 1) | changed('aqi', aqi, 4)) wake($('.weather', root));
    if (changed('wind', wind, 3) | changed('hum', hum, 3)) wake($('.env', root));
    txt(E['wind-dir'], `${card(wdir)} ${pad(wdir, 3)}°`);
    turnArrow(E['wind-arr'], wdir + 180 - headingNow);

    // traffic: the live simulation when attached (flow, speed, congestion, hotspots), else the model
    if (ts) {
      const flowN = ts.flowVehH;
      flowMax = Math.max(flowMax * 0.999, flowN * 1.2);
      liveFlow = clamp(flowN / flowMax, 0.08, 1);
      if (!barsSeeded) { // first live sample: reshape the history around it so the scale is plausible
        barsSeeded = true;
        for (let i = 0; i < NB; i++) bars[i] = clamp(liveFlow * (0.78 + 0.22 * Math.sin(i * 0.21 - 1.2)) + (Math.random() - 0.5) * 0.06, 0.08, 1);
      }
      bars[NB - 1] = liveFlow;
      const hs = TRF.hotspots;
      to(T.flow, Math.round((1 - ts.congestion) * 100)); to(T.vol, flowN); to(T.tfSpd, ts.avgKmh);
      txt(E['tf-inc'], String(hs ? hs.filter((h) => h.value > 80).length : Math.round(ts.congestion * 6)));
      tkT += edt;
      if (tkT > 5) {
        tkT = 0;
        const line = `D1 NET ${thousands(ts.count).padStart(5)} VEH · AVG ${ts.avgKmh.toFixed(1).padStart(4)} km/h · ${thousands(ts.stopped).padStart(5)} STOPPED · ${thousands(ts.atRed).padStart(5)} AT RED`;
        for (const el of tkLive) txt(el, line);
      }
    } else {
      const avg = bars.reduce((a, b) => a + b, 0) / NB;
      const flow = 70 + Math.round(avg * 30);
      to(T.flow, flow); to(T.vol, 1200 + flow * 13); to(T.tfSpd, 18 + (1 - avg) * 30);
    }
    txt(E['tf-peak'], hhmm(new Date(d.getTime() - (NB - 1 - peakIdx) * 5 * 60000)));

    // system
    fps = Math.round(fpsN / Math.max(fpsAcc, 1e-3)); fpsAcc = 0; fpsN = 0;
    if (changed('fps', fps, 6)) wake($('.sys', root));
    if (changed('mode', ['intro', 'orbit', 'chase'].indexOf(mode), 1)) wake($('.camtel', root));
    const vals = [(99 + Math.random()).toFixed(1) + '%', '4.2 Gb', 'OK 3 ms', fps + ' fps', 'QB 99.7%', '128 ch', '1,204 n', '0.4 ms'];
    SUBSYSTEMS.forEach((ss, i) => {
      txt(E['ss-' + i], vals[i]);
      bar(E['sl-' + i], i === 3 ? fps / 60 : loadW[i]());
    });
    to(T.bus, busW());
    txt(E['sat-lat'], latW().toFixed(0) + ' ms');
    txt(E['log-rate'], (6.6 + Math.random()).toFixed(1));
    txt(E['tk-r'], 'PKT ' + pad(pktN % 1e6, 6));

    // camera target -> lat/lon / grid
    const tg = ctx.controls.target;
    const [la, lo] = unproject(tg.x, tg.z);
    txt(E.lat, la.toFixed(4) + '° N');
    txt(E.lon, lo.toFixed(4) + '° E');
    txt(E['tb-grid'], `48P XS ${pad(6270 + tg.x / 10, 4)} ${pad(9142 - tg.z / 10, 4)}`);

    // transit countdowns
    transitEta.forEach((e, i) => {
      transitEta[i] = e - edt <= 0 ? TRANSIT[i].period : e - edt;
      const v = transitEta[i];
      const el = E['tr-' + i];
      txt(el, v < 45 ? 'ARRIVING' : `${pad(v / 60)}:${pad(v % 60)}`);
      if (el && el._hot !== v < 45) { el._hot = v < 45; el.classList.toggle('hot', el._hot); }
      txt(E['tra-' + i], 'ARR ' + hhmm(new Date(d.getTime() + v * 1000)));
      setTf(E['trb-' + i], `translateX(${(-(v / TRANSIT[i].period) * 100).toFixed(1)}%)`);
    });

    // nearby distances + bearing arrows, live from the vehicle
    for (const n of nearby) {
      const dx = n.x - s.pos.x, dz = n.z - s.pos.z, b = bearingOf(dx, dz);
      txt(n.dist, (Math.hypot(dx, dz) / 1000).toFixed(1));
      txt(n.brg, `${pad(b, 3)}°`);
      turnArrow(n.arr, b - headingNow);
    }
    for (const c of craftTags) txt(c.el, 'ALT ' + pad(c.body.position.y, 3) + 'm');
  }

  // arrows rotate to world bearing relative to the camera heading (shortest path, so no 360° spins)
  function turnArrow(el, deg) {
    if (!el) return;
    const prev = el._r ?? deg;
    const r = prev + wrap180(deg - prev);
    el._r = r;
    setTf(el, `rotate(${r.toFixed(1)}deg)`);
  }

  /** 10 Hz: camera telemetry panel + altimeter value */
  function telemetry(mode, dt) {
    const cam = ctx.camera, tg = ctx.controls.target;
    const rng = cam.position.distanceTo(tg);
    const pitch = (Math.asin(clamp(DIR.y, -1, 1)) * 180) / Math.PI;
    txt(E['ct-mode'], MODE_NAMES[mode] || String(mode).toUpperCase());
    txt(E['ct-fov'], cam.fov.toFixed(1));
    txt(E['ct-rng'], thousands(rng));
    txt(E['ct-pitch'], signed(pitch, 2, 1));
    txt(E['ct-az'], headingNow.toFixed(1).padStart(5, '0'));
    txt(E['ct-tgt'], `${signed(tg.x, 4)} ${signed(tg.z, 4)}`);
    txt(E['rail-z'], (1800 / Math.max(rng, 1)).toFixed(1) + '×');
    setTf(E['ct-hz'], `translateY(${clamp(-pitch * 0.5, -14, 14).toFixed(1)}px)`);
    const alt = cam.position.y;
    if (prevAlt !== null) vsS += ((alt - prevAlt) / Math.max(dt, 1e-3) - vsS) * 0.3;
    prevAlt = alt;
    to(T.alt, alt);
    txt(E['alt-vs'], signed(vsS, 3));
  }

  // subtle click feedback on anything pressable
  root.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('button, li[data-id], .chk, .search-results div');
    if (el) el.animate([{ filter: 'brightness(1.9)' }, { filter: 'brightness(1)' }], { duration: 280, easing: 'ease-out' });
  });

  // -------------------------------------------------- signal ahead: 3D callout + red-light hold on the nav console
  let sigCo = null, holding = false;
  const navbar = $('.navbar', root);
  function signalHud(sig) {
    const a = sig?.ahead;
    if (sigCo) {
      sigCo.hide = !a;
      if (a) {
        sigCo.pos.set(a.x, 26, a.z);
        const c = a.st.color;
        if (sigCo.el.dataset.c !== c) { sigCo.el.dataset.c = c; sigCo.el.style.setProperty('--sgc', SIGNAL_COLORS[c]); }
        txt(E['sgc-t'], pad(Math.ceil(a.st.remain)));
        txt(E['sgc-n'], `${Math.round(a.dist)} m · ${a.name.slice(0, 18)}`);
      }
    }
    const hold = !!a && (sig.stopped || DBG.forceHold || (speed < 1.5 && a.st.color === 'red' && a.dist < 45));
    if (hold !== holding) {
      holding = hold;
      navbar.classList.toggle('hold', hold);
      if (hold) {
        navbar.animate([{ filter: 'brightness(2.4) saturate(2)' }, { filter: 'none' }], { duration: 600, easing: 'ease-out' });
        kick(0.3);
      }
    }
    if (hold) txt(E['hold-t'], `${pad(a.st.remain / 60)}:${pad(Math.ceil(a.st.remain) % 60)}`);
  }

  // dev-only debug hooks: page switching, forced red hold, per-frame cost of update() (ms)
  const DBG = { forceHold: false };
  const PERF = import.meta.env.DEV ? (window.__hudPerf = []) : null;
  if (import.meta.env.DEV) window.__hud = { setPage: pages.setPage, DBG, features };

  function attach(a, c) {
    api = a; ctx = c;
    ctx.routePts = c.route.curve.getSpacedPoints(160);
    car = createCarHolo(E.carview);
    nav.attach(c.roads, c.route);

    // interactions
    E['btn-chase'].onclick = () => api.setMode(E['btn-chase'].classList.contains('on') ? 'orbit' : 'chase');
    const home = () => { api.home(); showPlace(null); retarget(); };
    E['btn-home'].onclick = home;
    E['btn-opt'].onclick = () => {
      api.optimize();
      scramble(E['btn-opt'], 'Optimizing...', 500);
      setTimeout(() => { scramble(E['btn-opt'], 'Optimize Route', 600); txt(E['ro-delta'], '-' + (8 + ((Math.random() * 9) | 0)) + '%'); }, 1600);
      toast('ROUTE RECALCULATED · 3 QUANTUM PATHS EVALUATED');
    };
    E['act-dir'].onclick = () => api.setMode('chase');
    E['act-save'].onclick = () => {
      const on = !saved.has(curPlace.id);
      on ? saved.add(curPlace.id) : saved.delete(curPlace.id);
      E['act-save'].classList.toggle('on', on);
      toast(on ? `${curPlace.name.toUpperCase()} SAVED · ORBITAL VAULT SLOT ${pad(saved.size)}` : 'REMOVED FROM ORBITAL VAULT', 'info');
    };
    E['act-share'].onclick = () => toast(`SECURE LINK GENERATED · ${curPlace.id.toUpperCase()}-${hex(6)} · QUANTUM-SIGNED`, 'info');
    let pi = -1;
    const step = (k) => { pi = (pi + k + PLACES.length) % PLACES.length; focus(PLACES[pi].id); };
    E['act-more'].onclick = () => step(1);
    E['btn-next'].onclick = () => step(1);
    E['btn-prev'].onclick = () => step(-1);
    $$('.chk', root).forEach((el) => (el.onclick = (e) => { e.preventDefault(); el.classList.toggle('on'); }));
    $$('.tab', root).forEach((el) => (el.onclick = () => {
      if (el.dataset.page) return pages.setPage(el.dataset.page);
      toast(`MODULE ${el.lastChild.textContent} · ACCESS LEVEL INSUFFICIENT · SHOWING ${PAGE_NAMES[pages.page]}`);
    }));
    $$('.rail-btn', root).forEach((el) => (el.onclick = () => { $$('.rail-btn', root).forEach((x) => x.classList.remove('on')); el.classList.add('on'); }));
    for (const li of $$('#nearby li', root)) {
      const p = PLACES.find((x) => x.id === li.dataset.id);
      const [x, z] = project(p.lat, p.lon);
      nearby.push({ li, p, x, z, dist: li.querySelector('[data-dist]'), brg: li.querySelector('.nb-brg small'), arr: li.querySelector('.arr') });
      li.onclick = () => { pi = PLACES.indexOf(p); focus(p.id); };
    }
    addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT') { if (e.key === 'Escape') e.target.blur(); return; }
      if (e.metaKey || e.ctrlKey || e.altKey) return; // leave browser / OS shortcuts (copy, tab switching...) alone
      if (e.key === 'c' || e.key === 'C') E['btn-chase'].click();
      if (e.key === 'h' || e.key === 'H') home();
      if (e.key === '/') { e.preventDefault(); E.search.focus(); }
      if (e.key >= '1' && e.key <= '5') $$('.tab', root)[+e.key - 1]?.click();
      if (e.key === 'Tab') { e.preventDefault(); pages.cycle(e.shiftKey ? -1 : 1); }
    });
    // search
    const inp = E.search, res = E['search-res'];
    inp.oninput = () => {
      const q = inp.value.trim().toLowerCase();
      const hits = q ? PLACES.filter((p) => (p.name + ' ' + p.kind + ' ' + p.tag).toLowerCase().includes(q)) : [];
      const s = ctx.route.state;
      res.innerHTML = hits.map((p) => {
        const [x, z] = project(p.lat, p.lon);
        return `<div data-id="${p.id}" style="--pc:${p.color}"><span class="pic">${ic(p.icon)}</span><b>${p.name}</b><span class="tag">${p.tag}</span><small class="mono">${(Math.hypot(x - s.pos.x, z - s.pos.z) / 1000).toFixed(1)} km · ${pad(bearingOf(x - s.pos.x, z - s.pos.z), 3)}°</small></div>`;
      }).join('') || (q ? '<p class="mono">NO MATCH IN SECTOR D1 · TRY "metro", "park", "vtol"</p>' : '');
      res.querySelectorAll('div').forEach((d) => (d.onmousedown = () => { pi = PLACES.findIndex((p) => p.id === d.dataset.id); focus(d.dataset.id); inp.value = ''; res.innerHTML = ''; inp.blur(); }));
    };
    inp.onkeydown = (e) => { if (e.key === 'Enter') res.querySelector('div')?.onmousedown(); };
    inp.onblur = () => setTimeout(() => (res.innerHTML = ''), 150);

    heatRoads = c.roads; // handed to the heat widget on its first draw

    // world-anchored labels
    labels.add('reticle', '', `<svg viewBox="0 0 132 132">
        <circle cx="66" cy="66" r="34" class="r1"/><circle cx="66" cy="66" r="46" class="r2"/>
        <path d="M66 6v16M66 110v16M6 66h16M110 66h16" class="r3"/>
        <path d="M18 34V18h16M98 18h16v16M114 98v16H98M34 114H18V98" class="r4"/>
        <circle cx="66" cy="66" r="1.6" class="r5"/></svg>
      <div class="ret-lbl mono"><b>TGT-LOCK · SPIRE-01</b><span>ALT 470 m · PRI A</span></div>`, new THREE.Vector3(0, 470, 0));
    const spireCo = labels.add('callout', 'spire-co', `<div class="co-ic">${ic('local')}</div><div><b>CENTRAL SPIRE</b><small id="co-spire">-.-- km</small></div><span class="co-id mono">LMK-001</span>`, new THREE.Vector3(0, 560, 0), null, { side: true });
    spireCo.box.onclick = home;
    const routeCo = labels.add('callout', 'route-co', `<div class="co-ic">${ic('car')}</div><div><b id="co-min" class="lv">12 min</b><small id="co-km">4.8 km</small></div><span class="co-id mono">AV-7F3A</span>`, ctx.route.state.mid.clone().setY(60));
    routeCo.box.onclick = () => api.setMode('chase');
    sigCo = labels.add('callout', 'sig-co', `<div class="lamp"><i></i><i></i><i></i></div><div><b id="sgc-t">--</b><small id="sgc-n">SIGNAL</small></div><span class="co-id mono" id="sgc-id">V2I</span>`, new THREE.Vector3(), null);
    sigCo.hide = true;
    features.attach(c, nav.nameAt, () => trafficOf(ctx));
    ctx.pins.pins.forEach((p, i) => {
      const code = 'POI-' + pad(i + 1);
      const a = labels.add('pin', '', `<i></i><b>${p.place.name.toUpperCase()}</b><small>${code} · ${p.place.kind.toUpperCase()}</small><em class="code">${code}</em>`, p.anchor.clone().setY(p.anchor.y + 18), null, { id: p.place.id });
      a.el.style.setProperty('--pc', p.place.color);
      a.box.onmouseenter = () => { a.hover = true; a.el.classList.add('hov'); };
      a.box.onmouseleave = () => { a.hover = false; a.el.classList.remove('hov'); };
      a.box.onclick = () => { pi = PLACES.findIndex((x) => x.id === p.place.id); focus(p.place.id); };
    });
    ctx.craft.crafts.slice(0, 6).forEach((cr, i) => {
      const a = labels.add('craft', '', `<b>UAV-${pad(i * 7 + 3)}</b><span data-alt>ALT ---</span>`, null, () => cr.body.position);
      craftTags.push({ el: a.box.querySelector('[data-alt]'), body: cr.body });
    });
    refreshRects();
    document.fonts?.ready.then(refreshRects);
    showPlace(null);
  }

  let rectT = 0;
  function update(t, dt, { canvas, doThumbs, mode }) {
    if (!ctx) return;
    tNow = t;
    fpsAcc += dt; fpsN++; frameN++;
    const s = ctx.route.state, camera = ctx.camera, page = pages.page;
    if (mode !== curMode && mode) curMode = mode;

    // world labels (obstacle rects re-read every 3 s as a safety net; resize and boot refresh them too)
    rectT += dt;
    if (rectT > 3) { rectT = 0; if (booted) refreshRects(); }
    labels.layout(dt, camera);

    // heading tape (camera azimuth)
    camera.getWorldDirection(DIR);
    headingNow = bearingOf(DIR.x, DIR.z);
    setTf(E.tape, `translateX(${(-(headingNow + 360) * 4).toFixed(1)}px)`);
    txt(E.hdg, pad(headingNow, 3) + '°');
    txt(E['hdg-c'], card(headingNow));

    if (!booted) return;

    // mini car (30 Hz)
    if (car && frameN % 2 === 0 && page !== 'city') car.render(t);

    // thumbnails = live crops of the main framebuffer
    if (doThumbs && page === 'nav') {
      const k = canvas.width / innerWidth;
      const sp = V.copy(placeAnchor).project(camera);
      const onScr = sp.z < 1 && Math.abs(sp.x) < 1 && Math.abs(sp.y) < 1; // anchor behind / off camera: watch the centre instead
      const sx = onScr ? ((sp.x + 1) / 2) * innerWidth : innerWidth / 2, sy = onScr ? ((1 - sp.y) / 2) * innerHeight : innerHeight * 0.55;
      const main = E['thumb-main'].getContext('2d');
      const sz = Math.min(innerWidth, innerHeight) * (curPlace === SPIRE ? 0.42 : 0.3);
      try {
        grab(main, canvas, (sx - sz / 2) * k, (sy - sz / 2) * k, sz * k, sz * k, 232, 232);
        cctv(main, 232, 232, t);
        for (let i = 0; i < 4; i++) {
          const g = E['thumb-' + i].getContext('2d');
          const cx = innerWidth * (0.3 + 0.13 * i + 0.03 * Math.sin(t * 0.2 + i)), cy = innerHeight * (0.42 + 0.08 * Math.cos(t * 0.15 + i * 2));
          grab(g, canvas, (cx - 100) * k, (cy - 47) * k, 200 * k, 94 * k, 212, 100);
          cctv(g, 212, 100, t + i);
        }
      } catch { /* a crop outside the framebuffer throws on some drivers: skip this frame */ }
    }

    // ---- throttled updates
    slow += dt;
    if (slow > 0.2) { slowUpdate(slow, mode); slow = 0; }
    mid += dt;
    if (mid > 0.1) { telemetry(mode, mid); signalHud(features.fast(t, { speed })); mid = 0; }
    sec += dt;
    if (sec > 1) {
      sec = 0;
      nav.update();
      const up = performance.now() / 1000 - t0;
      SUBSYSTEMS.forEach((ss, i) => txt(E['su-' + i], uptime(Math.floor((i === 3 ? 0 : ss.up) + up))));
    }
    logT += dt;
    if (logT > 0.14) { logT = 0; pushLog(); }
    elevT += dt;
    if (elevT > 0.26) { elevT = 0; stepElev(); }
    shiftT += dt;
    if (shiftT > 0.9) { shiftT = 0; shiftBars(); }

    stepTw(dt);
    const p = s.progress;
    setTf(E['nav-fill'], `scaleX(${p.toFixed(4)})`);
    setTf(E['nav-knob'], `translateX(${(p * NAV_TRACK).toFixed(1)}px)`);

    // widgets only draw when their panel is on the current page (traffic: NAV, system: NAV + VEHICLE)
    if (frameN % 3 === 0 && page === 'nav') peakIdx = drawBars(E.bars, bars, t);
    if (frameN % 3 === 2 && page !== 'city') drawWave(E.wave, t);
    if (frameN % 4 === 1) (globe ??= createGlobe(E.globe)).draw(t);
    if (frameN % 2 === 1 && page === 'city') (alti ??= createAlti(E.alti))(camera.position.y, ctx.controls.target.y, vsS);
    features.draw(t, frameN, page);
    heatT += dt;
    if (heatT > 0.25 && page === 'nav') { heatT = 0; drawHeat(t); }

    flickT -= dt;
    if (flickT < 0) {
      flickT = 2.5 + Math.random() * 4;
      const pool = $$('.panel .ph-tab, .panel .big, .tele b, .gauge, .tr-r em, .badge, .pic', root);
      const el = pool[(Math.random() * pool.length) | 0];
      el?.animate([{ opacity: 1 }, { opacity: 0.15, translate: '2px 0' }, { opacity: 1 }, { opacity: 0.4 }, { opacity: 1, translate: '0 0' }], { duration: 200, easing: 'steps(5)' });
    }
    toastT -= dt;
    if (toastT < 0) {
      toastT = 12 + Math.random() * 8;
      // every other alert is real when the sim reports a jam
      const top = trafficOf(ctx)?.hotspots?.reduce((a, b) => (b.value > (a?.value ?? -1) ? b : a), null);
      if (top && top.value > 80 && Math.random() < 0.5) toast(`CONGESTION ${Math.round(top.value)} · ${roadName(top.name) || 'SECTOR D1'}`);
      else toast(ALERTS[(Math.random() * ALERTS.length) | 0]);
    }
  }

  return {
    boot() {
      runBoot({
        root, bootEl, getScale, getCtx: () => ctx,
        onLive: () => { booted = true; setTimeout(refreshRects, 200); },
      });
    },
    booted: () => booted,
    resize,
    setMode(m) {
      if (!labels.on) setTimeout(() => labels.setOn(true), 600);
      const was = curMode;
      curMode = m;
      root.classList.toggle('chase', m === 'chase');
      if (m === 'chase' && was !== 'chase') {
        E['ap-banner'].animate([
          { opacity: 0, letterSpacing: '0.8em', clipPath: 'inset(0 50% 0 50%)' },
          { opacity: 1, letterSpacing: '0.34em', clipPath: 'inset(0 0 0 0)', offset: 0.18 },
          { opacity: 0.4, offset: 0.24 }, { opacity: 1, offset: 0.3 },
          { opacity: 1, letterSpacing: '0.34em', clipPath: 'inset(0 0 0 0)', offset: 0.82 },
          { opacity: 0, letterSpacing: '0.34em', clipPath: 'inset(48% 0 48% 0)' },
        ], { duration: 2600, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
      setTimeout(refreshRects, 900); // panels slide during the mode transition
      setModeBadge(m);
      E['btn-chase'].textContent = m === 'chase' ? 'Release' : 'Control';
      E['btn-chase'].classList.toggle('on', m === 'chase');
    },
    glitch(v = 0.45) {
      kick(v);
      if (v >= 0.4 && booted) root.animate([{ translate: '0 0', opacity: 1 }, { translate: '3px 0', opacity: 0.85 }, { translate: '-2px 1px', opacity: 1 }, { translate: '0 0', opacity: 1 }], { duration: 220, easing: 'steps(4)' });
    },
    glitchLevel(dt) { glitch = Math.max(0, glitch - dt * 1.4); return glitch; },
    attach,
    update(t, dt, o) {
      if (!PERF) return update(t, dt, o);
      const t1 = performance.now();
      update(t, dt, o);
      PERF.push(performance.now() - t1);
      if (PERF.length > 600) PERF.splice(0, PERF.length - 600);
    },
  };
}

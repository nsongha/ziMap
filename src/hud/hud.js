// The gloriously over-engineered heads-up display. Pure DOM + 2D canvas, plus a tiny
// second WebGL renderer for the wireframe car hologram.
import * as THREE from 'three';
import { ic } from './icons.js';
import { PLACES, TRANSIT, FORECAST, ALERTS, TICKER, BOOT_LINES, walker } from './mock.js';
import { project, unproject, RADIUS } from '../util.js';

const $ = (s, r = document) => r.querySelector(s);
const pad = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const YEAR_OFFSET = 99; // welcome to 2125
const hex = (n = 4) => Array.from({ length: n }, () => '0123456789ABCDEF'[(Math.random() * 16) | 0]).join('');

function template() {
  const places = PLACES.slice(0, 6);
  return /* html */ `
  <div class="frame-corners"><i></i><i></i><i></i><i></i></div>

  <header class="topbar panel-in" style="--d:0s">
    <div class="brand">
      <div class="brand-logo">${ic('logo')}</div>
      <div><div class="brand-name">ORBITAL MAP</div><div class="brand-sub">NAVIGATE BEYOND LIMITS</div></div>
    </div>
    <nav class="tabs">
      ${['MAP', 'TRANSIT', 'ANALYTICS', 'INTELLIGENCE', 'SETTINGS'].map((t, i) => `<button class="tab ${i === 0 ? 'on' : ''}">${t}</button>`).join('')}
    </nav>
    <div class="top-right">
      <div class="clock"><div class="clock-time"><span id="clk-hm">--:--</span><small id="clk-s">:--</small></div><div class="clock-date" id="clk-d">---</div></div>
      <div class="moon"></div>
      <div class="top-stats">
        <div><span class="amber">${ic('sun')}</span><b id="top-temp">32°C</b></div>
        <div><span class="green">${ic('battery')}</span><b id="top-batt">78%</b></div>
      </div>
      <div class="sat-ic">${ic('sat')}</div>
    </div>
  </header>

  <div class="heading panel-in" style="--d:.2s"><div class="heading-tape" id="tape"></div><div class="heading-needle"></div><div class="heading-val" id="hdg">000°</div></div>

  <aside class="rail panel panel-in" style="--d:.15s">
    ${[['globe', 'Global'], ['local', 'Local'], ['transit', 'Transit'], ['layers', 'Layers'], ['more', 'More']].map(([i, l], k) => `<button class="rail-btn ${k === 0 ? 'on' : ''}">${ic(i)}<span>${l}</span></button>`).join('')}
  </aside>

  <div class="logstream panel-in" style="--d:.5s" id="log"></div>

  <div class="search panel-in" style="--d:.25s">
    ${ic('search')}<input id="search" placeholder="Search destinations, landmarks, or coordinates..." autocomplete="off" />
    <span class="search-mic">${ic('mic')}</span>
    <div class="search-results" id="search-res"></div>
  </div>
  <button class="scan-btn panel-in" style="--d:.3s" id="btn-home" title="Reset view (H)">${ic('scan')}</button>

  <section class="panel place panel-in" style="--d:.35s">
    <div class="place-top">
      <canvas class="thumb-main" id="thumb-main" width="260" height="260"></canvas>
      <div class="place-info">
        <h2 class="scramble">CENTRAL SPIRE</h2>
        <div class="muted">Metropolitan Landmark</div>
        <div class="row-ic">${ic('arrowNE')}<b id="spire-dist">1.2 km</b></div>
        <div class="row-ic"><span class="amber">${ic('star')}</span><b>4.9</b><span class="muted">(2.8M reviews)</span></div>
        <div class="mini-meta"><span>ALT 980m</span><span>FLOORS 214</span><span>OCC 87%</span></div>
      </div>
    </div>
    <p class="desc">The iconic heart of Neo Saigon, a hub of culture, innovation and unity.</p>
    <div class="actions">
      <button id="act-dir">${ic('directions')}<span>Directions</span></button>
      <button>${ic('save')}<span>Save</span></button>
      <button>${ic('share')}<span>Share</span></button>
      <button>${ic('plus')}<span>More</span></button>
    </div>
    <div class="gallery">${[0, 1, 2, 3].map((i) => `<canvas class="thumb" id="thumb-${i}" width="160" height="110"></canvas>`).join('')}</div>
  </section>

  <section class="panel transit panel-in" style="--d:.45s">
    <div class="ph"><span>LIVE TRANSIT</span><a>VIEW ALL ${ic('chevR')}</a></div>
    <ul class="list" id="transit">
      ${TRANSIT.slice(0, 3).map((t, i) => `<li><span class="badge" style="--bc:${t.color}">${t.code}</span><div><b>${t.name}</b><small>${t.sub}</small></div><em id="tr-${i}">--</em></li>`).join('')}
    </ul>
  </section>

  <section class="panel weather panel-in" style="--d:.55s">
    <div class="ph"><span>WEATHER &amp; AIR QUALITY</span><a class="blink-dot">LIVE</a></div>
    <div class="wx-now">
      <div class="wx-ic amber">${ic('sun')}</div>
      <div><div class="big" id="wx-temp">32°C</div><div class="muted">Partly Cloudy</div></div>
      <div class="aqi"><span class="green">${ic('leaf')}</span><b>AQI <span id="aqi">42</span></b><small class="green">Good</small></div>
    </div>
    <div class="wx-fc">${FORECAST.map((f) => `<div><small>${f.t}</small>${ic(f.icon)}<b>${f.c}°</b></div>`).join('')}</div>
  </section>

  <div class="globe-wrap panel-in" style="--d:.65s"><canvas id="globe" width="360" height="360"></canvas></div>
  <section class="panel elev panel-in" style="--d:.7s">
    <div class="ph"><span>ELEVATION</span><a class="mono" id="elev-hex">0x00</a></div>
    <div class="big" id="elev">+128 m</div>
    <svg viewBox="0 0 300 70" preserveAspectRatio="none" class="elev-svg"><path id="elev-area" fill="url(#eg)"/><path id="elev-line" fill="none" stroke="#3dff9a" stroke-width="1.5"/>
      <defs><linearGradient id="eg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3dff9a" stop-opacity=".45"/><stop offset="1" stop-color="#3dff9a" stop-opacity="0"/></linearGradient></defs></svg>
    <div class="coords mono"><span id="lat">10.7716° N</span><span id="lon">106.7044° E</span></div>
  </section>

  <section class="panel ropt panel-in" style="--d:.4s">
    <div class="ph"><span>ROUTE OPTIMIZATION</span><a>${ic('route')}</a></div>
    ${['Shortest Path', 'Lowest Emission', 'Least Traffic'].map((t) => `<label class="chk on">${ic('check')}<span>${t}</span></label>`).join('')}
    <button class="btn" id="btn-opt">Optimize Route</button>
  </section>

  <section class="panel vehicle panel-in" style="--d:.45s">
    <canvas id="carview" width="420" height="300"></canvas>
    <div class="veh-info">
      <div class="ph"><span>AUTONOMOUS VEHICLE</span></div>
      <div class="status"><i class="dot green-bg"></i><span>Online</span></div>
      <dl>
        <dt>Speed</dt><dd id="v-speed">72 km/h</dd>
        <dt>ETA</dt><dd id="v-eta">12 min</dd>
        <dt>Route</dt><dd id="v-route">4.8 km</dd>
        <dt>Battery</dt><dd id="v-batt">78 %</dd>
      </dl>
      <div class="veh-ctl"><button class="btn" id="btn-chase">Control</button><button class="sq" id="btn-prev">${ic('chevL')}</button><button class="sq" id="btn-next">${ic('chevR')}</button></div>
    </div>
  </section>

  <section class="panel traffic panel-in" style="--d:.55s">
    <div class="ph"><span>LIVE TRAFFIC</span><span>Flow: <b id="flow">87%</b></span></div>
    <canvas id="bars" width="560" height="70"></canvas>
    <div class="ph sub"><small class="mono" id="flow2">Flow 87%</small><a>VIEW DETAILS ${ic('chevR')}</a></div>
    <canvas id="heat" width="560" height="230"></canvas>
  </section>

  <section class="panel nearby panel-in" style="--d:.65s">
    <div class="ph"><span>NEARBY PLACES</span><a>VIEW ALL ${ic('chevR')}</a></div>
    <ul class="list" id="nearby">
      ${places.map((p) => `<li data-id="${p.id}"><span class="pic" style="color:${p.color}">${ic(p.icon)}</span><div><b>${p.name}</b></div><em data-dist>--</em></li>`).join('')}
    </ul>
  </section>

  <section class="navbar panel-in" style="--d:.6s">
    <div class="nav-left">
      <div class="nav-big">${ic('car')}<b id="nav-min">12</b><span>min</span></div>
      <div class="nav-sm">${ic('route')}<b id="nav-km">4.8</b><span>km</span></div>
    </div>
    <div class="nav-right"><small>Arrive at</small><b id="nav-arr">14:39</b></div>
    <div class="nav-track"><div class="nav-fill" id="nav-fill"></div>${Array.from({ length: 9 }, (_, i) => `<i style="left:${i * 12.5}%" class="${i % 4 === 0 ? 'big' : ''}"></i>`).join('')}<div class="nav-knob" id="nav-knob"></div></div>
  </section>

  <section class="panel env panel-in" style="--d:.7s">
    <div class="ph"><span>ENVIRONMENTAL DATA</span></div>
    <div class="env-grid">
      <div><span class="amber">${ic('uv')}</span><small>UV</small><b>High</b></div>
      <div><span>${ic('wind')}</span><small>Wind <span id="wind">12</span>km/h</small><b>NE</b></div>
      <div><small>Humidity</small><b id="hum">68%</b></div>
    </div>
  </section>

  <section class="panel sys panel-in" style="--d:.75s">
    <div class="ph"><span>SYSTEM STATUS</span></div>
    <dl class="sys-list">
      <dt><i class="dot green-bg"></i>GPS</dt><dd class="green" id="s-gps">100%</dd>
      <dt><i class="dot green-bg"></i>Network</dt><dd class="green">Online</dd>
      <dt><i class="dot green-bg"></i>Server Sync</dt><dd class="green">OK</dd>
      <dt><i class="dot cyan-bg"></i>Render</dt><dd class="cyan" id="s-fps">60 fps</dd>
    </dl>
    <canvas id="wave" width="380" height="60"></canvas>
  </section>

  <div class="ticker"><div class="ticker-in" id="ticker"></div></div>
  <div class="toast" id="toast">${ic('warn')}<span id="toast-msg"></span></div>
  <div class="mode-badge" id="mode-badge">ORBIT CAM · DRAG TO ROTATE · [C] CHASE · [H] HOME</div>
  `;
}

export function createHUD() {
  const root = document.getElementById('hud');
  root.innerHTML = template();
  const labels = document.getElementById('labels');
  const bootEl = document.getElementById('boot');

  let api = null, ctx = null;
  let booted = false, glitch = 0, labelsOn = false;
  const now = () => new Date();

  // -------------------------------------------------- scaling to a 1920x1080 design
  function resize() {
    const s = Math.max(0.5, Math.min(innerWidth / 1920, innerHeight / 1080));
    root.style.transform = `scale(${s})`;
    root.style.width = innerWidth / s + 'px';
    root.style.height = innerHeight / s + 'px';
  }
  resize();

  // -------------------------------------------------- boot sequence
  function boot() {
    const pre = $('#boot-log');
    let i = 0;
    const next = () => {
      if (i < BOOT_LINES.length) {
        const st = ctx?.stats;
        const line = BOOT_LINES[i++].replace('{B}', st ? st.buildings.toLocaleString() : '----').replace('{R}', st ? st.roads.toLocaleString() : '----');
        pre.textContent += line + '\n';
        $('#boot-bar').style.width = (i / BOOT_LINES.length) * 100 + '%';
        setTimeout(next, i === BOOT_LINES.length ? 500 : 180 + Math.random() * 220);
      } else if (!ctx) {
        setTimeout(next, 100); // still loading the city
      } else {
        bootEl.classList.add('done');
        booted = true;
        root.classList.add('live');
        setTimeout(() => bootEl.remove(), 1200);
      }
    };
    next();
  }

  // -------------------------------------------------- world-anchored labels
  const anchors = [];
  function addAnchor(cls, html, getPos) {
    const el = document.createElement('div');
    el.className = 'anchor ' + cls;
    el.innerHTML = html;
    labels.appendChild(el);
    anchors.push({ el, getPos });
    return el;
  }

  // -------------------------------------------------- mini car hologram
  let car = null;
  function initCar() {
    const cv = $('#carview');
    const r = new THREE.WebGLRenderer({ canvas: cv, alpha: true, antialias: true });
    r.setPixelRatio(1);
    const sc = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(32, cv.width / cv.height, 0.1, 100);
    cam.position.set(6.5, 3.6, 6.5);
    cam.lookAt(0, 0.4, 0);
    const g = new THREE.Group();
    const mat = new THREE.LineBasicMaterial({ color: 0x5fe0ff, transparent: true, opacity: 0.9 });
    const dim = new THREE.LineBasicMaterial({ color: 0x2a7fff, transparent: true, opacity: 0.35 });
    const add = (geo, m = mat) => { g.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, 15), m)); };
    const body = new THREE.BoxGeometry(4.2, 0.7, 1.9, 6, 1, 3); body.translate(0, 0.6, 0); add(body);
    g.add(new THREE.LineSegments(new THREE.WireframeGeometry(body), dim));
    const cabin = new THREE.CylinderGeometry(0.9, 1.25, 0.7, 4, 1); cabin.rotateY(Math.PI / 4); cabin.scale(1.5, 1, 0.95); cabin.translate(-0.2, 1.3, 0); add(cabin);
    for (const [x, z] of [[1.35, 0.95], [-1.35, 0.95], [1.35, -0.95], [-1.35, -0.95]]) {
      const w = new THREE.CylinderGeometry(0.42, 0.42, 0.3, 14); w.rotateX(Math.PI / 2); w.translate(x, 0.42, z); add(w);
    }
    const spoiler = new THREE.BoxGeometry(0.3, 0.1, 1.9); spoiler.translate(-2.05, 1.15, 0); add(spoiler);
    const grid = new THREE.PolarGridHelper(3.4, 16, 6, 64, 0x1d5fa8, 0x123a66);
    sc.add(g, grid);
    const ring = new THREE.Mesh(new THREE.RingGeometry(3.2, 3.3, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x4fd8ff, transparent: true, opacity: 0.6 }));
    sc.add(ring);
    car = { r, sc, cam, g, ring };
  }

  // -------------------------------------------------- globe (2D canvas, orthographic)
  const CITIES = [[10.77, 106.7], [21.03, 105.85], [35.68, 139.69], [1.35, 103.82], [22.32, 114.17], [37.57, 126.98], [13.75, 100.5], [-6.2, 106.85], [28.61, 77.21], [25.2, 55.27], [51.5, -0.12], [48.85, 2.35], [40.71, -74.0], [34.05, -118.24], [-33.87, 151.21], [-23.55, -46.63], [55.75, 37.62], [30.04, 31.23], [19.43, -99.13], [1.29, 36.82], [14.6, 120.98], [39.9, 116.4], [31.23, 121.47]];
  function drawGlobe(t) {
    const c = $('#globe'), g = c.getContext('2d');
    const W = c.width, R = W * 0.36, cx = W / 2, cy = W / 2;
    g.clearRect(0, 0, W, W);
    const rot = t * 0.15 - 1.85, tilt = 0.35;
    const proj = (lat, lon) => {
      const la = (lat * Math.PI) / 180, lo = (lon * Math.PI) / 180 + rot;
      let x = Math.cos(la) * Math.sin(lo), y = Math.sin(la), z = Math.cos(la) * Math.cos(lo);
      const y2 = y * Math.cos(tilt) - z * Math.sin(tilt), z2 = y * Math.sin(tilt) + z * Math.cos(tilt);
      return [cx + x * R, cy - y2 * R, z2];
    };
    const halo = g.createRadialGradient(cx, cy, R * 0.8, cx, cy, R * 1.35);
    halo.addColorStop(0, 'rgba(60,170,255,0.35)'); halo.addColorStop(1, 'rgba(60,170,255,0)');
    g.fillStyle = halo; g.beginPath(); g.arc(cx, cy, R * 1.35, 0, 7); g.fill();
    const body = g.createRadialGradient(cx - R * 0.3, cy - R * 0.3, R * 0.1, cx, cy, R);
    body.addColorStop(0, '#0d3566'); body.addColorStop(1, '#020a18');
    g.fillStyle = body; g.beginPath(); g.arc(cx, cy, R, 0, 7); g.fill();
    g.lineWidth = 1;
    const path = (pts) => { g.beginPath(); let pen = false; for (const [x, y, z] of pts) { if (z < 0) { pen = false; continue; } pen ? g.lineTo(x, y) : g.moveTo(x, y); pen = true; } g.stroke(); };
    g.strokeStyle = 'rgba(80,190,255,0.28)';
    for (let lat = -60; lat <= 60; lat += 30) path(Array.from({ length: 73 }, (_, i) => proj(lat, i * 5)));
    for (let lon = 0; lon < 360; lon += 20) path(Array.from({ length: 37 }, (_, i) => proj(-90 + i * 5, lon)));
    // land-ish speckle
    for (let la = -60; la <= 70; la += 4) for (let lo = -180; lo < 180; lo += 4) {
      const n = Math.sin(la * 0.11 + lo * 0.05) * Math.cos(lo * 0.07 - la * 0.03) + Math.sin(lo * 0.13) * 0.4;
      if (n < 0.45) continue;
      const [x, y, z] = proj(la, lo);
      if (z > 0) { g.fillStyle = `rgba(120,210,255,${0.15 + z * 0.4})`; g.fillRect(x, y, 1.6, 1.6); }
    }
    // links between cities
    const sg = proj(10.77, 106.7);
    g.strokeStyle = 'rgba(255,90,200,0.55)';
    CITIES.slice(1, 9).forEach(([la, lo], i) => {
      const p = proj(la, lo);
      if (p[2] < 0 || sg[2] < 0) return;
      g.beginPath(); g.moveTo(sg[0], sg[1]);
      g.quadraticCurveTo((sg[0] + p[0]) / 2 + (cx - (sg[0] + p[0]) / 2) * -0.3, (sg[1] + p[1]) / 2 - 30, p[0], p[1]);
      g.setLineDash([3, 4]); g.lineDashOffset = -t * 20 - i * 3; g.stroke(); g.setLineDash([]);
    });
    for (const [la, lo] of CITIES) {
      const [x, y, z] = proj(la, lo);
      if (z < 0) continue;
      g.fillStyle = `rgba(255,200,120,${0.4 + z * 0.6})`; g.beginPath(); g.arc(x, y, 2, 0, 7); g.fill();
    }
    if (sg[2] > 0) {
      const k = (t * 0.8) % 1;
      g.strokeStyle = `rgba(80,220,255,${1 - k})`; g.lineWidth = 2;
      g.beginPath(); g.arc(sg[0], sg[1], 4 + k * 22, 0, 7); g.stroke();
      g.fillStyle = '#7fe8ff'; g.beginPath(); g.arc(sg[0], sg[1], 4, 0, 7); g.fill();
    }
    // orbit + satellite
    g.strokeStyle = 'rgba(120,200,255,0.35)'; g.lineWidth = 1;
    g.beginPath(); g.ellipse(cx, cy, R * 1.25, R * 0.38, -0.4, 0, 7); g.stroke();
    const sa = t * 0.9;
    const sx = cx + Math.cos(sa) * R * 1.25 * Math.cos(-0.4) - Math.sin(sa) * R * 0.38 * Math.sin(-0.4);
    const sy = cy + Math.cos(sa) * R * 1.25 * Math.sin(-0.4) + Math.sin(sa) * R * 0.38 * Math.cos(-0.4);
    g.fillStyle = '#fff'; g.shadowColor = '#4fd8ff'; g.shadowBlur = 12; g.beginPath(); g.arc(sx, sy, 3, 0, 7); g.fill(); g.shadowBlur = 0;
  }

  // -------------------------------------------------- traffic bars + heat map
  const bars = Array.from({ length: 70 }, () => Math.random());
  function drawBars(t) {
    const c = $('#bars'), g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);
    const bw = c.width / bars.length;
    bars.forEach((b, i) => {
      bars[i] = Math.min(1, Math.max(0.08, b + (Math.random() - 0.5) * 0.12));
      const h = bars[i] * c.height * (0.6 + 0.4 * Math.sin(t * 2 + i * 0.3) ** 2);
      g.fillStyle = h / c.height > 0.75 ? '#ffd24a' : h / c.height > 0.45 ? '#3dff9a' : '#1fbf8a';
      g.fillRect(i * bw + 1, c.height - h, bw - 2, h);
    });
  }
  let heatRoads = null;
  function drawHeat(t) {
    const c = $('#heat'), g = c.getContext('2d');
    const W = c.width, H = c.height, sc = (H / (RADIUS * 2)) * 1.6, ox = W / 2, oy = H / 2;
    g.fillStyle = '#030a14'; g.fillRect(0, 0, W, H);
    if (!heatRoads) return;
    g.lineCap = 'round';
    for (const r of heatRoads) {
      const [mx, mz] = r.pts[Math.floor(r.pts.length / 2)];
      const heat = 0.5 + 0.5 * Math.sin(mx * 0.004 + t * 0.7) * Math.cos(mz * 0.005 - t * 0.4) + (r.cls === 0 ? 0.25 : 0);
      g.strokeStyle = heat > 0.85 ? '#ff3b2f' : heat > 0.6 ? '#ff9a1f' : heat > 0.35 ? '#ffe14a' : '#2fe07a';
      g.globalAlpha = r.cls === 0 ? 1 : r.cls === 1 ? 0.85 : 0.55;
      g.lineWidth = r.cls === 0 ? 2.2 : r.cls === 1 ? 1.6 : 1;
      g.beginPath();
      r.pts.forEach(([x, z], i) => (i ? g.lineTo(ox + x * sc, oy + z * sc) : g.moveTo(ox + x * sc, oy + z * sc)));
      g.stroke();
    }
    g.globalAlpha = 1;
    // camera frustum wedge
    const cam = ctx.camera, tg = ctx.controls.target;
    const cx0 = ox + cam.position.x * sc, cz0 = oy + cam.position.z * sc;
    const ang = Math.atan2(tg.z - cam.position.z, tg.x - cam.position.x);
    const wg = g.createRadialGradient(cx0, cz0, 0, cx0, cz0, 140);
    wg.addColorStop(0, 'rgba(80,200,255,.35)'); wg.addColorStop(1, 'rgba(80,200,255,0)');
    g.fillStyle = wg; g.beginPath(); g.moveTo(cx0, cz0); g.arc(cx0, cz0, 140, ang - 0.38, ang + 0.38); g.closePath(); g.fill();
    // route + vehicle
    const s = ctx.route.state;
    g.strokeStyle = '#4fd8ff'; g.lineWidth = 2.5; g.shadowColor = '#4fd8ff'; g.shadowBlur = 8;
    g.beginPath();
    ctx.routePts.forEach((p, i) => (i ? g.lineTo(ox + p.x * sc, oy + p.z * sc) : g.moveTo(ox + p.x * sc, oy + p.z * sc)));
    g.stroke();
    g.fillStyle = '#fff'; g.beginPath(); g.arc(ox + s.pos.x * sc, oy + s.pos.z * sc, 3.5, 0, 7); g.fill();
    g.shadowBlur = 0;
    // grid + crosshair
    g.strokeStyle = 'rgba(79,216,255,.12)'; g.lineWidth = 1;
    for (let x = 0; x < W; x += 28) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
    for (let y = 0; y < H; y += 28) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
    g.fillStyle = 'rgba(207,239,255,.7)'; g.font = '11px JetBrains Mono, monospace';
    g.fillText(`SECTOR D1 · ${(t * 13.37).toFixed(0).padStart(5, '0')}`, 8, H - 8);
  }

  // -------------------------------------------------- oscilloscope
  function drawWave(t) {
    const c = $('#wave'), g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);
    for (let k = 0; k < 2; k++) {
      g.strokeStyle = k ? 'rgba(79,216,255,.5)' : '#3dff9a';
      g.lineWidth = k ? 1 : 1.5;
      g.beginPath();
      for (let x = 0; x < c.width; x += 2) {
        const y = c.height / 2 + Math.sin(x * 0.05 + t * (6 + k * 3)) * 10 * Math.sin(x * 0.011 + t) + Math.sin(x * 0.23 - t * 9) * 4 * (k ? 0.5 : 1) + (Math.random() - 0.5) * 3;
        x ? g.lineTo(x, y) : g.moveTo(x, y);
      }
      g.stroke();
    }
  }

  // -------------------------------------------------- elevation profile
  const elevPts = Array.from({ length: 60 }, (_, i) => 35 + Math.sin(i * 0.2) * 12 + Math.random() * 6);
  function drawElev() {
    elevPts.shift();
    const last = elevPts[elevPts.length - 1];
    elevPts.push(Math.min(64, Math.max(8, last + (Math.random() - 0.5) * 7)));
    const pts = elevPts.map((v, i) => `${(i / (elevPts.length - 1)) * 300},${70 - v}`);
    $('#elev-line').setAttribute('d', 'M' + pts.join('L'));
    $('#elev-area').setAttribute('d', 'M0,70L' + pts.join('L') + 'L300,70Z');
    $('#elev').textContent = `+${Math.round(90 + elevPts[elevPts.length - 1])} m`;
    $('#elev-hex').textContent = '0x' + hex(4);
  }

  // -------------------------------------------------- log stream
  const LOG_VERBS = ['PKT', 'SYNC', 'ACK', 'TRI', 'HASH', 'LIDAR', 'V2X', 'UAV', 'GRID', 'NEURO'];
  function pushLog() {
    const el = $('#log');
    const line = document.createElement('div');
    const v = LOG_VERBS[(Math.random() * LOG_VERBS.length) | 0];
    const ok = Math.random() > 0.08;
    line.innerHTML = `<span class="muted">${hex(4)}</span> ${v} ${hex(6)} <span class="${ok ? 'green' : 'magenta'}">${ok ? 'OK' : 'RETRY'}</span>`;
    el.appendChild(line);
    while (el.children.length > 16) el.firstChild.remove();
  }

  // -------------------------------------------------- text scramble effect
  const GLY = '!<>-_\\/[]{}—=+*^?#ABCDEF0123456789';
  function scramble(el, text, dur = 700) {
    const t0 = performance.now();
    const tick = () => {
      const k = Math.min(1, (performance.now() - t0) / dur);
      el.textContent = text.split('').map((ch, i) => (i / text.length < k || ch === ' ' ? ch : GLY[(Math.random() * GLY.length) | 0])).join('');
      if (k < 1) requestAnimationFrame(tick);
    };
    tick();
  }

  // -------------------------------------------------- toast
  let toastT = 8;
  function toast(msg) {
    const el = $('#toast');
    scramble($('#toast-msg'), msg, 900);
    el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
    glitch = Math.max(glitch, 0.35);
  }

  // -------------------------------------------------- heading tape
  function buildTape() {
    const el = $('#tape');
    let html = '';
    for (let k = -1; k <= 2; k++) for (let d = 0; d < 360; d += 5) {
      const deg = d, x = (k * 360 + d) * 4;
      const lab = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[deg] ?? (deg % 30 === 0 ? deg : '');
      html += `<i style="left:${x}px" class="${deg % 30 === 0 ? 'maj' : ''}">${lab !== '' ? `<b>${lab}</b>` : ''}</i>`;
    }
    el.innerHTML = html;
  }
  buildTape();

  // -------------------------------------------------- ticker
  $('#ticker').innerHTML = [...TICKER, ...TICKER].map((t) => `<span>◆ ${t}</span>`).join('');

  // -------------------------------------------------- live values
  const speedW = walker(64, 38, 88, 1.2), tempW = walker(32, 31, 33.5, 0.05), aqiW = walker(42, 34, 55, 0.6), humW = walker(68, 60, 75, 0.3), windW = walker(12, 6, 22, 0.4);
  const transitEta = TRANSIT.map((t) => t.eta);
  let slow = 0, frameN = 0, heatT = 0, fpsAcc = 0, fpsN = 0, battery = 78.4, speed = 64;

  return {
    boot,
    booted: () => booted,
    resize,
    setMode(m) {
      if (!labelsOn) setTimeout(() => (labelsOn = true), 600);
      $('#mode-badge').textContent = m === 'chase' ? 'CHASE CAM · AUTOPILOT ENGAGED · [C] RELEASE · [H] HOME' : 'ORBIT CAM · DRAG TO ROTATE · SCROLL TO ZOOM · [C] CHASE · [H] HOME';
      $('#btn-chase').textContent = m === 'chase' ? 'Release' : 'Control';
      $('#btn-chase').classList.toggle('on', m === 'chase');
    },
    glitch(v = 0.45) { glitch = Math.max(glitch, v); },
    glitchLevel(dt) { glitch = Math.max(0, glitch - dt * 1.4); return glitch; },

    attach(a, c) {
      api = a; ctx = c;
      ctx.routePts = c.route.curve.getSpacedPoints(160);
      initCar();
      // interactions
      $('#btn-chase').onclick = () => api.setMode(document.querySelector('#btn-chase.on') ? 'orbit' : 'chase');
      $('#btn-home').onclick = () => api.home();
      $('#btn-opt').onclick = () => { api.optimize(); scramble($('#btn-opt'), 'Optimizing...', 500); setTimeout(() => scramble($('#btn-opt'), 'Optimize Route', 600), 1600); toast('ROUTE RECALCULATED · 3 QUANTUM PATHS EVALUATED'); };
      $('#act-dir').onclick = () => api.setMode('chase');
      document.querySelectorAll('.chk').forEach((el) => (el.onclick = () => el.classList.toggle('on')));
      document.querySelectorAll('.tab').forEach((el) => (el.onclick = () => { document.querySelectorAll('.tab').forEach((x) => x.classList.remove('on')); el.classList.add('on'); toast(`MODULE ${el.textContent} · ACCESS LEVEL INSUFFICIENT · SHOWING MAP`); }));
      document.querySelectorAll('.rail-btn').forEach((el) => (el.onclick = () => { document.querySelectorAll('.rail-btn').forEach((x) => x.classList.remove('on')); el.classList.add('on'); }));
      document.querySelectorAll('#nearby li').forEach((li) => (li.onclick = () => api.focusPlace(li.dataset.id)));
      let pi = 0;
      $('#btn-next').onclick = () => api.focusPlace(PLACES[(pi = (pi + 1) % PLACES.length)].id);
      $('#btn-prev').onclick = () => api.focusPlace(PLACES[(pi = (pi + PLACES.length - 1) % PLACES.length)].id);
      addEventListener('keydown', (e) => {
        if (e.target.tagName === 'INPUT') return;
        if (e.key === 'c' || e.key === 'C') $('#btn-chase').click();
        if (e.key === 'h' || e.key === 'H') api.home();
      });
      // search
      const inp = $('#search'), res = $('#search-res');
      inp.oninput = () => {
        const q = inp.value.trim().toLowerCase();
        const hits = q ? PLACES.filter((p) => (p.name + ' ' + p.kind).toLowerCase().includes(q)) : [];
        res.innerHTML = hits.map((p) => `<div data-id="${p.id}"><span style="color:${p.color}">${ic(p.icon)}</span><b>${p.name}</b><small>${p.kind}</small></div>`).join('');
        res.querySelectorAll('div').forEach((d) => (d.onmousedown = () => { api.focusPlace(d.dataset.id); inp.value = ''; res.innerHTML = ''; }));
      };
      inp.onkeydown = (e) => { if (e.key === 'Enter') res.querySelector('div')?.onmousedown(); };
      inp.onblur = () => setTimeout(() => (res.innerHTML = ''), 150);

      // heat map uses the real road network
      heatRoads = c.roads.filter((r) => r.cls <= 3 && r.pts.some(([x, z]) => Math.hypot(x, z) < RADIUS));

      // anchors
      addAnchor('reticle', `<svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="34" class="r1"/><circle cx="60" cy="60" r="46" class="r2"/><path d="M60 4v18M60 98v18M4 60h18M98 60h18" class="r3"/></svg>`, () => new THREE.Vector3(0, 470, 0));
      const spireTag = addAnchor('callout', `<div class="co-ic">${ic('local')}</div><div><b>CENTRAL SPIRE</b><small id="co-spire">1.2 km ↗</small></div>`, () => new THREE.Vector3(120, 640, 0));
      spireTag.classList.add('right');
      addAnchor('callout route-co', `<div class="co-ic">${ic('car')}</div><div><b id="co-min">12 min</b><small id="co-km">4.8 km</small></div>`, () => ctx.route.state.mid.clone().setY(60));
      for (const p of ctx.pins.pins) addAnchor('pin-tag', `<i style="background:${p.place.color}"></i><b>${p.place.name.toUpperCase()}</b><small>${p.place.kind}</small>`, () => p.anchor.clone().setY(p.anchor.y + 18));
      ctx.craft.crafts.slice(0, 6).forEach((c, i) => addAnchor('craft-tag', `UAV-${pad(i * 7 + 3)} <span data-alt>ALT ---</span>`, () => c.body.position));
      setInterval(pushLog, 140);
      setInterval(drawElev, 260);
    },

    update(t, dt, { canvas, doThumbs, mode }) {
      if (!ctx) return;
      fpsAcc += dt; fpsN++;
      const s = ctx.route.state;
      const camera = ctx.camera;

      // projected labels
      const v = new THREE.Vector3();
      for (const a of anchors) {
        v.copy(a.getPos()).project(camera);
        const on = v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1 && labelsOn;
        a.el.style.opacity = on ? '' : '0';
        if (on) a.el.style.transform = `translate(${((v.x + 1) / 2) * innerWidth}px, ${((1 - v.y) / 2) * innerHeight}px)`;
      }

      // heading tape (camera azimuth)
      const dir = new THREE.Vector3();
      camera.getWorldDirection(dir);
      const hdg = (Math.atan2(dir.x, -dir.z) * 180) / Math.PI;
      const h360 = (hdg + 360) % 360;
      $('#tape').style.transform = `translateX(${-(h360 + 360) * 4}px)`;
      $('#hdg').textContent = pad(h360, 3) + '°';

      // mini car
      if (car) {
        car.g.rotation.y = t * 0.6;
        car.ring.scale.setScalar(1 + ((t * 0.7) % 1) * 0.2);
        car.r.render(car.sc, car.cam);
      }

      // thumbnails = live crops of the main framebuffer
      if (doThumbs && booted) {
        const k = canvas.width / innerWidth;
        const sp = new THREE.Vector3(0, 380, 0).project(camera);
        const sx = ((sp.x + 1) / 2) * innerWidth, sy = ((1 - sp.y) / 2) * innerHeight;
        const main = $('#thumb-main').getContext('2d');
        const sz = Math.min(innerWidth, innerHeight) * 0.42;
        try {
          main.drawImage(canvas, (sx - sz / 2) * k, (sy - sz / 2) * k, sz * k, sz * k, 0, 0, 260, 260);
          for (let i = 0; i < 4; i++) {
            const c = $('#thumb-' + i).getContext('2d');
            const cx = innerWidth * (0.3 + 0.13 * i + 0.03 * Math.sin(t * 0.2 + i)), cy = innerHeight * (0.42 + 0.08 * Math.cos(t * 0.15 + i * 2));
            c.drawImage(canvas, (cx - 90) * k, (cy - 62) * k, 180 * k, 124 * k, 0, 0, 160, 110);
          }
        } catch { /* ignore */ }
      }

      // ---- throttled text updates (5 Hz)
      slow += dt;
      if (slow > 0.2) {
        slow = 0;
        const d = now();
        const yr = d.getFullYear() + YEAR_OFFSET;
        $('#clk-hm').textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
        $('#clk-s').textContent = ':' + pad(d.getSeconds());
        $('#clk-d').textContent = `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}, ${yr}`;
        speed = mode === 'chase' ? speedW() : speedW();
        battery = Math.max(12, battery - 0.002);
        const remain = s.length * (1 - s.progress);
        const mins = Math.max(1, Math.round((remain / 1000 / Math.max(speed, 10)) * 60 * 6)); // 6x: traffic is terrible in 2125 too
        const arr = new Date(d.getTime() + mins * 60000);
        $('#v-speed').textContent = speed.toFixed(0) + ' km/h';
        $('#v-eta').textContent = mins + ' min';
        $('#v-route').textContent = (remain / 1000).toFixed(1) + ' km';
        $('#v-batt').textContent = battery.toFixed(1) + ' %';
        $('#nav-min').textContent = mins;
        $('#nav-km').textContent = (remain / 1000).toFixed(1);
        $('#nav-arr').textContent = `${pad(arr.getHours())}:${pad(arr.getMinutes())}`;
        const coMin = $('#co-min'); if (coMin) coMin.textContent = mins + ' min';
        const coKm = $('#co-km'); if (coKm) coKm.textContent = (remain / 1000).toFixed(1) + ' km';
        const sd = Math.hypot(s.pos.x, s.pos.z) / 1000;
        $('#spire-dist').textContent = sd.toFixed(2) + ' km';
        const cs = $('#co-spire'); if (cs) cs.textContent = sd.toFixed(2) + ' km ↗';
        const temp = tempW();
        $('#wx-temp').textContent = temp.toFixed(1) + '°C';
        $('#top-temp').textContent = temp.toFixed(0) + '°C';
        $('#top-batt').textContent = battery.toFixed(0) + '%';
        $('#aqi').textContent = aqiW().toFixed(0);
        $('#hum').textContent = humW().toFixed(0) + '%';
        $('#wind').textContent = windW().toFixed(0);
        const flow = 70 + Math.round(bars.reduce((a, b) => a + b, 0) / bars.length * 30);
        $('#flow').textContent = flow + '%';
        $('#flow2').textContent = `Flow ${flow}% · ${(1200 + flow * 13).toLocaleString()} veh/h`;
        $('#s-fps').textContent = Math.round(fpsN / fpsAcc) + ' fps';
        fpsAcc = 0; fpsN = 0;
        $('#s-gps').textContent = (99 + Math.random()).toFixed(1) + '%';
        // camera target -> lat/lon
        const [la, lo] = unproject(ctx.controls.target.x, ctx.controls.target.z);
        $('#lat').textContent = la.toFixed(4) + '° N';
        $('#lon').textContent = lo.toFixed(4) + '° E';
        // transit countdowns
        transitEta.forEach((e, i) => {
          transitEta[i] = e - 0.2 <= 0 ? TRANSIT[i].eta : e - 0.2;
          const el = document.getElementById('tr-' + i);
          if (el) el.textContent = transitEta[i] < 60 ? 'Arriving now' : `Arriving in ${Math.floor(transitEta[i] / 60)} min`;
          if (el) el.classList.toggle('hot', transitEta[i] < 60);
        });
        // nearby distances from the vehicle, live
        document.querySelectorAll('#nearby li').forEach((li) => {
          const p = PLACES.find((x) => x.id === li.dataset.id);
          const [x, z] = project(p.lat, p.lon);
          li.querySelector('[data-dist]').textContent = (Math.hypot(x - s.pos.x, z - s.pos.z) / 1000).toFixed(1) + ' km';
        });
        document.querySelectorAll('.craft-tag [data-alt]').forEach((el, i) => (el.textContent = 'ALT ' + Math.round(ctx.craft.crafts[i].body.position.y) + 'm'));
      }
      $('#nav-fill').style.width = s.progress * 100 + '%';
      $('#nav-knob').style.left = s.progress * 100 + '%';

      drawBars(t);
      drawWave(t);
      frameN++;
      if (frameN % 2 === 0) drawGlobe(t);
      heatT += dt;
      if (heatT > 0.25) { heatT = 0; drawHeat(t); }

      toastT -= dt;
      if (toastT < 0 && booted) { toastT = 12 + Math.random() * 8; toast(ALERTS[(Math.random() * ALERTS.length) | 0]); }
    },
  };
}

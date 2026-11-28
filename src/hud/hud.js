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
import * as THREE from 'three';
import { ic } from './icons.js';
import { PLACES, SPIRE, TRANSIT, FORECAST, ALERTS, TICKER, BOOT_LINES, SUBSYSTEMS, ROUTE_OPTS, walker } from './mock.js';
import { project, unproject, RADIUS } from '../util.js';
import { FEATURE_HTML, createFeatures } from './features.js';
import { trafficOf, trafficStats } from './trafficLink.js';
import { createCarHolo } from './widgets/carHolo.js';
import { createGlobe } from './widgets/globe.js';
import { createHeat } from './widgets/heat.js';
import { drawBars as drawBarsW, drawWave as drawWaveW, drawElev as drawElevW, sparkline, wxCurveSVG } from './widgets/charts.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const pad = (n, w = 2) => String(Math.floor(Math.abs(n))).padStart(w, '0');
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const YEAR_OFFSET = 99; // welcome to 2125
const hex = (n = 4) => Array.from({ length: n }, () => '0123456789ABCDEF'[(Math.random() * 16) | 0]).join('');
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const wrap360 = (a) => ((a % 360) + 360) % 360;
const wrap180 = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
/** compass bearing (0 = north = -z, 90 = east = +x) */
const bearingOf = (dx, dz) => wrap360((Math.atan2(dx, -dz) * 180) / Math.PI);
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const card = (deg) => COMPASS[Math.round(wrap360(deg) / 22.5) % 16];
const signed = (v, w = 4, d = 0) => (v < 0 ? '-' : '+') + Math.abs(v).toFixed(d).padStart(w + (d ? d + 1 : 0), '0');
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const hms = (d) => `${hhmm(d)}:${pad(d.getSeconds())}`;
const thousands = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); // toLocaleString is slow per frame
/** OSM names are Vietnamese; the HUD speaks plain upper-case ASCII */
const roadName = (s) => (s || '').replace(/^Hẻm\b/i, 'Alley').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toUpperCase();
const uptime = (s) => `${Math.floor(s / 86400)}d ${pad((s / 3600) % 24)}:${pad((s / 60) % 60)}:${pad(s % 60)}`;

// ---------------------------------------------------------------- template helpers
const SYNC = '<span class="sync"><i></i><i></i><i></i><i></i></span>';
const ph = (title, id, right = '') => `<header class="ph"><span class="ph-tab"><i class="led"></i><h3>${title}</h3></span><span class="pid">${id}</span><span class="ph-line"></span><span class="ph-r">${right}</span></header>`;
// 270° arc gauge on a 56x56 box (paths start bottom-left and sweep clockwise)
const arc = (r) => { const k = r * Math.SQRT1_2; return `M${(28 - k).toFixed(2)} ${(28 + k).toFixed(2)}A${r} ${r} 0 1 1 ${(28 + k).toFixed(2)} ${(28 + k).toFixed(2)}`; };
const gauge = (id, label, unit) => `<div class="gauge"><svg viewBox="0 0 56 56">
    <path class="g-tick" d="${arc(26)}"/><path class="g-bg" d="${arc(21)}"/><path class="g-val" id="g-${id}" d="${arc(21)}" pathLength="100"/>
  </svg><div class="g-mid"><b id="gv-${id}">--</b><u>${unit}</u></div><small>${label}</small></div>`;
const seg = (id, n, cls = '') => `<span class="seg ${cls}" id="${id}" style="width:${n * 6 - 2}px" data-n="${n}"><b></b></span>`;
const gbar = (id, cls = '') => `<span class="gbar ${cls}"><i id="${id}"></i></span>`;

// topbar tabs double as the HUD page switcher (keys 1/2/3 or Tab); the last two are locked
const TABS = [['NAV', 'nav'], ['CITY', 'city'], ['VEHICLE', 'veh'], ['INTEL', ''], ['SETTINGS', '']];
const PAGES = ['nav', 'city', 'veh'];
const PAGE_NAMES = { nav: 'NAVIGATION', city: 'CITY INTEL', veh: 'VEHICLE SYSTEMS' };
const RAIL = [['globe', 'Global'], ['local', 'Local'], ['transit', 'Transit'], ['layers', 'Layers'], ['more', 'More']];
const MODE_NAMES = { intro: 'INTRO · DESCENT', orbit: 'ORBIT · FREE', chase: 'CHASE · LOCKED' };
const NAV_TRACK = 432; // px, must match .nav-track width in hud.css
const WX_W = 442, WX_H = 56;

function wxCurve() {
  return wxCurveSVG(FORECAST, WX_W, WX_H, ic, pad);
}

function template() {
  const places = PLACES.slice(0, 6);
  const F = FEATURE_HTML();
  return /* html */ `
  <div class="lb top"></div><div class="lb bot"></div>
  <div class="sweep"></div>
  <div class="frame-corners"><i></i><i></i><i></i><i></i></div>
  <div class="edge-ruler l"></div><div class="edge-ruler r"></div>

  <header class="topbar panel-in" style="--d:0s">
    <div class="brand">
      <div class="brand-logo">${ic('logo')}</div>
      <div><div class="brand-name">ZI<span>MAP</span></div><div class="brand-sub">NAVIGATE BEYOND LIMITS <em>v9.4.1</em></div></div>
    </div>
    <nav class="tabs">${TABS.map(([t, pg], i) => `<button class="tab ${i === 0 ? 'on' : ''} ${pg ? '' : 'lock'}" data-page="${pg}"><kbd>${i + 1}</kbd>${t}</button>`).join('')}</nav>
    <div class="top-right">
      <div class="tb-block"><small>SECTOR</small><b>D1·07</b><span class="mono" id="tb-grid">48P XS 0627 9142</span></div>
      <div class="clock">
        <div class="clock-time"><span id="clk-hm" class="flip lv">--:--</span><small id="clk-s">:--</small></div>
        <div class="clock-date mono"><span id="clk-d">---</span><span class="tz">UTC+07</span></div>
      </div>
      <div class="moon-wrap"><div class="moon"></div><div class="tb-block"><small>LUNA</small><b>68<u>%</u></b><span class="mono">WAXING</span></div></div>
      <div class="top-stats">
        <div><span class="amber">${ic('sun')}</span><b id="top-temp">32°</b><small>EXT</small></div>
        <div><span class="green">${ic('battery')}</span><b id="top-batt">78%</b><small>PWR</small></div>
      </div>
      <div class="sat"><span class="sat-ic">${ic('sat')}</span><div class="tb-block"><small>ORB-7 LINK</small><span class="sig"><i></i><i></i><i></i><i></i><i></i></span><span class="mono" id="sat-lat">12 ms</span></div></div>
    </div>
  </header>

  <div class="heading panel-in" style="--d:.2s">
    <div class="heading-win"><div class="heading-tape" id="tape"></div></div>
    <div class="heading-needle"></div>
    <div class="heading-val"><small>HDG</small><b id="hdg">000°</b><small id="hdg-c">N</small></div>
  </div>

  <aside class="rail panel panel-in" style="--d:.15s">
    ${RAIL.map(([i, l], k) => `<button class="rail-btn ${k === 0 ? 'on' : ''}">${ic(i)}<span>${l}</span><small>F${k + 1}</small></button>`).join('')}
    <div class="rail-foot"><small>ZOOM</small><b id="rail-z">1.0×</b></div>
  </aside>

  <div class="search panel-in" style="--d:.25s">
    ${ic('search')}<i class="cur"></i><input id="search" placeholder="Search places, landmarks, coordinates" autocomplete="off" spellcheck="false" />
    <kbd>/</kbd><span class="search-mic">${ic('mic')}</span>
    <div class="search-results" id="search-res"></div>
  </div>
  <button class="scan-btn panel-in" style="--d:.3s" id="btn-home" title="Reset view (H)">${ic('scan')}</button>

  <div class="col col-l">
    <section class="panel t1 place panel-in" data-pg="nav" style="--d:.35s" data-sn="PLC-0001 · 7F3A">
      ${ph('PLACE INTEL', 'LMK·001', `${SYNC}<span class="tag live">LIVE</span>`)}
      <div class="place-top">
        <div class="thumb-wrap"><canvas class="thumb-main" id="thumb-main" width="232" height="232"></canvas>
          <span class="xh"></span><span class="cam-l mono"><i class="rec"></i>CAM-00</span><span class="cam-t mono ts">--:--:--</span></div>
        <div class="place-info">
          <h2><span id="pl-name">CENTRAL SPIRE</span><i class="cur"></i></h2>
          <div class="pl-tags"><span class="tag" id="pl-kind">METROPOLITAN LANDMARK</span><span class="tag dim" id="pl-cls">CLASS-S</span></div>
          <dl class="kv">
            <dt>DIST</dt><dd><b class="hi" id="pl-dist">-.--</b><u>km</u><span class="arr" id="pl-arr">${ic('bearing')}</span><span class="mono dim" id="pl-brg">000° N</span></dd>
            <dt>RATING</dt><dd><span class="amber star">${ic('star')}</span><b class="hi" id="pl-rate">4.9</b><span class="mono dim" id="pl-rev">2.8M REV</span></dd>
            <dt>STATUS</dt><dd><i class="led sm"></i><span id="pl-status">OPEN · 24/7</span></dd>
            <dt>COORD</dt><dd class="mono dim" id="pl-coord">10.7716 N · 106.7044 E</dd>
          </dl>
        </div>
      </div>
      <div class="pl-meta">
        <div><small>ALT</small><span><b id="pl-alt">980</b><u>m</u></span></div>
        <div><small>FLOORS</small><span><b id="pl-floors">214</b></span></div>
        <div><small>OCCUPANCY</small><span><b id="pl-occ">87</b><u>%</u></span>${seg('pl-occ-seg', 12)}</div>
        <div><small>FOOTFALL/H</small><span><b id="pl-foot">12,402</b></span><svg class="spark" viewBox="0 0 80 12" preserveAspectRatio="none"><path id="pl-spark"/></svg></div>
      </div>
      <p class="desc" id="pl-desc">${SPIRE.desc}</p>
      <div class="actions">
        <button id="act-dir">${ic('directions')}<span>Directions</span></button>
        <button id="act-save">${ic('save')}<span>Save</span></button>
        <button id="act-share">${ic('share')}<span>Share</span></button>
        <button id="act-more">${ic('plus')}<span>Next</span></button>
      </div>
      <div class="gallery">${[0, 1, 2, 3].map((i) => `<div class="g"><canvas class="thumb" id="thumb-${i}" width="212" height="100"></canvas><span class="mono">CAM-0${i + 1}</span><em class="mono ts">--:--:--</em></div>`).join('')}</div>
    </section>

    <section class="panel t2 transit panel-in" data-pg="nav" style="--d:.45s" data-sn="TRN-04 · 99.98% ON-TIME">
      ${ph('LIVE TRANSIT', 'TRN·04', `${SYNC}<a>VIEW ALL ${ic('chevR')}</a>`)}
      <ul class="tr-list">
        ${TRANSIT.map((t, i) => `<li style="--bc:${t.color}">
          <span class="idx mono">${pad(i + 1)}</span><span class="badge">${t.code}</span>
          <div class="tr-mid">
            <div class="tr-name"><b>${t.name}</b><span class="tag dim">${t.plt}</span><span class="mono dim">LOAD ${t.load}%</span></div>
            <small>${t.sub}</small>
            <div class="tr-bar"><i id="trb-${i}"></i></div>
          </div>
          <div class="tr-r"><em class="mono" id="tr-${i}">--:--</em><small id="tra-${i}">ARR --:--</small></div>
        </li>`).join('')}
      </ul>
    </section>

    <section class="panel t3 weather panel-in" data-pg="nav" style="--d:.55s" data-sn="WX-12 · ENSEMBLE 48">
      ${ph('WEATHER &amp; AIR QUALITY', 'WX·12', `${SYNC}<span class="tag live">LIVE</span>`)}
      <div class="wx-now">
        <div class="wx-ic amber">${ic('sun')}</div>
        <div class="wx-t"><div class="big"><span id="wx-temp" class="lv">32.0</span><u>°C</u></div><small>PARTLY CLOUDY</small></div>
        <dl class="kv sm"><dt>FEELS</dt><dd id="wx-feel">36°</dd><dt>HI / LO</dt><dd>33° / 27°</dd></dl>
        <dl class="kv sm"><dt>DEW</dt><dd>24°</dd><dt>RAIN</dt><dd>72% <span class="dim">@21h</span></dd></dl>
        <div class="aqi"><small>AQI</small><div><b id="aqi" class="green">42</b><span class="green">GOOD</span></div>${seg('aqi-seg', 10, 'green')}</div>
      </div>
      <div class="wx-curve">${wxCurve()}</div>
    </section>
    ${F.aq}${F.grid}${F.river}${F.power}${F.energy}
  </div>

  <div class="logstream panel-in" style="--d:.5s"><div class="log-h mono">◢ PKT <span id="log-rate">7.1</span>k</div><div id="log"></div><i class="cur"></i></div>

  <section class="panel t3 camtel panel-in" style="--d:.8s" data-sn="CAM-00 · RIG A">
    ${ph('CAMERA', 'CAM·00')}
    <div class="ct-body"><div class="ct-horizon"><i id="ct-hz"></i></div>
    <dl class="kv tel">
      <dt>MODE</dt><dd id="ct-mode">INTRO</dd>
      <dt>FOV</dt><dd><b id="ct-fov">42.0</b><u>deg</u></dd>
      <dt>RANGE</dt><dd><b id="ct-rng">0</b><u>m</u></dd>
      <dt>PITCH</dt><dd><b id="ct-pitch">+00.0</b><u>deg</u></dd>
      <dt>AZIMUTH</dt><dd><b id="ct-az">000.0</b><u>deg</u></dd>
      <dt>TARGET</dt><dd class="mono" id="ct-tgt">+0000 +0000</dd>
    </dl></div>
  </section>

  <div class="globe-wrap t3 panel-in" style="--d:.65s"><canvas id="globe" width="320" height="320"></canvas><span class="g-lbl mono">GEO-SYNC · ORB-7</span><span class="g-lbl2 mono">10.77N 106.70E</span></div>
  <section class="panel t3 elev panel-in" style="--d:.7s" data-sn="ELV-03 · DEM 0.5 m">
    ${ph('TERRAIN', 'ELV·03', `<span class="mono dim" id="elev-hex">0x0000</span>`)}
    <div class="elev-row">
      <div class="elev-big"><small>ALT MSL</small><div class="big"><span id="elev">+128</span><u>m</u></div></div>
      <dl class="kv sm"><dt>LAT</dt><dd class="mono" id="lat">10.7716° N</dd><dt>LON</dt><dd class="mono" id="lon">106.7044° E</dd><dt>SLOPE</dt><dd class="mono" id="slope">+0.0%</dd></dl>
    </div>
    <div class="elev-chart">
      <svg viewBox="0 0 466 40" preserveAspectRatio="none"><path id="elev-area"/><path id="elev-line"/></svg>
      <i class="elev-now"></i>
      <div class="ruler"></div>
      <div class="elev-axis mono"><span>-3 km</span><span>-2</span><span>-1</span><span>NOW</span></div>
    </div>
  </section>

  <section class="panel t2 ropt m panel-in" data-pg="nav" style="--d:.4s" data-sn="RTE · QD-3">
    ${ph('ROUTE OPTIMIZER', 'R·03')}
    ${ROUTE_OPTS.map(([t, v]) => `<label class="chk on">${ic('check')}<span>${t}</span><em class="mono">${v}</em></label>`).join('')}
    <div class="ropt-meta mono"><span>SOLVER <b>Q-DIJKSTRA</b></span><span>Δ <b class="green" id="ro-delta">-12%</b></span></div>
    <div class="ropt-go"><button class="btn primary" id="btn-opt">Optimize Route</button></div>
  </section>
  ${F.signal}

  <div class="alti panel-in" data-pg="city" style="--d:.6s">
    <div class="alti-h"><small>ALT</small><span class="mono">CAM·Y</span></div>
    <div class="alti-win"><canvas id="alti" width="128" height="720"></canvas><div class="alti-box"><b id="alt-v" class="lv">0000</b></div></div>
    <div class="alti-f"><small>V/S</small><b class="mono" id="alt-vs">+000</b></div>
  </div>

  <div class="col col-r">
    <section class="panel t2 vehicle m panel-in" data-pg="nav veh" style="--d:.45s" data-sn="AV-7F3A · SAE L5">
      ${ph('AUTONOMOUS VEHICLE', 'AV·7F3A', `${SYNC}<span class="tag live" id="v-state">ONLINE</span>`)}
      <div class="veh-body">
        <div class="carview-wrap"><canvas id="carview" width="380" height="300"></canvas>
          <span class="tire tl mono">FL <b>2.4</b></span><span class="tire tr mono">FR <b>2.4</b></span>
          <span class="tire bl mono">RL <b>2.3</b></span><span class="tire br mono">RR <b>2.4</b></span>
          <span class="cv-lbl mono">HOLO · ISO-3</span>
        </div>
        <div class="veh-info">
          <div class="status"><i class="led"></i><span>AUTOPILOT</span><b>L5</b><span class="mono dim">VIN 7F3A-09</span></div>
          <ul class="tele">
            <li><small>SPEED</small><b id="v-speed" class="lv">72</b><u>km/h</u>${gbar('vg-speed')}</li>
            <li><small>ETA</small><b id="v-eta">12</b><u>min</u>${gbar('vg-eta')}</li>
            <li><small>ROUTE</small><b id="v-route">4.8</b><u>km</u>${gbar('vg-route')}</li>
            <li><small>BATTERY</small><b id="v-batt">78.4</b><u>%</u>${seg('vg-batt', 10, 'green')}</li>
            <li><small>MOTOR</small><b id="v-motor">61</b><u>°C</u>${gbar('vg-motor', 'warm')}</li>
            <li><small>LIDAR</small><b id="v-lidar">99.2</b><u>%</u>${gbar('vg-lidar', 'ok')}</li>
          </ul>
          <div class="veh-ctl"><button class="btn primary" id="btn-chase">Control</button><button class="sq" id="btn-prev">${ic('chevL')}</button><button class="sq" id="btn-next">${ic('chevR')}</button></div>
        </div>
      </div>
    </section>

    <section class="panel t2 traffic m panel-in" data-pg="nav" style="--d:.55s" data-sn="TRF-09 · NEURAL v9.2">
      ${ph('LIVE TRAFFIC', 'TRF·09', `${SYNC}<a>DETAILS ${ic('chevR')}</a>`)}
      <div class="tf-stats">
        <div><small>FLOW</small><span><b id="flow" class="lv">87</b><u>%</u></span></div>
        <div><small>VOLUME</small><span><b id="tf-vol">2,331</b><u>veh/h</u></span></div>
        <div><small>AVG SPEED</small><span><b id="tf-spd">34</b><u>km/h</u></span></div>
        <div><small>INCIDENTS</small><span><b id="tf-inc" class="amber">2</b><u>open</u></span></div>
      </div>
      <canvas id="bars" width="824" height="116"></canvas>
      <div class="legend mono"><span><i style="--lc:#1d7a5c"></i>LOW</span><span><i style="--lc:#2fcf8a"></i>MED</span><span><i style="--lc:#e8c046"></i>HIGH</span><span class="pk">▲ PEAK <b id="tf-peak">--:--</b></span><span class="dim">5 MIN BINS</span></div>
      <div class="heat-wrap"><canvas id="heat" width="824" height="216"></canvas></div>
    </section>

    <section class="panel t2 nearby m panel-in" data-pg="nav" style="--d:.65s" data-sn="POI-SCAN · R 2.0 km">
      ${ph('NEARBY PLACES', 'POI·06', `${SYNC}<a>VIEW ALL ${ic('chevR')}</a>`)}
      <ul class="nb-list" id="nearby">
        ${places.map((p, i) => `<li data-id="${p.id}" style="--pc:${p.color}">
          <span class="idx mono">${pad(i + 1)}</span><span class="pic">${ic(p.icon)}</span>
          <div class="nb-mid"><b>${p.name}</b><span><span class="tag">${p.tag}</span><small class="mono">POI-0${i + 1} · ${p.kind}</small></span></div>
          <span class="nb-brg"><span class="arr">${ic('bearing')}</span><small class="mono">---</small></span>
          <em><b data-dist>-.-</b><u>km</u></em>
        </li>`).join('')}
      </ul>
    </section>
    ${F.chassis}${F.radar}${F.rf}${F.spire}${F.roadnet}
  </div>

  <section class="navbar t1 panel-in" style="--d:.6s">
    <svg class="nav-frame" viewBox="0 0 560 132" preserveAspectRatio="none"><path d="M44.5 .5H515.5L559.5 131.5H.5Z"/></svg>
    <div class="nav-hold"><span class="t-ic">${ic('warn')}</span>HOLD · RED PHASE <b id="hold-t">00:00</b></div>
    <div class="nav-turn">
      <div class="turn-ic" id="turn-ic">${ic('turnR')}</div>
      <div class="turn-txt"><div><b id="turn-d" class="lv">---</b><u id="turn-u">m</u><span id="turn-act">CALCULATING</span></div><small id="turn-road">ACQUIRING ROUTE</small></div>
      <div class="lanes" id="lanes"></div>
    </div>
    <div class="nav-stats">
      <div class="nav-big">${ic('car')}<b id="nav-min" class="flip lv">12</b><u>min</u></div>
      <div class="nav-sm">${ic('route')}<b id="nav-km">4.8</b><u>km</u></div>
      <div class="nav-via"><small>VIA</small><b id="nav-via">---</b></div>
      <div class="nav-arr"><small>ARRIVE</small><b id="nav-arr" class="flip">--:--</b></div>
    </div>
    <div class="nav-track"><div class="nav-fill" id="nav-fill"></div>${Array.from({ length: 9 }, (_, i) => `<i style="left:${i * 12.5}%" class="${i % 4 === 0 ? 'big' : ''}"></i>`).join('')}<div class="nav-knob" id="nav-knob"></div></div>
    <div class="nav-scale mono"><span>DEP</span><span>25%</span><span>50%</span><span>75%</span><span>DEST</span></div>
  </section>

  <section class="panel t3 env m panel-in" style="--d:.7s" data-sn="ENV-02">
    ${ph('ENVIRONMENT', 'ENV·02')}
    <div class="gauges">${gauge('uv', 'UV INDEX', 'idx')}${gauge('wind', 'WIND', 'km/h')}${gauge('hum', 'HUMIDITY', '%')}</div>
    <div class="env-row mono"><span><span class="arr" id="wind-arr">${ic('bearing')}</span><b id="wind-dir">NE 042°</b></span><span>P <b id="pres">1008</b> hPa</span><span>PM2.5 <b id="pm25">12</b></span></div>
  </section>

  <section class="panel t3 sys m panel-in" data-pg="nav veh" style="--d:.75s" data-sn="ZIMAP OS 9.4.1 · KRN 7.12">
    ${ph('SYSTEM STATUS', 'SYS·00', `${SYNC}<span class="tag live">NOMINAL</span>`)}
    <ul class="sys-list">
      ${SUBSYSTEMS.map((s, i) => `<li><i class="led ${s.led}"></i><span>${s.name}</span><b id="ss-${i}">--</b><span class="up mono">UP <span id="su-${i}">--</span></span>${gbar('sl-' + i)}</li>`).join('')}
    </ul>
    <div class="wave-wrap"><canvas id="wave" width="824" height="52"></canvas><span class="mono">TELEMETRY BUS · <b id="bus">4.20</b> Gb/s</span></div>
  </section>

  <div class="ticker"><span class="tk-l mono"><i class="led red"></i>ORBITAL FEED</span><div class="tk-win"><div class="ticker-in" id="ticker"></div></div><span class="tk-r mono" id="tk-r">PKT 000000</span></div>
  <div class="toast" id="toast"><span class="t-ic">${ic('warn')}</span><div><small class="mono" id="toast-h">ALERT</small><span id="toast-msg"></span></div></div>
  <div class="mode-badge" id="mode-badge"></div>
  <div class="pg-banner" id="pg-banner"><i></i><div style="display:grid;justify-items:center;gap:6px"><small id="pg-sub">PAGE 01 / 03</small><b id="pg-name">NAVIGATION</b></div><i></i></div>
  <div class="ap-banner" id="ap-banner"><i></i><div><small class="mono">AV-7F3A · SAE L5 · V2X MESH LINKED · LANE KEEP</small><b>AUTOPILOT ENGAGED</b></div><i></i></div>
  <div class="ap-strip mono" id="ap-strip">
    <span>SPD <b id="aps-spd">000</b> km/h</span><span>HDG <b id="aps-hdg">000°</b></span><span>AP <b class="cyan">L5</b></span>
    <span>LANE <b id="aps-lane">2/3</b></span><span>GAP <b id="aps-gap">1.8</b> s</span><span>ETA <b id="aps-eta">--</b> min</span>
  </div>
  `;
}

export function createHUD() {
  const root = document.getElementById('hud');
  root.innerHTML = template();
  root.dataset.page = 'nav';
  const features = createFeatures(root);
  for (const el of root.querySelectorAll('[data-sn]')) el.insertAdjacentHTML('beforeend', `<span class="sn mono">${el.dataset.sn}</span>`);
  const labels = document.getElementById('labels');
  const bootEl = document.getElementById('boot');

  let api = null, ctx = null;
  let booted = false, glitch = 0, labelsOn = false, curMode = 'intro';
  let VW = innerWidth, VH = innerHeight;

  // cached element lookup by id
  const E = new Proxy({}, { get: (o, k) => (o[k] ??= document.getElementById(k)) });
  /** write text only when it changed */
  const txt = (el, s) => { if (el && el._s !== s) { el._s = s; el.textContent = s; } };
  /** change text with a short vertical flip */
  const flip = (el, s) => {
    if (!el || el._s === s) return;
    const first = el._s === undefined;
    el._s = s; el.textContent = s;
    if (!first) el.animate([{ transform: 'translateY(-45%)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' });
  };
  const setTf = (el, s) => { if (el && el._tf !== s) { el._tf = s; el.style.transform = s; } };
  const bar = (el, f) => setTf(el, `scaleX(${clamp(f, 0, 1).toFixed(3)})`);
  const segSet = (el, f) => {
    if (!el) return;
    const n = +el.dataset.n, k = Math.round(clamp(f, 0, 1) * n);
    if (el._k !== k) { el._k = k; el.firstChild.style.clipPath = `inset(0 ${(((n - k) * 6) / (n * 6 - 2)) * 100}% 0 0)`; }
  };
  const gaugeSet = (id, f) => { const el = E['g-' + id]; const s = `${(clamp(f, 0, 1) * 100).toFixed(1)} 100`; if (el && el._s !== s) { el._s = s; el.style.strokeDasharray = s; } };

  // tweened numbers: set a target, the display eases towards it every frame
  const tws = [];
  const tw = (id, fmt, k = 5) => { const o = { el: E[id], fmt, k, v: NaN, t: 0 }; tws.push(o); return o; };
  const to = (o, v) => { o.t = v; if (Number.isNaN(o.v)) o.v = v; };
  const stepTw = (dt) => {
    for (const o of tws) {
      if (Number.isNaN(o.v)) continue;
      const d = o.t - o.v;
      o.v = Math.abs(d) < 1e-3 ? o.t : o.v + d * (1 - Math.exp(-dt * o.k));
      txt(o.el, o.fmt(o.v));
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
  function resize() {
    scale = Math.max(0.5, Math.min(innerWidth / 1920, innerHeight / 1080));
    root.style.transform = `scale(${scale})`;
    root.style.width = innerWidth / scale + 'px';
    root.style.height = innerHeight / scale + 'px';
    VW = innerWidth; VH = innerHeight;
    if (ctx) refreshRects();
  }
  resize();

  // -------------------------------------------------- boot sequence
  const SWEEP_T0 = 1.1, SWEEP_DUR = 1.5;
  function boot() {
    const pre = $('#boot-log'), bar0 = $('#boot-bar'), box = bootEl.querySelector('.boot-box');
    box.insertAdjacentHTML('afterbegin', '<div class="boot-head"><span><i class="led"></i>ZIMAP OS · SECURE BOOT</span><span id="boot-hex">0x00000000</span></div>');
    box.insertAdjacentHTML('beforeend', '<div class="boot-foot"><span id="boot-pct">000%</span><span id="boot-mem">MEM 00000 / 65536 MB</span><span>NODE HCMC-D1 · ORB-7</span></div>');
    bootEl.insertAdjacentHTML('beforeend', '<div class="boot-frame"><i></i><i></i><i></i><i></i></div><div class="boot-scan"></div>');
    const N = BOOT_LINES.length;
    let i = 0;
    const next = () => {
      if (i < N) {
        const st = ctx?.stats;
        const raw = BOOT_LINES[i++].replace('{B}', st ? st.buildings.toLocaleString('en-US') : '----').replace('{R}', st ? st.roads.toLocaleString('en-US') : '----');
        const m = raw.match(/^(.*?)(\s\.{3,}\s)OK$/);
        const line = document.createElement('span');
        line.className = 'bl' + (i === N ? ' final' : '');
        line.innerHTML = m ? `<span class="bt">${m[1]}</span><span class="dots">${m[2]}</span><span class="ok">OK</span>` : `<span class="bt">${raw}</span>`;
        pre.appendChild(line);
        const k = i / N;
        bar0.style.width = k * 100 + '%';
        $('#boot-pct').textContent = pad(k * 100, 3) + '%';
        $('#boot-mem').textContent = `MEM ${pad(k * 65536, 5)} / 65536 MB`;
        $('#boot-hex').textContent = '0x' + hex(8);
        setTimeout(next, i === N ? 650 : 170 + Math.random() * 200);
      } else if (!ctx) {
        setTimeout(next, 100); // still loading the city
      } else {
        bootEl.classList.add('done');
        booted = true;
        // one horizontal scan line sweeps down; each panel powers on as the line reaches its top edge.
        // (the CSS stagger in --t0 stays as the fallback if this never runs)
        const H = innerHeight / scale;
        for (const el of $$('.panel-in', root)) {
          const top = el.getBoundingClientRect().top / scale;
          el.style.setProperty('--t0', (SWEEP_T0 + clamp(top / H, 0, 1) * SWEEP_DUR).toFixed(2) + 's');
        }
        root.style.setProperty('--sweep-t0', SWEEP_T0 + 's');
        root.style.setProperty('--sweep-dur', SWEEP_DUR + 's');
        root.classList.add('live');
        setTimeout(() => bootEl.remove(), 1400);
        setTimeout(refreshRects, 200);
        setTimeout(() => root.classList.add('settled'), (SWEEP_T0 + SWEEP_DUR + 1.8) * 1000);
      }
    };
    next();
  }

  // -------------------------------------------------- world-anchored labels
  // Screen-space layout every frame: each label tries a list of candidate offsets around its
  // anchor and takes the first that clears the HUD panels and already-placed labels (greedy,
  // by priority then depth). The previous choice is kept while it stays valid (hysteresis),
  // offsets ease towards their target, and a leader line always runs back to the true anchor.
  const anchors = [];
  const OBST = '.panel, .navbar, .topbar, .search, .scan-btn, .ticker, .globe-wrap, .alti, .mode-badge, .heading-val, .heading-win, #hud.chase .lb, #hud.chase .ap-strip';
  let obstacles = [], zone = [0, 0, 0, 0], rectT = 0, pinOrder = [];
  function addAnchor(kind, cls, html, pos, get, extra = {}) {
    const el = document.createElement('div');
    el.className = `anchor ${kind} ${cls} off`;
    el.innerHTML = (kind === 'pin' || kind === 'callout' ? '<i class="ldr"></i><i class="adot"></i>' : '') + `<div class="box">${html}</div>`;
    labels.appendChild(el);
    const a = { kind, el, box: el.querySelector('.box'), ldr: el.querySelector('.ldr'), pos, get, on: false, snap: true, ci: -1, cmp: false, hold: 0, okT: 0, bx: 0, by: 0, w: 0, h: 0, wc: 0, hc: 0, sel: false, hover: false, ...extra };
    anchors.push(a);
    return a;
  }
  function measureLabels() {
    for (const a of anchors) {
      if (a.kind === 'pin') {
        a.el.classList.add('cmp'); a.wc = a.box.offsetWidth; a.hc = a.box.offsetHeight;
        a.el.classList.remove('cmp'); a.w = a.box.offsetWidth; a.h = a.box.offsetHeight;
        a.el.classList.toggle('cmp', a.cmp);
      } else { a.w = a.box.offsetWidth; a.h = a.box.offsetHeight; }
    }
  }
  function refreshRects() {
    obstacles = $$(OBST, root).map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0).map((r) => [r.left - 6, r.top - 6, r.right + 6, r.bottom + 6]);
    const dw = innerWidth / scale, dh = innerHeight / scale;
    zone = [600 * scale, 130 * scale, (dw - 700) * scale, (dh - 200) * scale];
    measureLabels();
  }
  const hit = (x0, y0, x1, y1, list) => { for (const r of list) if (x0 < r[2] && x1 > r[0] && y0 < r[3] && y1 > r[1]) return true; return false; };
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
  function fits(a, bx, by, w, h, placed) {
    const x0 = a.px + bx - 2, y0 = a.py + by - 2, x1 = x0 + w + 4, y1 = y0 + h + 4;
    if (x0 < 4 || y0 < 4 || x1 > VW - 4 || y1 > VH - 4) return false;
    return !hit(x0, y0, x1, y1, obstacles) && !hit(x0, y0, x1, y1, placed);
  }
  function choose(a, cmp, placed, dt) {
    const w = cmp ? a.wc : a.w, h = cmp ? a.hc : a.h;
    const C = cands(a, w, h);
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
  function showLabel(a, on) {
    if (a.on === on) return;
    a.on = on;
    a.el.classList.toggle('off', !on);
    if (on) a.snap = true;
  }
  function layoutLabels(dt, camera) {
    for (const a of anchors) {
      V.copy(a.pos || a.get()).project(camera);
      a.px = ((V.x + 1) / 2) * VW; a.py = ((1 - V.y) / 2) * VH; a.depth = V.z;
      a.vis = !a.hide && labelsOn && V.z < 1 && Math.abs(V.x) < 1.05 && Math.abs(V.y) < 1.05;
    }
    pinOrder.sort((p, q) => (q.hover - p.hover) || (q.sel - p.sel) || p.depth - q.depth);
    const placed = [];
    let rank = 0;
    const kf = 1 - Math.exp(-dt * 10);
    const place = (a) => {
      if (!a.vis) return showLabel(a, false);
      if (!a.w) measureLabels();
      if (a.kind === 'reticle') {
        const on = !hit(a.px - 24, a.py - 24, a.px + 24, a.py + 24, obstacles);
        showLabel(a, on);
        if (on) placed.push([a.px + 44, a.py - 70, a.px + 190, a.py - 34]);
      } else if (a.kind === 'craft') {
        const r = [a.px + 4, a.py - 8, a.px + 10 + a.w, a.py + 8];
        const on = !hit(...r, obstacles) && !hit(...r, placed);
        showLabel(a, on);
        if (on) placed.push(r);
      } else {
        let cmp = false, res = null;
        if (a.kind === 'pin') {
          a.hold = Math.max(0, a.hold - dt);
          const prio = a.hover || a.sel;
          cmp = !prio && (rank++ >= 4 || a.hold > 0);
          res = choose(a, cmp, placed, dt);
          if (!res && !cmp) { cmp = true; a.hold = 0.8; res = choose(a, true, placed, dt); }
        } else res = choose(a, false, placed, dt);
        showLabel(a, !!res);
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
      if (a.on) a.el.style.transform = `translate3d(${a.px.toFixed(1)}px,${a.py.toFixed(1)}px,0)`;
    };
    for (const a of anchors) if (a.kind === 'callout' || a.kind === 'reticle') place(a);
    for (const a of pinOrder) place(a);
    for (const a of anchors) if (a.kind === 'craft') place(a);
  }

  // -------------------------------------------------- mini car hologram
  let car = null;
  function initCar() { car = createCarHolo(E.carview); }

  // -------------------------------------------------- globe (2D canvas, orthographic)
  let globe = null;
  function drawGlobe(t) { (globe ??= createGlobe(E.globe)).draw(t); }

  // -------------------------------------------------- traffic histogram (scrolling 5-min bins) + heat map
  const NB = 48;
  const bars = Array.from({ length: NB }, (_, i) => 0.35 + 0.4 * Math.sin(i * 0.18) ** 2 + Math.random() * 0.2);
  let peakIdx = 0;
  let liveFlow = null, flowMax = 1, barsSeeded = false, tkT = 5;
  function shiftBars() {
    bars.shift();
    const last = bars[bars.length - 1];
    bars.push(liveFlow ?? clamp(last + (Math.random() - 0.48) * 0.22, 0.12, 1));
  }
  function drawBars(t) { peakIdx = drawBarsW(E.bars, bars, t); }
  let heatRoads = null, heat = null;
  function drawHeat(t) { (heat ??= createHeat(E.heat)); if (heatRoads) { heat.setRoads(heatRoads, RADIUS); heatRoads = null; } heat.draw(t, ctx); }

  // -------------------------------------------------- oscilloscope
  let waveG = null;
  function drawWave(t) { drawWaveW(E.wave, t); }

  // -------------------------------------------------- elevation profile
  const elevPts = Array.from({ length: 64 }, (_, i) => 18 + Math.sin(i * 0.2) * 8 + Math.random() * 4);
  function drawElev() {
    elevPts.shift();
    const last = elevPts[elevPts.length - 1];
    elevPts.push(clamp(last + (Math.random() - 0.5) * 5, 5, 36));
    drawElevW(E['elev-line'], elevPts, { lo: 0, hi: 40, toM: (v) => 90 + v * 1.6 });
    const v = elevPts[elevPts.length - 1];
    to(T.elev, 90 + v * 1.6);
    if (changed('elev', v * 1.6, 9)) wake($('.elev', root));
    txt(E['slope'], signed((v - elevPts[elevPts.length - 4]) * 0.8, 1, 1) + '%');
    txt(E['elev-hex'], '0x' + hex(4));
  }

  // -------------------------------------------------- altimeter tape (camera height)
  let altiG = null, altiLast = -1, prevAlt = null, vsS = 0;
  function drawAlti(alt, tgtY) {
    if (Math.abs(alt - altiLast) < 0.05) return;
    altiLast = alt;
    const c = E.alti, g = (altiG ??= c.getContext('2d'));
    const W = c.width, H = c.height, mid = H / 2, ppm = H / 700;
    g.clearRect(0, 0, W, H);
    g.font = '500 17px "JetBrains Mono", monospace'; g.textAlign = 'right'; g.textBaseline = 'middle';
    const lo = alt - mid / ppm, hi = alt + mid / ppm;
    for (let m = Math.ceil(lo / 20) * 20; m <= hi; m += 20) {
      const y = Math.round(mid - (m - alt) * ppm), maj = m % 100 === 0;
      g.fillStyle = maj ? 'rgba(170,215,240,0.7)' : 'rgba(120,170,210,0.3)';
      g.fillRect(W - (maj ? 30 : 14), y, maj ? 30 : 14, 2);
      if (maj && Math.abs(y - mid) > 30) { g.fillStyle = 'rgba(150,185,210,0.6)'; g.fillText(String(m), W - 38, y); }
    }
    if (lo < 0) { // ground hatch
      const y0 = mid + alt * ppm;
      g.save(); g.beginPath(); g.rect(0, y0, W, H - y0); g.clip();
      g.strokeStyle = 'rgba(255,180,77,0.35)'; g.lineWidth = 2;
      for (let k = -H; k < W + H; k += 14) { g.beginPath(); g.moveTo(k, y0); g.lineTo(k - 40, y0 + 40); g.stroke(); }
      g.restore();
      g.fillStyle = 'rgba(255,180,77,0.8)'; g.fillRect(0, y0, W, 2);
    }
    g.fillStyle = 'rgba(120,170,210,0.25)'; g.fillRect(W - 2, 0, 2, H);
    // vertical speed bar
    const vh = (clamp(vsS, -300, 300) / 300) * (mid - 30);
    g.fillStyle = vsS >= 0 ? 'rgba(89,211,255,0.8)' : 'rgba(255,180,77,0.8)';
    g.fillRect(4, Math.min(mid, mid - vh), 5, Math.abs(vh));
    g.fillStyle = 'rgba(120,170,210,0.3)'; g.fillRect(2, mid, 9, 1);
    // target height chevron
    const ty = mid - (tgtY - alt) * ppm;
    if (ty > 8 && ty < H - 8) { g.fillStyle = '#59d3ff'; g.beginPath(); g.moveTo(W - 34, ty); g.lineTo(W - 46, ty - 7); g.lineTo(W - 46, ty + 7); g.closePath(); g.fill(); }
  }

  // -------------------------------------------------- CCTV look for the live thumbnails: exposure lift, cyan tint, scanlines, rolling bar
  const CCTV_FILTER = 'saturate(0.55) contrast(1.08)';
  // two passes, the second in 'screen' mode: roughly doubles the shadows but can never clip past white
  function grab(g, src, sx, sy, sw, sh, w, h) {
    g.filter = CCTV_FILTER;
    g.globalCompositeOperation = 'source-over';
    g.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
    g.globalCompositeOperation = 'screen';
    g.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  }
  const scanTile = document.createElement('canvas');
  scanTile.width = 4; scanTile.height = 3;
  { const g = scanTile.getContext('2d'); g.fillStyle = 'rgba(0,0,0,0.38)'; g.fillRect(0, 2, 4, 1); }
  function cctv(g, w, h, t) {
    g.filter = 'none';
    g.globalCompositeOperation = 'screen';
    g.fillStyle = 'rgba(14,52,70,0.55)'; g.fillRect(0, 0, w, h);
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = (g.canvas._pat ??= g.createPattern(scanTile, 'repeat')); g.fillRect(0, 0, w, h);
    const y = ((t * 45) % (h + 40)) - 40;
    g.fillStyle = 'rgba(150,225,255,0.07)'; g.fillRect(0, y, w, 26);
    const v = g.canvas._vig ??= (() => { const r = g.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.75); r.addColorStop(0, 'rgba(0,0,0,0)'); r.addColorStop(1, 'rgba(0,0,0,0.6)'); return r; })();
    g.fillStyle = v; g.fillRect(0, 0, w, h);
  }

  // -------------------------------------------------- log stream
  const LOG_VERBS = ['PKT', 'SYNC', 'ACK', 'TRI', 'HASH', 'LIDAR', 'V2X', 'UAV', 'GRID', 'NEURO'];
  let pktN = 0;
  function pushLog(t) {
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
  const GLY = '!<>-_\\/[]{}—=+*^?#ABCDEF0123456789';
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
    if (kind !== 'info') glitch = Math.max(glitch, 0.35);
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
  let curPlace = SPIRE, placeAnchor = new THREE.Vector3(0, 380, 0), saved = new Set();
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
    for (const a2 of anchors) if (a2.id) { a2.sel = a2.id === p.id; a2.el.classList.toggle('sel', a2.sel); }
  }
  function focus(id) { api.focusPlace(id); showPlace(id); retarget(); }

  // target lock: the card re-acquires (frame redraw, ACQUIRING..., counters from 0) while a bracket
  // converges from screen-size onto the target in world space. ~1.2 s, a new lock interrupts the old one.
  const lock = { t0: -1, pos: new THREE.Vector3(), code: '' };
  let lockTok = 0;
  function retarget() {
    const tok = ++lockTok;
    const card = $('.place', root), h3 = $('.place .ph h3', root);
    h3.textContent = 'ACQUIRING…';
    card.classList.remove('locked'); card.classList.add('acq');
    card.animate([{ maskSize: '0% 100%', webkitMaskSize: '0% 100%', opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 0.3, offset: 0.25 }, { maskSize: '100% 100%', webkitMaskSize: '100% 100%', opacity: 1 }],
      { duration: 650, easing: 'cubic-bezier(.7,0,.2,1)', pseudoElement: '::after' });
    card.animate([{ opacity: 0.25 }, { opacity: 1 }], { duration: 450, easing: 'steps(5)', pseudoElement: '::before' });
    $('.place .thumb-wrap', root).animate([{ filter: 'brightness(3) saturate(0)' }, { filter: 'none' }], { duration: 500 });
    for (const o of [T.plAlt, T.plFloors, T.plOcc, T.plFoot, T.plRate, T.plDist]) o.v = 0;
    setTimeout(() => { if (tok !== lockTok) return; h3.textContent = 'TARGET LOCKED'; card.classList.remove('acq'); card.classList.add('locked'); }, 820);
    setTimeout(() => { if (tok !== lockTok) return; h3.textContent = 'PLACE INTEL'; card.classList.remove('locked'); }, 2100);
    const sp = curPlace === SPIRE;
    lock.pos.copy(sp ? new THREE.Vector3(0, 470, 0) : placeAnchor).setY(sp ? 470 : placeAnchor.y + 18);
    lock.code = sp ? 'LMK-001' : 'POI-' + pad(PLACES.indexOf(curPlace) + 1);
    lock.t0 = performance.now() / 1000;
    E['lk-c'].textContent = lock.code;
    lockEl.classList.remove('hit');
  }
  const lockEl = document.createElement('div');
  lockEl.className = 'lockon off';
  lockEl.innerHTML = '<i></i><i></i><i></i><i></i><b class="lk-t mono">◆ LOCK</b><span class="lk-c mono" id="lk-c"></span>';
  labels.appendChild(lockEl);
  const lockC = [...lockEl.querySelectorAll('i')];
  const easeOut = (k) => 1 - (1 - k) ** 3;
  function drawLock(camera) {
    if (lock.t0 < 0) return;
    const k = performance.now() / 1000 - lock.t0;
    if (k > 1.25) { lock.t0 = -1; lockEl.classList.add('off'); return; }
    lockEl.classList.toggle('off', false);
    V.copy(lock.pos).project(camera);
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

  // -------------------------------------------------- route: upcoming turns + road names
  let grid = null, turns = [], turnKey = '';
  const GC = 60;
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
  function roadAt(x, z) {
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
    const { curve, state } = ctx.route, L = state.length;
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
  function updateTurn() {
    const s = ctx.route.state, L = s.length;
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
      E['turn-ic'].animate?.([{ opacity: 0.2, transform: 'scale(.8)' }, { opacity: 1, transform: 'none' }], { duration: 300 });
      txt(E['turn-act'], act); txt(E['turn-road'], road);
      renderLanes(lanes, dir);
    }
    const cur = roadAt(s.pos.x, s.pos.z);
    txt(E['nav-via'], cur ? roadName(cur.name) : 'OFF-GRID');
  }

  // -------------------------------------------------- live values
  const speedW = walker(64, 38, 88, 1.2), tempW = walker(32, 31, 33.5, 0.05), aqiW = walker(42, 34, 55, 0.6), humW = walker(68, 60, 75, 0.3), windW = walker(12, 6, 22, 0.4);
  const motorW = walker(61, 52, 78, 0.4), lidarW = walker(99.2, 98.1, 99.9, 0.05), windDirW = walker(42, 20, 70, 0.8), uvW = walker(8.2, 7.4, 9.1, 0.05), presW = walker(1008, 1005, 1011, 0.1);
  const pmW = walker(12, 8, 19, 0.3), latW = walker(12, 7, 19, 0.4), busW = walker(4.2, 3.6, 4.9, 0.03), footW = walker(1, 0.9, 1.1, 0.01);
  const loadW = SUBSYSTEMS.map(() => walker(0.3 + Math.random() * 0.4, 0.08, 0.95, 0.05));
  const transitEta = TRANSIT.map((t) => t.eta);
  const t0 = performance.now() / 1000;
  const nearby = [];
  let flickT = 4, slow = 0, mid = 0, sec = 1, logT = 0, elevT = 0, shiftT = 0, frameN = 0, heatT = 0, fpsAcc = 0, fpsN = 0, battery = 78.4, speed = 64, fps = 60;
  const V = new THREE.Vector3(), DIR = new THREE.Vector3();

  function setModeBadge(m) {
    const k = (s) => `<kbd>${s}</kbd>`;
    E['mode-badge'].innerHTML = m === 'chase'
      ? `<i class="led"></i><b>CHASE CAM</b><span>AUTOPILOT ENGAGED</span><span>${k('C')} RELEASE</span><span>${k('H')} HOME</span>`
      : `<i class="led cyan"></i><b>${m === 'intro' ? 'DESCENT' : 'ORBIT CAM'}</b><span>DRAG TO ROTATE</span><span>SCROLL TO ZOOM</span><span>${k('C')} CHASE</span><span>${k('H')} HOME</span><span>${k('/')} SEARCH</span><span>${k('1')}${k('2')}${k('3')} PAGE</span>`;
  }
  setModeBadge('intro');

  const wake = (el) => {
    if (!el) return;
    el.classList.add('wake');
    clearTimeout(el._wk);
    el._wk = setTimeout(() => el.classList.remove('wake'), 1100);
  };
  const WK = {};
  const changed = (k, v, d) => { const o = WK[k]; WK[k] = o === undefined || Math.abs(v - o) >= d ? v : o; return o !== undefined && WK[k] !== o; };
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
    features.slow(edt, { speed, page, t: tNow, traffic: ts });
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
    const fk = footW();
    to(T.plFoot, curPlace.foot * fk);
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
    const pm = new Date(d.getTime() - (NB - 1 - peakIdx) * 5 * 60000);
    txt(E['tf-peak'], hhmm(pm));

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
    const ge = pad(6270 + tg.x / 10, 4), gn = pad(9142 - tg.z / 10, 4);
    txt(E.grid, `48P XS ${ge}`);
    txt(E['tb-grid'], `48P XS ${ge} ${gn}`);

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

  let headingNow = 0;
  const stampEls = $$('.ts', root).filter((el) => !el.closest('#log'));
  const craftTags = [];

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

  // -------------------------------------------------- HUD pages (NAV / CITY / VEHICLE)
  // Outgoing panels fold shut (clip to a line), then the page flips, a scan line sweeps down and each
  // incoming panel powers on as it is passed: frame draws, glass fills, content types in.
  let page = 'nav', pageTok = 0, pageOut = [], tNow = 0, sigCo = null, holding = false;
  const inPage = (el, p) => (el.dataset.pg || '').split(' ').includes(p);
  function powerOn(el, d) {
    const o = { delay: d, fill: 'backwards' };
    if (el.classList.contains('panel')) {
      el.animate([{ maskSize: '0% 100%', webkitMaskSize: '0% 100%', opacity: 0 }, { opacity: 1, offset: 0.1 }, { opacity: 0.3, offset: 0.25 }, { opacity: 1, offset: 0.35 }, { maskSize: '100% 100%', webkitMaskSize: '100% 100%', opacity: 1 }],
        { ...o, duration: 500, easing: 'cubic-bezier(.7,0,.2,1)', pseudoElement: '::after' });
      el.animate([{ opacity: 0 }, { opacity: 0.7, offset: 0.4 }, { opacity: 0.2, offset: 0.55 }, { opacity: 1 }], { ...o, delay: d + 180, duration: 380, pseudoElement: '::before' });
      for (const c of el.children) if (!c.classList.contains('sn')) c.animate([{ opacity: 0, clipPath: 'inset(0 100% 0 0)' }, { opacity: 1, offset: 0.1 }, { opacity: 1, clipPath: 'inset(0 0 0 0)' }], { ...o, delay: d + 300, duration: 420, easing: 'steps(10, end)' });
    } else {
      el.animate([{ opacity: 0, clipPath: 'inset(0 100% 0 0)' }, { opacity: 1, offset: 0.3 }, { opacity: 0.35, offset: 0.45 }, { opacity: 1, clipPath: 'inset(0 0 0 0)' }], { ...o, duration: 600 });
    }
  }
  function setPage(p) {
    if (!PAGES.includes(p) || p === page || !root.classList.contains('settled')) return;
    const tok = ++pageTok, prev = page, all = $$('[data-pg]', root);
    for (const a of pageOut) a.cancel();
    pageOut = all.filter((el) => inPage(el, prev) && !inPage(el, p)).map((el) =>
      el.animate([{ opacity: 1, clipPath: 'inset(0 0 0 0)' }, { opacity: 0.5, offset: 0.35 }, { opacity: 0.9, offset: 0.5 }, { opacity: 0, clipPath: 'inset(50% 0 50% 0)' }], { duration: 230, easing: 'cubic-bezier(.7,0,.3,1)', fill: 'forwards' }));
    $$('.tab', root).forEach((x) => x.classList.toggle('on', x.dataset.page === p));
    glitch = Math.max(glitch, 0.22);
    setTimeout(() => {
      if (tok !== pageTok) return;
      for (const a of pageOut) a.cancel();
      pageOut = [];
      page = p; root.dataset.page = p;
      const H = innerHeight / scale;
      for (const el of all) if (inPage(el, p) && !inPage(el, prev)) powerOn(el, 60 + clamp(el.getBoundingClientRect().top / scale / H, 0, 1) * 420);
      $('.sweep', root).animate([{ top: '0%', opacity: 0 }, { opacity: 1, offset: 0.06 }, { opacity: 1, offset: 0.9 }, { top: '100%', opacity: 0 }], { duration: 560, easing: 'linear' });
      E['pg-name'].textContent = PAGE_NAMES[p];
      E['pg-sub'].textContent = `PAGE 0${PAGES.indexOf(p) + 1} / 03 · KEY ${PAGES.indexOf(p) + 1}`;
      E['pg-banner'].animate([{ opacity: 0, letterSpacing: '0.7em' }, { opacity: 1, offset: 0.15 }, { opacity: 0.4, offset: 0.2 }, { opacity: 1, offset: 0.26 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], { duration: 1600, easing: 'ease-out' });
      refreshRects();
      setTimeout(refreshRects, 800);
    }, 240);
  }
  const SIGC = { red: '#ff4b4b', amber: '#ffb44d', green: '#3ee89c' };
  function signalHud(sig) {
    const a = sig?.ahead, nav = $('.navbar', root);
    if (sigCo) {
      sigCo.hide = !a;
      if (a) {
        sigCo.pos.set(a.x, 26, a.z);
        const c = a.st.color;
        if (sigCo.el.dataset.c !== c) { sigCo.el.dataset.c = c; sigCo.el.style.setProperty('--sgc', SIGC[c]); }
        txt(E['sgc-t'], pad(Math.ceil(a.st.remain)));
        txt(E['sgc-n'], `${Math.round(a.dist)} m · ${a.name.slice(0, 18)}`);
      }
    }
    const hold = !!a && (sig.stopped || DBG.forceHold || (speed < 1.5 && a.st.color === 'red' && a.dist < 45));
    if (hold !== holding) {
      holding = hold;
      nav.classList.toggle('hold', hold);
      if (hold) {
        nav.animate([{ filter: 'brightness(2.4) saturate(2)' }, { filter: 'none' }], { duration: 600, easing: 'ease-out' });
        glitch = Math.max(glitch, 0.3);
      }
    }
    if (hold) txt(E['hold-t'], `${pad(a.st.remain / 60)}:${pad(Math.ceil(a.st.remain) % 60)}`);
  }
  const DBG = { forceHold: false };
  if (import.meta.env.DEV) window.__hud = { setPage, DBG, features };

  // dev-only: per-frame cost of update() (read window.__hudPerf from the harness)
  const PERF = import.meta.env.DEV ? (window.__hudPerf = []) : null;

  return {
    boot,
    booted: () => booted,
    resize,
    setMode(m) {
      if (!labelsOn) setTimeout(() => (labelsOn = true), 600);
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
      glitch = Math.max(glitch, v);
      if (v >= 0.4 && booted) root.animate([{ translate: '0 0', opacity: 1 }, { translate: '3px 0', opacity: 0.85 }, { translate: '-2px 1px', opacity: 1 }, { translate: '0 0', opacity: 1 }], { duration: 220, easing: 'steps(4)' });
    },
    glitchLevel(dt) { glitch = Math.max(0, glitch - dt * 1.4); return glitch; },

    attach(a, c) {
      api = a; ctx = c;
      ctx.routePts = c.route.curve.getSpacedPoints(160);
      initCar();
      buildRoadGrid(c.roads);
      turns = buildTurns();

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
        if (el.dataset.page) return setPage(el.dataset.page);
        toast(`MODULE ${el.lastChild.textContent} · ACCESS LEVEL INSUFFICIENT · SHOWING ${PAGE_NAMES[page]}`);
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
        if (e.key === 'c' || e.key === 'C') E['btn-chase'].click();
        if (e.key === 'h' || e.key === 'H') home();
        if (e.key === '/') { e.preventDefault(); E.search.focus(); }
        if (e.key >= '1' && e.key <= '5') $$('.tab', root)[+e.key - 1]?.click();
        if (e.key === 'Tab') { e.preventDefault(); setPage(PAGES[(PAGES.indexOf(page) + (e.shiftKey ? 2 : 1)) % 3]); }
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
      addAnchor('reticle', '', `<svg viewBox="0 0 132 132">
          <circle cx="66" cy="66" r="34" class="r1"/><circle cx="66" cy="66" r="46" class="r2"/>
          <path d="M66 6v16M66 110v16M6 66h16M110 66h16" class="r3"/>
          <path d="M18 34V18h16M98 18h16v16M114 98v16H98M34 114H18V98" class="r4"/>
          <circle cx="66" cy="66" r="1.6" class="r5"/></svg>
        <div class="ret-lbl mono"><b>TGT-LOCK · SPIRE-01</b><span>ALT 470 m · PRI A</span></div>`, new THREE.Vector3(0, 470, 0));
      const spireCo = addAnchor('callout', 'spire-co', `<div class="co-ic">${ic('local')}</div><div><b>CENTRAL SPIRE</b><small id="co-spire">-.-- km</small></div><span class="co-id mono">LMK-001</span>`, new THREE.Vector3(0, 560, 0), null, { side: true });
      spireCo.box.onclick = home;
      const routeCo = addAnchor('callout', 'route-co', `<div class="co-ic">${ic('car')}</div><div><b id="co-min" class="lv">12 min</b><small id="co-km">4.8 km</small></div><span class="co-id mono">AV-7F3A</span>`, ctx.route.state.mid.clone().setY(60));
      routeCo.box.onclick = () => api.setMode('chase');
      sigCo = addAnchor('callout', 'sig-co', `<div class="lamp"><i></i><i></i><i></i></div><div><b id="sgc-t">--</b><small id="sgc-n">SIGNAL</small></div><span class="co-id mono" id="sgc-id">V2I</span>`, new THREE.Vector3(), null);
      sigCo.hide = true;
      features.attach(c, (x, z) => { const r = roadAt(x, z); return r ? roadName(r.name) : ''; }, () => trafficOf(ctx));
      ctx.pins.pins.forEach((p, i) => {
        const code = 'POI-' + pad(i + 1);
        const a = addAnchor('pin', '', `<i></i><b>${p.place.name.toUpperCase()}</b><small>${code} · ${p.place.kind.toUpperCase()}</small><em class="code">${code}</em>`, p.anchor.clone().setY(p.anchor.y + 18), null, { id: p.place.id });
        a.el.style.setProperty('--pc', p.place.color);
        a.box.onmouseenter = () => { a.hover = true; a.el.classList.add('hov'); };
        a.box.onmouseleave = () => { a.hover = false; a.el.classList.remove('hov'); };
        a.box.onclick = () => { pi = PLACES.findIndex((x) => x.id === p.place.id); focus(p.place.id); };
        pinOrder.push(a);
      });
      ctx.craft.crafts.slice(0, 6).forEach((cr, i) => {
        const a = addAnchor('craft', '', `<b>UAV-${pad(i * 7 + 3)}</b><span data-alt>ALT ---</span>`, null, () => cr.body.position);
        craftTags.push({ el: a.box.querySelector('[data-alt]'), body: cr.body });
      });
      refreshRects();
      document.fonts?.ready.then(refreshRects);
      showPlace(null);
    },

    update(t, dt, o) {
      if (!PERF) return update(t, dt, o);
      const t0 = performance.now();
      update(t, dt, o);
      PERF.push(performance.now() - t0);
      if (PERF.length > 600) PERF.splice(0, PERF.length - 600);
    },
  };

  function update(t, dt, { canvas, doThumbs, mode }) {
      if (!ctx) return;
      tNow = t;
      fpsAcc += dt; fpsN++; frameN++;
      const s = ctx.route.state, camera = ctx.camera;
      if (mode !== curMode && mode) curMode = mode;

      // world labels (obstacle rects re-read every 3 s as a safety net; resize and boot refresh them too)
      rectT += dt;
      if (rectT > 3) { rectT = 0; if (booted) refreshRects(); }
      layoutLabels(dt, camera);
      drawLock(camera);

      // heading tape (camera azimuth)
      camera.getWorldDirection(DIR);
      headingNow = bearingOf(DIR.x, DIR.z);
      setTf(E.tape, `translateX(${(-(headingNow + 360) * 4).toFixed(1)}px)`);
      txt(E.hdg, pad(headingNow, 3) + '°');
      txt(E['hdg-c'], card(headingNow));

      if (!booted) return;

      // mini car (30 Hz)
      if (car && frameN % 2 === 0 && page !== 'city') {
        car.render(t);
      }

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
        } catch { /* ignore */ }
      }

      // ---- throttled updates
      slow += dt;
      if (slow > 0.2) { slowUpdate(slow, mode); slow = 0; }
      mid += dt;
      if (mid > 0.1) { telemetry(mode, mid); signalHud(features.fast(t, { speed })); mid = 0; }
      sec += dt;
      if (sec > 1) {
        sec = 0;
        updateTurn();
        const up = performance.now() / 1000 - t0;
        SUBSYSTEMS.forEach((ss, i) => txt(E['su-' + i], uptime(Math.floor((i === 3 ? 0 : ss.up) + up))));
      }
      logT += dt;
      if (logT > 0.14) { logT = 0; pushLog(t); }
      elevT += dt;
      if (elevT > 0.26) { elevT = 0; drawElev(); }
      shiftT += dt;
      if (shiftT > 0.9) { shiftT = 0; shiftBars(); }

      stepTw(dt);
      const p = s.progress;
      setTf(E['nav-fill'], `scaleX(${p.toFixed(4)})`);
      setTf(E['nav-knob'], `translateX(${(p * NAV_TRACK).toFixed(1)}px)`);

      // widgets only draw when their panel is on the current page (traffic: NAV, system: NAV + VEHICLE)
      if (frameN % 3 === 0 && page === 'nav') drawBars(t);
      if (frameN % 3 === 2 && page !== 'city') drawWave(t);
      if (frameN % 4 === 1) drawGlobe(t);
      if (frameN % 2 === 1 && page === 'city') drawAlti(camera.position.y, ctx.controls.target.y);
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
}

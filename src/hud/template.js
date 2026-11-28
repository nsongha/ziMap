// Static markup of the HUD shell (the CITY / VEHICLE feature panels come from features.js).
// Element ids and classes here are the contract with hud.js, hud.css and features.css.
import { ic } from './icons.js';
import { PLACES, SPIRE, TRANSIT, FORECAST, SUBSYSTEMS, ROUTE_OPTS } from './mock.js';
import { FEATURE_HTML } from './features.js';
import { wxCurveSVG } from './widgets/charts.js';
import { pad, arc, ph, seg, gbar, SYNC } from './lib.js';

// topbar tabs double as the HUD page switcher (keys 1/2/3 or Tab); the last two are locked
const TABS = [['NAV', 'nav'], ['CITY', 'city'], ['VEHICLE', 'veh'], ['INTEL', ''], ['SETTINGS', '']];
const RAIL = [['globe', 'Global'], ['local', 'Local'], ['transit', 'Transit'], ['layers', 'Layers'], ['more', 'More']];
const WX_W = 442, WX_H = 56;

// 270° arc gauge on a 56x56 box
const gauge = (id, label, unit) => `<div class="gauge"><svg viewBox="0 0 56 56">
    <path class="g-tick" d="${arc(28, 28, 26)}"/><path class="g-bg" d="${arc(28, 28, 21)}"/><path class="g-val" id="g-${id}" d="${arc(28, 28, 21)}" pathLength="100"/>
  </svg><div class="g-mid"><b id="gv-${id}">--</b><u>${unit}</u></div><small>${label}</small></div>`;

export function template() {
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
      <div class="wx-curve">${wxCurveSVG(FORECAST, WX_W, WX_H, ic, pad)}</div>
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

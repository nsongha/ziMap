// Round-4 feature panels. Kept out of hud.js so the HUD shell (layout, labels, pages) and the
// panel internals can evolve separately.
//
//   NAV page      SIGNAL AHEAD (countdown, phase ring, GLOSA, next 3)
//   CITY page     AIR QUALITY · POWER GRID · SAIGON RIVER  |  AIRSPACE RADAR · RF SPECTRUM · SPIRE STRUCTURE
//   VEHICLE page  POWERTRAIN · ENERGY (hybrid)  |  CHASSIS / TYRES  (+ SIGNAL AHEAD)
//
// Everything is mock data except what comes from the scene: route progress / speed, the drones
// (ctx.craft) for the radar, ctx.signals for the traffic lights (with a mock fallback).
import * as THREE from 'three';
import { ic } from './icons.js';
import { walker } from './mock.js';
import './features.css';
import { trafficQueue, CLASSES } from './trafficLink.js';

const pad = (n, w = 2) => String(Math.floor(Math.abs(n))).padStart(w, '0');
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const wrap360 = (a) => ((a % 360) + 360) % 360;
const bearingOf = (dx, dz) => wrap360((Math.atan2(dx, -dz) * 180) / Math.PI);
const hex = (n = 4) => Array.from({ length: n }, () => '0123456789ABCDEF'[(Math.random() * 16) | 0]).join('');
const thousands = (n) => Math.round(n).toLocaleString('en-US');
const mmss = (s) => `${pad(s / 60)}:${pad(s % 60)}`;

const SYNC = '<span class="sync"><i></i><i></i><i></i><i></i></span>';
const LIVE = '<span class="tag live">LIVE</span>';
const ph = (title, id, right = '') => `<header class="ph"><span class="ph-tab"><i class="led"></i><h3>${title}</h3></span><span class="pid">${id}</span><span class="ph-line"></span><span class="ph-r">${right}</span></header>`;
const seg = (id, n, cls = '') => `<span class="seg ${cls}" id="${id}" style="width:${n * 6 - 2}px" data-n="${n}"><b></b></span>`;
const gbar = (id, cls = '') => `<span class="gbar ${cls}"><i id="${id}"></i></span>`;
// 270° arc (bottom-left -> bottom-right, clockwise) around cx,cy
const arc = (cx, cy, r) => { const k = r * Math.SQRT1_2; return `M${(cx - k).toFixed(2)} ${(cy + k).toFixed(2)}A${r} ${r} 0 1 1 ${(cx + k).toFixed(2)} ${(cy + k).toFixed(2)}`; };
const polar = (cx, cy, r, f) => { const a = ((135 + f * 270) * Math.PI) / 180; return [cx + Math.cos(a) * r, cy + Math.sin(a) * r]; };
const hexPath = (cx, cy, r) => Array.from({ length: 6 }, (_, i) => { const a = (Math.PI / 3) * i; return `${i ? 'L' : 'M'}${(cx + Math.cos(a) * r).toFixed(1)} ${(cy + Math.sin(a) * r).toFixed(1)}`; }).join('') + 'Z';

// 7-segment digit (20x36); segments a..g
const SEG7 = {
  a: '3,1 17,1 15,4 5,4', b: '18,2 18,17 15,15.5 15,5', c: '18,19 18,34 15,31 15,20.5', d: '3,35 17,35 15,32 5,32',
  e: '2,19 5,20.5 5,31 2,34', f: '2,2 5,5 5,15.5 2,17', g: '3,18 5,16.5 15,16.5 17,18 15,19.5 5,19.5',
};
const DIGITS = ['abcdef', 'bc', 'abged', 'abgcd', 'fgbc', 'afgcd', 'afgedc', 'abc', 'abcdefg', 'abfgcd'];
const seg7 = (id) => `<svg class="d7" id="${id}" viewBox="0 0 20 36">${Object.entries(SEG7).map(([k, p]) => `<polygon data-s="${k}" points="${p}"/>`).join('')}</svg>`;

// ---------------------------------------------------------------- US EPA AQI (2024 PM2.5 breakpoints)
const BP = {
  pm25: [[0, 9, 0, 50], [9.1, 35.4, 51, 100], [35.5, 55.4, 101, 150], [55.5, 125.4, 151, 200], [125.5, 225.4, 201, 300], [225.5, 325.4, 301, 500]],
  pm10: [[0, 54, 0, 50], [55, 154, 51, 100], [155, 254, 101, 150], [255, 354, 151, 200], [355, 424, 201, 300], [425, 604, 301, 500]],
  o3: [[0, 54, 0, 50], [55, 70, 51, 100], [71, 85, 101, 150], [86, 105, 151, 200], [106, 200, 201, 300], [201, 400, 301, 500]],
  no2: [[0, 53, 0, 50], [54, 100, 51, 100], [101, 360, 101, 150], [361, 649, 151, 200], [650, 1249, 201, 300], [1250, 2049, 301, 500]],
  co: [[0, 4.4, 0, 50], [4.5, 9.4, 51, 100], [9.5, 12.4, 101, 150], [12.5, 15.4, 151, 200], [15.5, 30.4, 201, 300], [30.5, 50.4, 301, 500]],
  so2: [[0, 35, 0, 50], [36, 75, 51, 100], [76, 185, 101, 150], [186, 304, 151, 200], [305, 604, 201, 300], [605, 1004, 301, 500]],
};
const subAqi = (k, c) => { for (const [cl, ch, il, ih] of BP[k]) if (c <= ch) return Math.round(((ih - il) / (ch - cl)) * (Math.max(c, cl) - cl) + il); return 500; };
const AQ_CAT = [
  [50, 'GOOD', '#3ee89c', 'AIR IS CLEAN · NO RESTRICTIONS · OUTDOOR ACTIVITY ENCOURAGED'],
  [100, 'MODERATE', '#f2d04a', 'UNUSUALLY SENSITIVE GROUPS: REDUCE PROLONGED EXERTION OUTDOORS'],
  [150, 'SENSITIVE', '#ff9a3c', 'SENSITIVE GROUPS: LIMIT OUTDOOR EXERTION · N95 ADVISED'],
  [200, 'UNHEALTHY', '#ff4f4f', 'EVERYONE: LIMIT OUTDOOR EXERTION · SEAL CABIN AIR'],
  [300, 'V. UNHEALTHY', '#b06bff', 'HEALTH ALERT · AVOID OUTDOOR ACTIVITY · RECIRCULATE CABIN'],
  [999, 'HAZARDOUS', '#c2185b', 'EMERGENCY CONDITIONS · REMAIN INDOORS'],
];
const aqCat = (v) => AQ_CAT.find((c) => v <= c[0]);
// pollutant: key, label, unit, start, min, max, step, WHO 2021 guideline (same unit)
const POLL = [
  ['pm25', 'PM2.5', 'µg/m³', 22, 8, 48, 0.8, 15],
  ['pm10', 'PM10', 'µg/m³', 41, 18, 90, 1.2, 45],
  ['o3', 'O₃', 'ppb', 38, 18, 72, 0.8, 51],
  ['no2', 'NO₂', 'ppb', 21, 8, 48, 0.6, 13],
  ['co', 'CO', 'ppm', 0.6, 0.2, 2.4, 0.04, 3.5],
  ['so2', 'SO₂', 'ppb', 4, 1, 14, 0.3, 15],
];
const STATIONS = [['D1 · BEN NGHE', 0], ['D3 · VO THI SAU', -6], ['BINH THANH', 9], ['THU THIEM', -14]];

// power grid schematic nodes (x, y in the 448x128 svg)
const GRID_N = [['SPIRE', 'FUSION', 58, 64, 0], ['D1', 'CORE', 176, 30, 92], ['D3', 'WEST', 176, 98, 71], ['BT', 'BINH THANH', 292, 26, 64], ['TT', 'THU THIEM', 292, 102, 48], ['D4', 'PORT', 396, 64, 77]];
const GRID_E = [[0, 1], [0, 2], [1, 3], [2, 4], [1, 2], [3, 5], [4, 5]];

function template() {
  const pollRows = POLL.map(([k, l, u]) => `<li data-k="${k}"><b>${l}</b><em><span id="aq-v-${k}">--</span><u>${u}</u></em>
      <span class="who"><i id="aq-b-${k}"></i><s></s></span><span class="mono pct" id="aq-p-${k}">--%</span><span class="chip" id="aq-i-${k}">--</span></li>`).join('');
  const gridSvg = `<svg class="grid-svg" viewBox="0 0 448 128" width="448" height="128">
      ${GRID_E.map(([a, b], i) => `<path class="gl ${i % 3 === 2 ? 'slow' : ''}" d="M${GRID_N[a][2]} ${GRID_N[a][3]}L${GRID_N[b][2]} ${GRID_N[b][3]}"/>`).join('')}
      ${GRID_N.map(([c, n, x, y], i) => `<g class="gn ${i ? '' : 'plant'}" id="gn-${i}"><path class="hx" d="${hexPath(x, y, i ? 17 : 22)}"/>
        <circle class="lr-bg" cx="${x}" cy="${y}" r="${i ? 22 : 27}" pathLength="100"/><circle class="lr" id="gl-${i}" cx="${x}" cy="${y}" r="${i ? 22 : 27}" pathLength="100" transform="rotate(-90 ${x} ${y})"/>
        <text class="gc" x="${x}" y="${y - 1}">${c}</text><text class="gv" id="gv-${i}" x="${x}" y="${y + 9}">--</text>
        <text class="gname" x="${x}" y="${y + (y < 64 ? -28 : y > 64 ? 36 : -34)}">${n}</text></g>`).join('')}
    </svg>`;
  const rpmTicks = Array.from({ length: 29 }, (_, i) => { const f = i / 28, [x0, y0] = polar(80, 72, 62, f), [x1, y1] = polar(80, 72, i % 4 === 0 ? 52 : 57, f); return `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}" class="${i % 4 === 0 ? 'mj' : ''} ${f > 0.85 ? 'red' : ''}"/>`; }).join('');
  const rpmLbl = Array.from({ length: 8 }, (_, i) => { const [x, y] = polar(80, 72, 42, i / 7); return `<text x="${x.toFixed(1)}" y="${(y + 3).toFixed(1)}">${i}</text>`; }).join('');
  const kwTicks = Array.from({ length: 29 }, (_, i) => { const f = i / 28, [x0, y0] = polar(80, 72, 62, f), [x1, y1] = polar(80, 72, i % 4 === 0 ? 52 : 57, f); return `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}" class="${i % 4 === 0 ? 'mj' : ''} ${f < 60 / 280 ? 'grn' : ''}"/>`; }).join('');
  const kwLbl = [-60, 0, 60, 120, 180, 220].map((v) => { const [x, y] = polar(80, 72, 42, (v + 60) / 280); return `<text x="${x.toFixed(1)}" y="${(y + 3).toFixed(1)}">${v}</text>`; }).join('');
  const tyre = (k, cls) => `<div class="tyre ${cls}" id="ty-${k}">
      <div class="ty-h"><i class="led"></i><b>${k.toUpperCase()}</b><span class="mono" id="ty-s-${k}">OK</span></div>
      <div class="ty-p"><b id="ty-kpa-${k}">240</b><u>kPa</u><span class="mono" id="ty-psi-${k}">34.8 psi</span></div>
      <div class="ty-r mono"><span>TEMP <b id="ty-t-${k}">40</b>°C</span><span>WEAR <b id="ty-w-${k}">10</b>%</span></div>
      ${gbar('ty-wb-' + k)}</div>`;
  return {
    // ---------------------------------------------------------------- CITY / left
    aq: /* html */ `
    <section class="panel t1 aq panel-in" data-pg="city" style="--d:.35s" data-sn="AQ-07 · EPA 2024 · WHO 2021">
      ${ph('AIR QUALITY', 'AQ·07', `${SYNC}${LIVE}`)}
      <div class="aq-hero">
        <div class="aq-big"><small>US AQI</small><b id="aq-v" class="lv">--</b><span id="aq-cat">--</span></div>
        <div class="aq-ramp">
          <div class="ramp">${AQ_CAT.map((c) => `<i style="--rc:${c[2]}"></i>`).join('')}<span class="mk" id="aq-mk"></span></div>
          <div class="ramp-l mono"><span>0</span><span>50</span><span>100</span><span>150</span><span>200</span><span>300</span><span>500</span></div>
          <div class="aq-dom"><small>DOMINANT</small><b id="aq-dom">PM2.5</b><small>24H</small><svg class="aq-trend" viewBox="0 0 150 26" preserveAspectRatio="none"><rect class="b1" x="0" y="0" width="150" height="13"/><path id="aq-tr"/></svg></div>
        </div>
      </div>
      <ul class="aq-list">${pollRows}</ul>
      <div class="aq-adv"><span class="t-ic">${ic('warn')}</span><span id="aq-adv">--</span></div>
      <div class="aq-st">${STATIONS.map(([n], i) => `<div><small>${n}</small><span><i id="aq-sc-${i}"></i><b id="aq-s-${i}">--</b></span>${gbar('aq-sb-' + i)}</div>`).join('')}</div>
    </section>`,
    grid: /* html */ `
    <section class="panel t2 grid panel-in" data-pg="city" style="--d:.45s" data-sn="GRID-HV · 220 kV RING">
      ${ph('POWER GRID', 'PWR·04', `${SYNC}<span class="mono dim">LOAD BY DISTRICT</span>`)}
      ${gridSvg}
      <div class="g-stats">
        <div><small>LOAD</small><span><b id="pg-load">4.21</b><u>GW</u></span></div>
        <div><small>CAPACITY</small><span><b>5.60</b><u>GW</u></span></div>
        <div><small>FREQ</small><span><b id="pg-hz">50.02</b><u>Hz</u></span></div>
        <div><small>SOLAR</small><span><b id="pg-sol">71</b><u>%</u></span></div>
        <div><small>RESERVE</small><span><b id="pg-res">1.39</b><u>GW</u></span></div>
      </div>
    </section>`,
    river: /* html */ `
    <section class="panel t3 river panel-in" data-pg="city" style="--d:.55s" data-sn="HYD-02 · PHU AN GAUGE">
      ${ph('SAIGON RIVER', 'HYD·02', `<span class="mono dim">TIDAL · SEMI-DIURNAL</span>`)}
      <div class="rv-body">
        <div class="staff"><div class="staff-w" id="rv-fill"></div><div class="staff-r"></div><b class="mono" id="rv-lvl">+1.42</b></div>
        <div class="tide"><svg viewBox="0 0 232 104" width="232" height="104"><path class="tg" d="M0 26.5H232M0 52.5H232M0 78.5H232"/><path class="ta" id="rv-area"/><path class="tl" id="rv-curve"/><line class="tn" x1="58" x2="58" y1="0" y2="104"/><circle class="td" id="rv-dot" r="3" cx="58" cy="52"/></svg>
          <div class="tide-l mono"><span>-6h</span><span>NOW</span><span>+6h</span><span>+12h</span><span>+18h</span></div>
          <div class="tide-hw mono" id="rv-hw">HW --:-- · LW --:--</div></div>
        <dl class="kv sm rv-kv"><dt>FLOW</dt><dd><span class="arr" id="rv-arr">${ic('bearing')}</span><b id="rv-flow">0.84</b><u>m/s</u></dd>
          <dt>PHASE</dt><dd id="rv-ph">EBB</dd><dt>SALINITY</dt><dd><b id="rv-sal">2.1</b><u>‰</u></dd><dt>WATER</dt><dd><b id="rv-tmp">29.4</b><u>°C</u></dd><dt>TURBID</dt><dd><b id="rv-ntu">38</b><u>NTU</u></dd></dl>
      </div>
    </section>`,
    // ---------------------------------------------------------------- CITY / right
    radar: /* html */ `
    <section class="panel t1 m radar panel-in" data-pg="city" style="--d:.45s" data-sn="ATC-RDR · S-BAND · TWS">
      ${ph('AIRSPACE RADAR', 'ATC·01', `${SYNC}<span class="mono dim">RNG 2.4 km</span>`)}
      <div class="rd-body">
        <div class="rd-scope"><canvas id="radar" width="480" height="480"></canvas></div>
        <div class="rd-side">
          <div class="rd-h mono"><span>ID</span><span>BRG</span><span>RNG</span><span>ALT</span></div>
          <ul class="rd-list" id="rd-list"></ul>
          <div class="rd-foot"><div><small>CONTACTS</small><b id="rd-n">0</b></div><div><small>CLOSEST</small><b id="rd-c">--</b></div><div><small>SWEEP</small><b>3.0<u>s</u></b></div></div>
        </div>
      </div>
    </section>`,
    rf: /* html */ `
    <section class="panel t2 m rf panel-in" data-pg="city" style="--d:.55s" data-sn="SIGINT · SDR-4 · 1.4 GHz">
      ${ph('RF SPECTRUM', 'SIG·04', `${SYNC}<span class="tag live" id="rf-tag">INTERCEPT</span>`)}
      <canvas id="rf-spec" width="824" height="84"></canvas>
      <div class="rf-wf"><canvas id="rf-wf" width="412" height="100"></canvas></div>
      <div class="rf-ax mono"><span>1400.0</span><span>1410.0</span><span>1420.0</span><span>1430.0</span><span>1440.0 MHz</span></div>
      <div class="rf-int mono"><span class="cyan">◆</span><b>1420.41 MHz</b><span>PWR <b id="rf-dbm">-87</b> dBm</span><span>BW 12 kHz</span><span>SNR <b id="rf-snr">14</b> dB</span><span class="amber" id="rf-tri">TRIANGULATING 3/4</span></div>
    </section>`,
    spire: /* html */ `
    <section class="panel t2 m spire panel-in" data-pg="city" style="--d:.65s" data-sn="SHM-001 · 64 FBG SENSORS">
      ${ph('SPIRE STRUCTURE', 'SHM·01', `${SYNC}<span class="tag live">TMD ACTIVE</span>`)}
      <div class="sp-body">
        <svg class="sp-tower" viewBox="0 0 92 196" width="92" height="196"><g id="sp-g">
          <path class="st" d="M46 2L49 30L54 70L60 120L66 170L70 194H22L26 170L32 120L38 70L43 30Z"/>
          <path class="sl" d="M38 70H54M32 120H60M26 170H66M43 30H49"/>
          ${Array.from({ length: 8 }, (_, i) => { const y = 186 - i * 23; return `<rect class="ss" id="sp-s-${i}" x="${44 - 1}" y="${y - 3}" width="6" height="6"/>`; }).join('')}
        </g><path class="sb" d="M6 194H86"/></svg>
        <div class="sp-right">
          <ul class="sp-list">${Array.from({ length: 8 }, (_, i) => `<li><span class="mono">S${8 - i}</span><span class="mono dim">L${pad(214 - i * 29, 3)}</span>${gbar('sp-b-' + (7 - i))}<b class="mono" id="sp-v-${7 - i}">--</b><u>µε</u></li>`).join('')}</ul>
          <svg class="sp-sway" viewBox="0 0 300 36" preserveAspectRatio="none"><path class="z" d="M0 18H300"/><path id="sp-tr"/></svg>
          <div class="sp-tiles"><div><small>SWAY</small><span><b id="sp-sw">0.21</b><u>m</u></span></div><div><small>MODE-1</small><span><b>0.18</b><u>Hz</u></span></div>
            <div><small>WIND@900</small><span><b id="sp-wd">41</b><u>km/h</u></span></div><div><small>INTEGRITY</small><span><b id="sp-int" class="green">99.2</b><u>%</u></span></div></div>
        </div>
      </div>
    </section>`,
    // ---------------------------------------------------------------- NAV + VEHICLE: signal ahead (right inner column)
    signal: /* html */ `
    <section class="panel t2 m signal panel-in" data-pg="nav veh" style="--d:.5s" data-sn="V2I · SPaT/MAP · DSRC 5.9">
      ${ph('SIGNAL AHEAD', 'SIG', `${SYNC}`)}
      <div class="sg-top">
        <div class="sg-ring"><svg viewBox="0 0 88 88"><circle class="rt" cx="44" cy="44" r="41" pathLength="120"/><circle class="rb" cx="44" cy="44" r="35"/><circle class="rv" id="sg-arc" cx="44" cy="44" r="35" pathLength="100" transform="rotate(-90 44 44)"/></svg>
          <div class="sg-dig">${seg7('sg-d0')}${seg7('sg-d1')}</div><small class="sg-s mono">SEC</small></div>
        <div class="sg-info">
          <b class="sg-ph" id="sg-ph">--</b>
          <small>STOP LINE</small>
          <div class="sg-dist"><b id="sg-dist">---</b><u>m</u></div>
          <span class="mono sg-name" id="sg-name">--</span>
          <span class="mono sg-q">QUEUE <b id="sg-q">--</b> veh</span>
        </div>
      </div>
      <div class="sg-tl"><div class="tl-bar" id="sg-tl"><i class="r"></i><i class="g"></i><i class="a"></i><span class="tl-cur" id="sg-cur"></span></div>
        <div class="tl-l mono"><span id="sg-cyc">CYCLE --s</span><span id="sg-split">R-- G-- A--</span></div></div>
      <div class="sg-glosa" id="sg-glosa"><span class="gl-ic">${ic('straight')}</span><span id="sg-adv">--</span></div>
      <ul class="sg-list" id="sg-list">${[0, 1, 2].map((i) => `<li><span class="mono dim">${pad(i + 2)}</span><span class="nm mono" id="sgl-n-${i}">--</span><span class="mono" id="sgl-d-${i}">--</span><span class="mono q" id="sgl-q-${i}">--</span><i id="sgl-c-${i}"></i><b class="mono" id="sgl-t-${i}">--</b></li>`).join('')}</ul>
    </section>`,
    // ---------------------------------------------------------------- CITY + VEHICLE: live road network (traffic sim)
    roadnet: /* html */ `
    <section class="panel t3 m roadnet panel-in" data-pg="city veh" style="--d:.75s" data-sn="NET-SIM · OSM GRAPH · D1">
      ${ph('ROAD NETWORK', 'NET·01', `${SYNC}<span class="tag" id="rn-tag">MODEL</span>`)}
      <div class="rn-tiles">
        <div><small>ACTIVE</small><span><b id="rn-n">--</b><u>veh</u></span></div>
        <div><small>STOPPED</small><span><b id="rn-s">--</b></span></div>
        <div><small>AT RED</small><span><b id="rn-r" class="amber">--</b></span></div>
        <div><small>AVG SPEED</small><span><b id="rn-v">--</b><u>km/h</u></span></div>
        <div><small>CONGESTION</small><span><b id="rn-c">--</b><u>%</u></span>${seg('rn-cs', 10)}</div>
      </div>
      <ul class="rn-list">${CLASSES.map((c) => `<li><span>${c.toUpperCase()}</span><b class="mono" id="rn-cn-${c}">--</b><span class="rn-bar"><i id="rn-cb-${c}"></i></span><b class="mono" id="rn-cv-${c}">--</b><u>km/h</u></li>`).join('')}</ul>
    </section>`,
    // ---------------------------------------------------------------- VEHICLE page
    power: /* html */ `
    <section class="panel t1 power panel-in" data-pg="veh" style="--d:.35s" data-sn="PT-HX2 · E-REV 1.5T + 220 kW">
      ${ph('POWERTRAIN', 'PT·02', `${SYNC}<span class="tag live" id="pt-mode">HYBRID</span>`)}
      <div class="pt-body">
        <div class="pt-g"><svg viewBox="0 0 160 132"><path class="ab" d="${arc(80, 72, 62)}"/><path class="av" id="pt-rpm-a" d="${arc(80, 72, 62)}" pathLength="100"/><g class="tk">${rpmTicks}</g><g class="tx">${rpmLbl}</g></svg>
          <div class="pt-mid"><b id="pt-rpm">0</b><small>RPM ×1000</small></div><small class="pt-cap">ICE · RANGE EXT</small></div>
        <div class="pt-c">
          <div class="gear"><span class="dim">P R N</span><b>D</b><span class="dim">S</span></div>
          <div class="pt-spd"><b id="pt-spd" class="lv">0</b><u>km/h</u></div>
          <div class="pt-tags"><span class="tag" id="pt-drv">ECO+</span><span class="tag dim">AWD</span></div>
        </div>
        <div class="pt-g"><svg viewBox="0 0 160 132"><path class="ab" d="${arc(80, 72, 62)}"/><path class="av" id="pt-kw-a" d="${arc(80, 72, 62)}" pathLength="100"/><g class="tk">${kwTicks}</g><g class="tx">${kwLbl}</g></svg>
          <div class="pt-mid"><b id="pt-kw">0</b><small>MOTOR kW</small></div><small class="pt-cap" id="pt-kwcap">TRACTION</small></div>
      </div>
      <div class="pt-tiles">
        <div class="wide"><small>TORQUE SPLIT F / R</small><div class="split"><i id="pt-split"></i></div><span class="mono"><b id="pt-f">38</b> / <b id="pt-r">62</b></span></div>
        <div><small>REGEN</small>${seg('pt-regen', 5, 'green')}<span class="mono">LVL <b id="pt-rl">2</b></span></div>
        <div><small>COOLANT</small><span><b id="pt-cool">88</b><u>°C</u></span></div>
        <div><small>BRAKE</small><span><b id="pt-brk">142</b><u>°C</u></span></div>
        <div><small>INVERTER</small><span><b id="pt-inv">54</b><u>°C</u></span></div>
        <div><small>12V BUS</small><span><b id="pt-12v">13.8</b><u>V</u></span></div>
      </div>
    </section>`,
    energy: /* html */ `
    <section class="panel t2 energy panel-in" data-pg="veh" style="--d:.45s" data-sn="BMS-18.4 kWh · TANK 45 L">
      ${ph('ENERGY · HYBRID', 'NRG·02', `${SYNC}<span class="mono dim">RON 95 · Li-NMC</span>`)}
      <div class="en-top">
        <div class="en-g"><div class="en-h"><span class="amber">${ic('drop')}</span><small>FUEL</small><b id="en-fuel">31.4</b><u>/ 45.0 L</u></div>${seg('en-fuel-s', 30, 'amber')}<span class="mono">ICE RANGE <b id="en-rice">412</b> km</span></div>
        <div class="en-g"><div class="en-h"><span class="green">${ic('battery')}</span><small>BATTERY</small><b id="en-soc">78.2</b><u>% SoC</u></div>${seg('en-soc-s', 30, 'green')}<span class="mono">EV RANGE <b id="en-rev">96</b> km</span></div>
        <div class="en-tot"><small>TOTAL RANGE</small><b id="en-rng" class="lv">508</b><u>km</u></div>
      </div>
      <div class="en-flow" id="en-flow">
        <span class="nd" id="nd-ice">ICE<small>1.5T</small></span><i class="ln" id="ln-0"></i><span class="nd" id="nd-gen">GEN<small>90 kW</small></span><i class="ln" id="ln-1"></i>
        <span class="nd" id="nd-bat">BATT<small id="nd-batk">+0 kW</small></span><i class="ln" id="ln-2"></i><span class="nd" id="nd-mot">MOTOR<small>2×110</small></span><i class="ln" id="ln-3"></i><span class="nd" id="nd-whl">WHEELS<small>AWD</small></span>
      </div>
      <div class="en-stats">
        <div><small>FUEL USE</small><span><b id="en-l100">0.0</b><u>L/100km</u></span></div>
        <div><small>ELEC USE</small><span><b id="en-kwh">14.8</b><u>kWh/100</u></span></div>
        <div><small>CO₂</small><span><b id="en-co2">0</b><u>g/km</u></span></div>
        <div><small>ODOMETER</small><span><b id="en-odo">48,213.7</b><u>km</u></span></div>
        <div><small>TRIP A</small><span><b id="en-trip">12.40</b><u>km</u></span></div>
        <div><small>TRIP B</small><span><b>1,204</b><u>km</u></span></div>
      </div>
    </section>`,
    chassis: /* html */ `
    <section class="panel t2 m chassis panel-in" data-pg="veh" style="--d:.55s" data-sn="TPMS · 433 MHz · 4/4 OK">
      ${ph('CHASSIS / TYRES', 'CHS·04', `${SYNC}<span class="mono dim">NOMINAL 240 kPa</span>`)}
      <div class="ch-body">
        <svg class="ch-svg" viewBox="0 0 416 214" width="416" height="214">
          <path class="ld" d="M130 40H176M130 164H176M286 40H240M286 164H240"/>
          <path class="cb" d="M184 14H232L250 40V178L236 204H180L166 178V40Z"/>
          <path class="cg" d="M176 70H240M176 150H240M208 14V204"/>
          <path class="cw" d="M184 52H232L238 96H178ZM180 150H236L232 176H184Z"/>
          <g id="whl-fl" class="whl"><rect x="166" y="24" width="12" height="32" rx="1"/></g><g id="whl-fr" class="whl"><rect x="238" y="24" width="12" height="32" rx="1"/></g>
          <g id="whl-rl" class="whl"><rect x="166" y="148" width="12" height="32" rx="1"/></g><g id="whl-rr" class="whl"><rect x="238" y="148" width="12" height="32" rx="1"/></g>
          <path class="ax" d="M178 40H238M178 164H238"/>
        </svg>
        ${tyre('fl', 'tl')}${tyre('fr', 'tr')}${tyre('rl', 'bl')}${tyre('rr', 'br')}
      </div>
      <div class="ch-tiles">
        <div><small>BRAKE F</small><span><b id="ch-bf">182</b><u>°C</u></span></div><div><small>BRAKE R</small><span><b id="ch-br">140</b><u>°C</u></span></div>
        <div><small>STEER</small><span><b id="ch-st">+0.0</b><u>deg</u></span></div><div><small>YAW RATE</small><span><b id="ch-yaw">0.0</b><u>°/s</u></span></div><div><small>RIDE</small><span><b id="ch-rh">142</b><u>mm</u></span></div>
      </div>
    </section>`,
  };
}
export const FEATURE_HTML = template;

export function createFeatures(root) {
  const E = new Proxy({}, { get: (o, k) => (o[k] ??= document.getElementById(k)) });
  const txt = (el, s) => { if (el && el._s !== s) { el._s = s; el.textContent = s; } };
  const setTf = (el, s) => { if (el && el._tf !== s) { el._tf = s; el.style.transform = s; } };
  const bar = (el, f) => setTf(el, `scaleX(${clamp(f, 0, 1).toFixed(3)})`);
  const css = (el, k, v) => { if (el && el['_' + k] !== v) { el['_' + k] = v; el.style.setProperty(k, v); } };
  const segSet = (el, f) => {
    if (!el) return;
    const n = +el.dataset.n, k = Math.round(clamp(f, 0, 1) * n);
    if (el._k !== k) { el._k = k; el.firstChild.style.clipPath = `inset(0 ${(((n - k) * 6) / (n * 6 - 2)) * 100}% 0 0)`; }
  };
  const dash = (el, a, b = 0) => { const s = `${clamp(a, 0, 100).toFixed(1)} 100`, o = (-b).toFixed(1); if (el && (el._d !== s || el._o !== o)) { el._d = s; el._o = o; el.style.strokeDasharray = s; el.style.strokeDashoffset = o; } };
  const d7 = (el, d) => {
    if (!el || el._d === d) return;
    el._d = d;
    const on = d === null ? '' : DIGITS[d];
    for (const p of el.children) p.classList.toggle('on', on.includes(p.dataset.s));
  };

  let ctx = null, roadName = () => '', getTraffic = () => undefined;
  const V = new THREE.Vector3();

  // ---------------------------------------------------------------- air quality
  const pw = Object.fromEntries(POLL.map(([k, , , v, a, b, st]) => [k, walker(v, a, b, st)]));
  const pv = {};
  const stW = STATIONS.map(([, o]) => walker(o, o - 12, o + 12, 0.6));
  const aqHist = Array.from({ length: 48 }, (_, i) => 60 + 14 * Math.sin(i / 7) + Math.random() * 6);
  let aqT = 0;
  function aqUpdate(edt) {
    let best = 0, dom = 'pm25';
    for (const [k, , , , , , , who] of POLL) {
      const v = (pv[k] = pw[k]());
      const ai = subAqi(k, v);
      if (ai > best) { best = ai; dom = k; }
      txt(E['aq-v-' + k], k === 'co' ? v.toFixed(2) : v.toFixed(1));
      const f = v / who;
      bar(E['aq-b-' + k], f / 2); // track spans 0..2x the WHO guideline, the tick marks 1x
      css(E['aq-b-' + k], '--bc', f > 1 ? '#ff9a3c' : '#3ee89c');
      txt(E['aq-p-' + k], Math.round(f * 100) + '%');
      txt(E['aq-i-' + k], String(ai));
      css(E['aq-i-' + k], '--cc', aqCat(ai)[2]);
    }
    const cat = aqCat(best);
    txt(E['aq-v'], String(best));
    txt(E['aq-cat'], cat[1]);
    css(E['aq-v']?.closest('.aq'), '--aqc', cat[2]);
    txt(E['aq-dom'], POLL.find((p) => p[0] === dom)[1]);
    txt(E['aq-adv'], cat[3]);
    // marker: 6 equal ramp segments with piecewise scale
    const edges = [0, 50, 100, 150, 200, 300, 500];
    let seg0 = 0; while (seg0 < 5 && best > edges[seg0 + 1]) seg0++;
    const pos = (seg0 + (best - edges[seg0]) / (edges[seg0 + 1] - edges[seg0])) / 6;
    setTf(E['aq-mk'], `translateX(${(pos * 100).toFixed(1)}%)`);
    aqT += edt;
    if (aqT > 2.5) { aqT = 0; aqHist.shift(); aqHist.push(best); }
    E['aq-tr']?.setAttribute('d', 'M' + aqHist.map((v, i) => `${((i / 47) * 150).toFixed(1)},${(26 - clamp(v / 100, 0, 1) * 26).toFixed(1)}`).join('L'));
    STATIONS.forEach((_, i) => {
      const v = Math.round(clamp(best + stW[i](), 5, 300));
      txt(E['aq-s-' + i], String(v));
      css(E['aq-sc-' + i], 'background', aqCat(v)[2]);
      bar(E['aq-sb-' + i], v / 150);
    });
  }

  // ---------------------------------------------------------------- power grid
  const gW = GRID_N.map((n) => walker(n[4] || 75, Math.max(20, (n[4] || 75) - 18), Math.min(99, (n[4] || 75) + 8), 0.8));
  const hzW = walker(50.02, 49.95, 50.06, 0.004), solW = walker(71, 55, 82, 0.4);
  function gridUpdate() {
    let tot = 0;
    GRID_N.forEach((n, i) => {
      const v = gW[i]();
      tot += i ? v : 0;
      txt(E['gv-' + i], Math.round(v) + '%');
      dash(E['gl-' + i], v);
      E['gn-' + i]?.classList.toggle('hot', v > 88);
      E['gn-' + i]?.classList.toggle('warm', v > 75 && v <= 88);
    });
    const load = 2.4 + tot / 100 * 0.42;
    txt(E['pg-load'], load.toFixed(2));
    txt(E['pg-res'], (5.6 - load).toFixed(2));
    txt(E['pg-hz'], hzW().toFixed(2));
    txt(E['pg-sol'], Math.round(solW()) + '');
  }

  // ---------------------------------------------------------------- river
  const tideH = (hrs) => 1.35 + 1.05 * Math.sin(((hrs - 3.2) / 12.42) * Math.PI * 2) + 0.18 * Math.sin((hrs / 23.9) * Math.PI * 2);
  const salW = walker(2.1, 1.6, 2.8, 0.03), tmpW = walker(29.4, 28.8, 30.2, 0.02), ntuW = walker(38, 30, 52, 0.4);
  let tideMin = -1;
  function riverUpdate(d) {
    const hrs = d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600;
    const lvl = tideH(hrs), dl = tideH(hrs + 0.05) - lvl;
    txt(E['rv-lvl'], (lvl >= 0 ? '+' : '') + lvl.toFixed(2));
    setTf(E['rv-fill'], `scaleY(${clamp(lvl / 3, 0, 1).toFixed(3)})`);
    const flood = dl > 0;
    txt(E['rv-ph'], flood ? 'FLOOD ▲' : 'EBB ▼');
    txt(E['rv-flow'], (0.25 + Math.abs(dl) * 12).toFixed(2));
    setTf(E['rv-arr'], `rotate(${flood ? 300 : 120}deg)`);
    txt(E['rv-sal'], salW().toFixed(1)); txt(E['rv-tmp'], tmpW().toFixed(1)); txt(E['rv-ntu'], String(Math.round(ntuW())));
    const y = (h) => 104 - (h / 3) * 104;
    E['rv-dot']?.setAttribute('cy', y(lvl).toFixed(1));
    if (d.getMinutes() !== tideMin) { // the 24 h window only moves once a minute
      tideMin = d.getMinutes();
      let p = '', hw = null, lw = null;
      for (let i = 0; i <= 96; i++) {
        const h = hrs - 6 + i * 0.25, v = tideH(h);
        p += `${i ? 'L' : 'M'}${((i / 96) * 232).toFixed(1)},${y(v).toFixed(1)}`;
        const a = tideH(h - 0.25), b = tideH(h + 0.25);
        if (h > hrs) { if (!hw && v > a && v >= b) hw = h; if (!lw && v < a && v <= b) lw = h; }
      }
      E['rv-curve']?.setAttribute('d', p);
      E['rv-area']?.setAttribute('d', p + 'L232,104L0,104Z');
      const fmt = (h) => (h == null ? '--:--' : `${pad(((h % 24) + 24) % 24)}:${pad((h % 1) * 60)}`);
      txt(E['rv-hw'], `HW ${fmt(hw)} · LW ${fmt(lw)} · DATUM HN-72`);
    }
  }

  // ---------------------------------------------------------------- airspace radar (live drones)
  const RR = 2400; // m
  let rdBg = null, rdG = null;
  const crafts = [];
  function radarBg() {
    const c = document.createElement('canvas'); c.width = c.height = 480;
    const g = c.getContext('2d'), m = 240, R = 228;
    const bg = g.createRadialGradient(m, m, 0, m, m, R); bg.addColorStop(0, 'rgba(10,40,40,.55)'); bg.addColorStop(1, 'rgba(2,8,10,.9)');
    g.fillStyle = bg; g.beginPath(); g.arc(m, m, R, 0, 7); g.fill();
    g.strokeStyle = 'rgba(62,232,156,0.22)'; g.lineWidth = 1.5;
    for (let k = 1; k <= 4; k++) { g.beginPath(); g.arc(m, m, (R * k) / 4, 0, 7); g.stroke(); }
    g.strokeStyle = 'rgba(62,232,156,0.12)';
    for (let a = 0; a < 360; a += 30) { const r = (a * Math.PI) / 180; g.beginPath(); g.moveTo(m, m); g.lineTo(m + Math.sin(r) * R, m - Math.cos(r) * R); g.stroke(); }
    g.strokeStyle = 'rgba(62,232,156,0.45)';
    for (let a = 0; a < 360; a += 5) { const r = (a * Math.PI) / 180, l = a % 30 === 0 ? 12 : 5; g.beginPath(); g.moveTo(m + Math.sin(r) * R, m - Math.cos(r) * R); g.lineTo(m + Math.sin(r) * (R - l), m - Math.cos(r) * (R - l)); g.stroke(); }
    g.fillStyle = 'rgba(160,240,200,0.75)'; g.font = '600 16px "JetBrains Mono", monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
    [['N', 0], ['E', 90], ['S', 180], ['W', 270]].forEach(([l, a]) => { const r = (a * Math.PI) / 180; g.fillText(l, m + Math.sin(r) * (R - 24), m - Math.cos(r) * (R - 24)); });
    g.font = '500 13px "JetBrains Mono", monospace'; g.fillStyle = 'rgba(62,232,156,0.5)'; g.textAlign = 'left';
    for (let k = 1; k <= 4; k++) g.fillText(((RR * k) / 4 / 1000).toFixed(1), m + 4, m - (R * k) / 4 + 10);
    // the route, faint
    if (ctx?.routePts) {
      g.strokeStyle = 'rgba(89,211,255,0.35)'; g.lineWidth = 2; g.beginPath();
      ctx.routePts.forEach((p, i) => { const x = m + (p.x / RR) * R, y = m + (p.z / RR) * R; i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke();
    }
    if (ctx?.pins) { g.fillStyle = 'rgba(255,200,120,0.6)'; for (const p of ctx.pins.pins) g.fillRect(m + (p.anchor.x / RR) * R - 2, m + (p.anchor.z / RR) * R - 2, 4, 4); }
    return c;
  }
  function drawRadar(t) {
    const c = E.radar; if (!c) return;
    const g = (rdG ??= c.getContext('2d')), m = 240, R = 228;
    rdBg ??= radarBg();
    g.clearRect(0, 0, 480, 480);
    g.drawImage(rdBg, 0, 0);
    const sw = ((t / 3) % 1) * Math.PI * 2; // sweep angle, clockwise from north
    g.save(); g.beginPath(); g.arc(m, m, R, 0, 7); g.clip();
    const cg = g.createConicGradient(sw - Math.PI / 2 - 1.2, m, m);
    cg.addColorStop(0, 'rgba(62,232,156,0)'); cg.addColorStop(1.2 / (Math.PI * 2), 'rgba(62,232,156,0.28)'); cg.addColorStop(1.2 / (Math.PI * 2) + 0.001, 'rgba(62,232,156,0)');
    g.fillStyle = cg; g.fillRect(0, 0, 480, 480);
    g.strokeStyle = 'rgba(120,255,190,0.85)'; g.lineWidth = 2; g.beginPath(); g.moveTo(m, m); g.lineTo(m + Math.sin(sw) * R, m - Math.cos(sw) * R); g.stroke();
    g.restore();
    g.font = '500 13px "JetBrains Mono", monospace'; g.textAlign = 'left'; g.textBaseline = 'middle';
    for (const cr of crafts) {
      const age = ((sw - cr.ang + Math.PI * 4) % (Math.PI * 2)) / (Math.PI * 2) * 3; // s since the beam passed
      const a = Math.exp(-age / 1.4);
      if (cr.r > RR) continue;
      const x = m + Math.sin(cr.ang) * (cr.r / RR) * R, y = m - Math.cos(cr.ang) * (cr.r / RR) * R;
      g.fillStyle = `rgba(255,120,220,${(0.25 + a * 0.75).toFixed(2)})`;
      g.beginPath(); g.moveTo(x, y - 6); g.lineTo(x + 6, y); g.lineTo(x, y + 6); g.lineTo(x - 6, y); g.closePath(); g.fill();
      if (a > 0.15 && cr.lbl) { g.fillStyle = `rgba(255,190,240,${a.toFixed(2)})`; g.fillText(`${cr.id} ${pad(cr.alt, 3)}`, x + 10, y - 6); }
    }
    // own ship (the car)
    const s = ctx.route.state, ox = m + (s.pos.x / RR) * R, oy = m + (s.pos.z / RR) * R, hd = Math.atan2(s.dir.x, -s.dir.z);
    g.save(); g.translate(ox, oy); g.rotate(hd); g.fillStyle = '#59d3ff'; g.beginPath(); g.moveTo(0, -9); g.lineTo(6, 7); g.lineTo(0, 3); g.lineTo(-6, 7); g.closePath(); g.fill(); g.restore();
  }
  function radarList() {
    const s = ctx.route.state;
    crafts.length = 0;
    ctx.craft.crafts.forEach((c, i) => {
      const p = c.body.position;
      crafts.push({ id: 'UAV-' + pad(i * 7 + 3), ang: Math.atan2(p.x, -p.z), r: Math.hypot(p.x, p.z), alt: p.y, brg: bearingOf(p.x, p.z), d: Math.hypot(p.x - s.pos.x, p.z - s.pos.z), vy: p.y - (c._py ?? p.y) });
      c._py = p.y;
    });
    const near = [...crafts].sort((a, b) => a.d - b.d);
    near.forEach((c, i) => (c.lbl = i < 5));
    const ul = E['rd-list'];
    if (ul) {
      const rows = near.slice(0, 7).map((c) => `<li><b>${c.id}</b><span>${pad(c.brg, 3)}°</span><span>${(c.r / 1000).toFixed(2)}</span><span>${pad(c.alt, 3)}<i class="${c.vy > 0.2 ? 'up' : c.vy < -0.2 ? 'dn' : ''}"></i></span></li>`).join('');
      if (ul._h !== rows) { ul._h = rows; ul.innerHTML = rows; }
    }
    txt(E['rd-n'], String(crafts.length));
    txt(E['rd-c'], near[0] ? `${near[0].id.slice(4)} · ${Math.round(near[0].d)}m` : '--');
  }

  // ---------------------------------------------------------------- RF spectrum + waterfall
  const NB = 412, spec = new Float32Array(NB), peak = new Float32Array(NB);
  const LUT = (() => {
    const c = new Uint8ClampedArray(256 * 3), stops = [[0, 1, 4, 10], [0.35, 6, 40, 90], [0.6, 30, 170, 220], [0.8, 240, 220, 90], [1, 255, 255, 255]];
    for (let i = 0; i < 256; i++) {
      const f = i / 255; let k = 0; while (k < stops.length - 2 && f > stops[k + 1][0]) k++;
      const [f0, ...a] = stops[k], [f1, ...b] = stops[k + 1], u = (f - f0) / (f1 - f0);
      for (let j = 0; j < 3; j++) c[i * 3 + j] = a[j] + (b[j] - a[j]) * u;
    }
    return c;
  })();
  let wfG = null, spG = null, wfRow = null;
  function rfStep(t) {
    const wf = E['rf-wf'], sp = E['rf-spec']; if (!wf || !sp) return;
    wfG ??= wf.getContext('2d'); spG ??= sp.getContext('2d');
    wfRow ??= wfG.createImageData(NB, 1);
    const chirp = ((t * 30) % NB);
    const burst = Math.sin(t * 1.7) > 0.6;
    for (let i = 0; i < NB; i++) {
      let v = 0.12 + Math.random() * 0.1;
      v += 0.75 * Math.exp(-(((i - 206) / 2.2) ** 2)) * (0.85 + Math.random() * 0.15); // 1420.4 MHz carrier
      v += 0.45 * Math.exp(-(((i - 96) / 6) ** 2));
      v += 0.35 * Math.exp(-(((i - 318) / 3) ** 2)) * (0.5 + 0.5 * Math.sin(t * 3));
      v += 0.5 * Math.exp(-(((i - chirp) / 4) ** 2));
      if (burst) v += 0.4 * Math.exp(-(((i - 260) / 14) ** 2)) * Math.random();
      spec[i] = Math.min(1, v);
      peak[i] = Math.max(spec[i], peak[i] * 0.985);
      const ci = (spec[i] * 255) | 0, o = i * 4;
      wfRow.data[o] = LUT[ci * 3]; wfRow.data[o + 1] = LUT[ci * 3 + 1]; wfRow.data[o + 2] = LUT[ci * 3 + 2]; wfRow.data[o + 3] = 255;
    }
    wfG.drawImage(wf, 0, 0, NB, 99, 0, 1, NB, 99);
    wfG.putImageData(wfRow, 0, 0);
    const W = sp.width, H = sp.height, sx = W / NB;
    spG.clearRect(0, 0, W, H);
    spG.fillStyle = 'rgba(130,190,235,0.08)';
    for (let k = 1; k < 4; k++) spG.fillRect(0, Math.round((H * k) / 4), W, 1);
    for (let k = 1; k < 8; k++) spG.fillRect(Math.round((W * k) / 8), 0, 1, H);
    spG.beginPath(); spG.moveTo(0, H);
    for (let i = 0; i < NB; i++) spG.lineTo(i * sx, H - spec[i] * (H - 6));
    spG.lineTo(W, H); spG.closePath();
    spG.fillStyle = 'rgba(89,211,255,0.16)'; spG.fill();
    spG.strokeStyle = 'rgba(120,225,255,0.9)'; spG.lineWidth = 1.5; spG.stroke();
    spG.strokeStyle = 'rgba(255,180,77,0.55)'; spG.lineWidth = 1; spG.beginPath();
    for (let i = 0; i < NB; i += 2) i ? spG.lineTo(i * sx, H - peak[i] * (H - 6)) : spG.moveTo(0, H - peak[0] * (H - 6));
    spG.stroke();
    spG.fillStyle = '#59d3ff'; const mx = 206 * sx; spG.beginPath(); spG.moveTo(mx, 2); spG.lineTo(mx - 6, -6 + 14); spG.lineTo(mx + 6, 8); spG.closePath(); spG.fill();
  }

  // ---------------------------------------------------------------- spire structural health
  const swayH = Array.from({ length: 80 }, () => 18);
  const strainW = Array.from({ length: 8 }, (_, i) => walker(80 + i * 22, 40 + i * 16, 140 + i * 30, 2));
  const wdW = walker(41, 28, 62, 0.5);
  function spireUpdate(t) {
    const wind = wdW();
    const sway = 0.12 + wind * 0.0025 + 0.04 * Math.sin(t * 1.13);
    txt(E['sp-sw'], sway.toFixed(2)); txt(E['sp-wd'], String(Math.round(wind)));
    for (let i = 0; i < 8; i++) {
      const v = strainW[i]();
      txt(E['sp-v-' + i], pad(v, 3));
      bar(E['sp-b-' + i], v / 400);
      const el = E['sp-s-' + i];
      el?.classList.toggle('warm', v > 260); el?.classList.toggle('hot', v > 330);
    }
    const ang = Math.sin(t * 1.13 * Math.PI * 2 * 0.18) * sway * 2.2;
    setTf(E['sp-g'], `rotate(${ang.toFixed(2)}deg)`);
    swayH.shift(); swayH.push(18 - ang * 22);
    E['sp-tr']?.setAttribute('d', 'M' + swayH.map((v, i) => `${((i / 79) * 300).toFixed(1)},${clamp(v, 1, 35).toFixed(1)}`).join('L'));
    txt(E['sp-int'], (99.4 - wind * 0.004).toFixed(1));
  }

  // ---------------------------------------------------------------- traffic signals (scene: ctx.signals, else mock)
  let mock = null;
  function mockSignals() {
    const curve = ctx.route.curve, L = ctx.route.state.length;
    const list = [0.16, 0.33, 0.52, 0.71, 0.88].map((u, i) => { const p = curve.getPointAt(u); return { id: 'SIG-' + pad(i + 1), u, x: p.x, z: p.z, name: roadName(p.x, p.z) || 'JUNCTION ' + pad(i + 1), off: i * 17 }; });
    const st = (i, t) => {
      const red = 30, green = 26, amber = 4, cycle = 60, k = (t + list[i].off) % cycle;
      if (k < red) return { color: 'red', remain: red - k, cycle, green, amber, red };
      if (k < red + green) return { color: 'green', remain: red + green - k, cycle, green, amber, red };
      return { color: 'amber', remain: cycle - k, cycle, green, amber, red };
    };
    return { list, state: st, L };
  }
  function sigRead(t) {
    const S = ctx.signals, s = ctx.route.state;
    if (S && 'ahead' in S) {
      const mk = (a) => a && { ...a, x: S.list?.[a.i]?.x ?? 0, z: S.list?.[a.i]?.z ?? 0, name: a.name || S.list?.[a.i]?.name || 'SIG-' + pad(a.i + 1), st: S.state(a.i, t) };
      const up = (S.upcoming || []).map(mk);
      return { ahead: mk(S.ahead), upcoming: up, stopped: !!s.stopped, live: true };
    }
    mock ??= mockSignals();
    const ups = mock.list.map((g, i) => ({ i, g, du: g.u - s.progress })).filter((o) => o.du > 0).slice(0, 4).map(({ i, g, du }) => {
      const st = mock.state(i, t);
      return { i, dist: du * mock.L, color: st.color, remain: st.remain, name: g.name, x: g.x, z: g.z, st };
    });
    return { ahead: ups[0] || null, upcoming: ups, stopped: false, live: false };
  }
  const SIGC = { red: '#ff4b4b', amber: '#ffb44d', green: '#3ee89c' };
  let sig = { ahead: null, upcoming: [], stopped: false };
  const qCache = new Map();
  let qT = 0;
  function queueOf(u, t) {
    if (!u) return null;
    const T = sig.live ? getTraffic() : null;
    if (T?.queueAt) return qCache.get(u.i) ?? null;
    // model: queues build through the red, discharge through the green
    const st = u.st;
    return st.color === 'red' ? Math.round((st.red - st.remain) * 0.45 + 2) : st.color === 'amber' ? 3 : Math.max(0, Math.round(st.remain * 0.12 - 1));
  }
  function signalUpdate(t, spdKmh) {
    sig = sigRead(t);
    const T = sig.live ? getTraffic() : null;
    if (T?.queueAt && t - qT > 0.5) {
      qT = t;
      for (const u of sig.upcoming.slice(0, 4)) qCache.set(u.i, trafficQueue(T, u.i));
    }
    const a = sig.ahead, panel = E['sg-ph']?.closest('.signal');
    if (!a) {
      txt(E['sg-ph'], 'NO SIGNAL'); d7(E['sg-d0'], null); d7(E['sg-d1'], null); txt(E['sg-dist'], '---'); txt(E['sg-name'], 'CLEAR TO DESTINATION'); txt(E['sg-adv'], 'NO CONTROLLED JUNCTIONS AHEAD');
      css(panel, '--ph', '#59d3ff'); panel?.classList.remove('alert');
      return sig;
    }
    const st = a.st, col = SIGC[st.color], rem = Math.max(0, Math.ceil(st.remain));
    css(panel, '--ph', col);
    txt(E['sg-ph'], st.color === 'red' ? 'RED · STOP' : st.color === 'amber' ? 'AMBER · CLEAR' : 'GREEN · GO');
    d7(E['sg-d0'], Math.floor(Math.min(99, rem) / 10)); d7(E['sg-d1'], Math.min(99, rem) % 10);
    const phaseDur = st[st.color] || st.cycle;
    dash(E['sg-arc'], (st.remain / phaseDur) * 100);
    txt(E['sg-dist'], String(Math.round(a.dist)));
    txt(E['sg-name'], a.name.slice(0, 22));
    const q0 = queueOf(a, t);
    txt(E['sg-q'], q0 == null ? '--' : String(q0));
    const pos = st.color === 'red' ? st.red - st.remain : st.color === 'green' ? st.red + st.green - st.remain : st.red + st.green + st.amber - st.remain;
    setTf(E['sg-cur'], `translateX(${((pos / st.cycle) * 100).toFixed(1)}%)`);
    const tl = E['sg-tl'];
    if (tl && tl._c !== st.cycle + '/' + st.red + '/' + st.green) { tl._c = st.cycle + '/' + st.red + '/' + st.green; tl.style.gridTemplateColumns = `${st.red}fr ${st.green}fr ${st.amber}fr`; }
    txt(E['sg-cyc'], `CYCLE ${Math.round(st.cycle)}s · ${sig.live ? 'SPaT LIVE' : 'SPaT SIM'}`);
    txt(E['sg-split'], `R${Math.round(st.red)} G${Math.round(st.green)} A${Math.round(st.amber)}`);
    // GLOSA: green light optimal speed advisory
    const v = spdKmh / 3.6, d = a.dist;
    let adv, ok = true;
    if (sig.stopped) { adv = `HOLD · RED PHASE ${mmss(rem)}`; ok = false; }
    else if (st.color === 'green') {
      const need = d / Math.max(st.remain, 0.1) * 3.6;
      if (need <= 50) adv = `HOLD ≥ ${Math.max(20, Math.ceil(need))} km/h · MAKE THE GREEN`;
      else { adv = 'GREEN ENDS FIRST · PREPARE TO STOP'; ok = false; }
    } else {
      const wait = st.color === 'amber' ? st.remain + st.red : st.remain;
      const vmax = (d / Math.max(wait, 0.1)) * 3.6;
      if (vmax >= 15) adv = `EASE TO ${Math.min(50, Math.floor(vmax))} km/h · ARRIVE ON GREEN`;
      else { adv = `STOP AHEAD · ${st.color.toUpperCase()} ${mmss(rem)}`; ok = false; }
    }
    // green wave: at the current speed every one of the next signals is green on arrival
    const wave = v > 3 && sig.upcoming.length >= 2 && sig.upcoming.every((u) => {
      const tt = u.dist / v, s2 = u.st, ph0 = u.st.color === 'red' ? s2.red - s2.remain : u.st.color === 'green' ? s2.red + s2.green - s2.remain : s2.red + s2.green + s2.amber - s2.remain;
      const k = (ph0 + tt) % s2.cycle;
      return k >= s2.red && k < s2.red + s2.green;
    });
    if (wave && !sig.stopped) adv = `GREEN WAVE · ${sig.upcoming.length} SIGNALS · HOLD ${Math.round(spdKmh)} km/h`;
    txt(E['sg-adv'], adv);
    E['sg-glosa']?.classList.toggle('ok', ok); E['sg-glosa']?.classList.toggle('wave', !!wave && !sig.stopped);
    panel?.classList.toggle('alert', st.color === 'red' && (sig.stopped || d < 160));
    for (let k = 0; k < 3; k++) {
      const u = sig.upcoming[k + 1];
      txt(E['sgl-n-' + k], u ? u.name.slice(0, 13) : '--');
      txt(E['sgl-d-' + k], u ? (u.dist >= 1000 ? (u.dist / 1000).toFixed(1) + 'k' : Math.round(u.dist) + 'm') : '');
      txt(E['sgl-t-' + k], u ? pad(Math.ceil(u.st.remain)) : '');
      const qk = queueOf(u, t);
      txt(E['sgl-q-' + k], u && qk != null ? 'Q' + qk : '');
      css(E['sgl-c-' + k], 'background', u ? SIGC[u.st.color] : 'transparent');
    }
    return sig;
  }

  // ---------------------------------------------------------------- road network readout (live sim, else model)
  const rnW = { n: walker(2980, 2900, 3050, 6), s: walker(420, 300, 620, 12), r: walker(240, 160, 330, 8), v: walker(21, 14, 28, 0.4) };
  const RN_MOCK = { trunk: [180, 34], primary: [620, 26], secondary: [710, 22], tertiary: [640, 18], residential: [830, 12] };
  function roadnetUpdate(ts) {
    const T = getTraffic(), live = !!ts;
    const n = live ? ts.count : Math.round(rnW.n()), stp = live ? ts.stopped : Math.round(rnW.s()), red = live ? ts.atRed : Math.round(rnW.r());
    const v = live ? ts.avgKmh : rnW.v(), cong = live ? ts.congestion : stp / n;
    txt(E['rn-tag'], live ? 'LIVE SIM' : 'MODEL');
    E['rn-tag']?.classList.toggle('live', live);
    txt(E['rn-n'], thousands(n)); txt(E['rn-s'], thousands(stp)); txt(E['rn-r'], thousands(red)); txt(E['rn-v'], v.toFixed(1));
    txt(E['rn-c'], String(Math.round(cong * 100))); segSet(E['rn-cs'], cong);
    const bc = T?.byClass;
    for (const c of CLASSES) {
      const o = bc?.[c], cnt = o ? o.count : Math.round(RN_MOCK[c][0] * n / 2980), kmh = o ? o.avgSpeedKmh : RN_MOCK[c][1] * (v / 21);
      txt(E['rn-cn-' + c], thousands(cnt));
      txt(E['rn-cv-' + c], kmh.toFixed(1));
      bar(E['rn-cb-' + c], kmh / 50);
      const el = E['rn-cb-' + c];
      const lv = kmh < 8 ? 'jam' : kmh < 16 ? 'slow' : '';
      if (el && el._lv !== lv) { el._lv = lv; el.className = lv; }
    }
  }

  // ---------------------------------------------------------------- vehicle model (powertrain / energy / chassis)
  const car = { spd: 0, rpm: 0, kw: 0, soc: 78.2, fuel: 31.4, odo: 48213.7, trip: 12.4, eng: false, regen: 2, prevSpd: 0, prevHd: null, yaw: 0 };
  const coolW = walker(88, 84, 94, 0.15), invW = walker(54, 48, 64, 0.2), v12W = walker(13.8, 13.5, 14.2, 0.02), splitW = walker(38, 30, 46, 0.4);
  const TY = ['fl', 'fr', 'rl', 'rr'];
  const tyP = TY.map((k) => walker(k === 'rl' ? 226 : 240, k === 'rl' ? 220 : 234, k === 'rl' ? 232 : 246, 0.4));
  const tyWear = [12, 11, 17, 14];
  let tyT = TY.map(() => 36);
  function vehicleUpdate(edt, info) {
    const s = ctx.route.state;
    const spd = info.speed;
    const acc = (spd - car.prevSpd) / Math.max(edt, 0.05); car.prevSpd = spd;
    car.kw += (clamp(acc * 14 + spd * 0.6, -60, 220) - car.kw) * 0.35;
    if (car.soc < 72) car.eng = true; else if (car.soc > 80) car.eng = false;
    car.rpm += ((car.eng ? 2400 + Math.max(0, car.kw) * 6 : 0) - car.rpm) * 0.3;
    car.soc = clamp(car.soc - (car.kw * edt) / 3600 / 18.4 * 100 * 25 + (car.eng ? (60 * edt) / 3600 / 18.4 * 100 * 25 : 0), 20, 95);
    car.fuel = Math.max(4, car.fuel - (car.eng ? 0.0004 * edt * 25 : 0));
    car.odo += (spd / 3600) * edt; car.trip += (spd / 3600) * edt;
    const hd = bearingOf(s.dir.x, s.dir.z);
    if (car.prevHd !== null) { let d = hd - car.prevHd; d = ((d + 540) % 360) - 180; car.yaw += (d / Math.max(edt, 0.05) - car.yaw) * 0.4; }
    car.prevHd = hd;
    if (info.page !== 'veh') return;
    // powertrain
    txt(E['pt-rpm'], (car.rpm / 1000).toFixed(1));
    dash(E['pt-rpm-a'], (car.rpm / 7000) * 100);
    txt(E['pt-kw'], String(Math.round(car.kw)));
    const z = (60 / 280) * 100, kf = (car.kw / 280) * 100;
    car.kw >= 0 ? dash(E['pt-kw-a'], kf, z) : dash(E['pt-kw-a'], -kf, z + kf);
    E['pt-kw-a']?.classList.toggle('regen', car.kw < 0);
    txt(E['pt-kwcap'], car.kw < -2 ? 'REGEN · CHARGING' : 'TRACTION');
    txt(E['pt-spd'], String(Math.round(spd)));
    txt(E['pt-mode'], car.eng ? 'HYBRID · ICE ON' : 'EV MODE');
    txt(E['pt-drv'], spd < 1 ? 'HOLD' : car.kw < 0 ? 'REGEN' : 'ECO+');
    const sp = splitW(); setTf(E['pt-split'], `scaleX(${(sp / 100).toFixed(3)})`); txt(E['pt-f'], String(Math.round(sp))); txt(E['pt-r'], String(100 - Math.round(sp)));
    car.regen = car.kw < -20 ? 4 : car.kw < -5 ? 3 : 2; segSet(E['pt-regen'], car.regen / 5); txt(E['pt-rl'], String(car.regen));
    txt(E['pt-cool'], String(Math.round(coolW()))); txt(E['pt-inv'], String(Math.round(invW()))); txt(E['pt-12v'], v12W().toFixed(1));
    txt(E['pt-brk'], String(Math.round(120 + Math.max(0, -car.kw) * 1.4 + (spd < 1 ? 40 : 0))));
    // energy
    txt(E['en-fuel'], car.fuel.toFixed(1)); segSet(E['en-fuel-s'], car.fuel / 45);
    txt(E['en-soc'], car.soc.toFixed(1)); segSet(E['en-soc-s'], car.soc / 100);
    const rice = car.fuel / 4.1 * 100 / 1.8, rev = car.soc * 1.23;
    txt(E['en-rice'], String(Math.round(rice))); txt(E['en-rev'], String(Math.round(rev))); txt(E['en-rng'], String(Math.round(rice + rev)));
    const l100 = car.eng && spd > 1 ? 3.2 + Math.max(0, car.kw) * 0.03 : 0;
    txt(E['en-l100'], l100.toFixed(1)); txt(E['en-co2'], String(Math.round(l100 * 23.2)));
    txt(E['en-kwh'], (12 + Math.max(0, car.kw) * 0.05).toFixed(1));
    txt(E['en-odo'], car.odo.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })); txt(E['en-trip'], car.trip.toFixed(2));
    const batK = Math.round((car.eng ? 60 : 0) - car.kw);
    txt(E['nd-batk'], (batK >= 0 ? '+' : '') + batK + ' kW');
    const fl = E['en-flow'];
    if (fl) {
      fl.classList.toggle('eng', car.eng); fl.classList.toggle('regen', car.kw < -2); fl.classList.toggle('drive', car.kw > 2);
    }
    // chassis
    const steer = clamp(car.yaw * 0.9, -30, 30);
    txt(E['ch-st'], (steer >= 0 ? '+' : '') + steer.toFixed(1)); txt(E['ch-yaw'], Math.abs(car.yaw).toFixed(1));
    setTf(E['whl-fl'], `rotate(${steer.toFixed(1)}deg)`); setTf(E['whl-fr'], `rotate(${steer.toFixed(1)}deg)`);
    txt(E['ch-bf'], String(Math.round(140 + Math.max(0, -car.kw) * 1.6 + (spd < 1 ? 50 : 0)))); txt(E['ch-br'], String(Math.round(110 + Math.max(0, -car.kw))));
    txt(E['ch-rh'], String(Math.round(142 - spd * 0.08)));
    TY.forEach((k, i) => {
      const p = tyP[i]();
      tyT[i] += ((34 + spd * 0.12 + (i < 2 ? 2 : 0)) - tyT[i]) * 0.05;
      txt(E['ty-kpa-' + k], String(Math.round(p)));
      txt(E['ty-psi-' + k], (p * 0.145038).toFixed(1) + ' psi');
      txt(E['ty-t-' + k], String(Math.round(tyT[i])));
      txt(E['ty-w-' + k], String(tyWear[i]));
      bar(E['ty-wb-' + k], tyWear[i] / 100);
      const dev = Math.abs(p - 240), lvl = dev > 16 ? 'bad' : dev > 9 ? 'warn' : 'ok';
      const el = E['ty-' + k];
      if (el && el._l !== lvl) { el._l = lvl; el.classList.remove('ok', 'warn', 'bad'); el.classList.add(lvl); E['whl-' + k]?.classList.remove('ok', 'warn', 'bad'); E['whl-' + k]?.classList.add(lvl); }
      txt(E['ty-s-' + k], lvl === 'ok' ? 'OK' : lvl === 'warn' ? 'LOW' : 'CHECK');
    });
  }

  return {
    attach(c, rn, getT) { ctx = c; roadName = rn; getTraffic = getT || (() => undefined); },
    get signal() { return sig; },
    car,
    /** 10 Hz: live countdowns */
    fast(t, info) { return signalUpdate(t, info.speed); },
    /** 5 Hz: data panels (only the visible page writes to the DOM) */
    slow(edt, info) {
      vehicleUpdate(edt, info);
      if (info.page !== 'nav') roadnetUpdate(info.traffic);
      if (info.page === 'city') {
        aqUpdate(edt); gridUpdate(); riverUpdate(new Date()); radarList(); spireUpdate(info.t);
        txt(E['rf-dbm'], String(-90 + Math.round(Math.random() * 6))); txt(E['rf-snr'], String(12 + Math.round(Math.random() * 5)));
        txt(E['rf-tri'], Math.random() > 0.8 ? 'TRIANGULATING 4/4 · FIX ±80 m' : 'TRIANGULATING 3/4');
      }
    },
    /** per frame, throttled internally */
    draw(t, frameN, page) {
      if (page !== 'city') return;
      if (frameN % 3 === 0) drawRadar(t);
      if (frameN % 4 === 1) rfStep(t);
    },
  };
}

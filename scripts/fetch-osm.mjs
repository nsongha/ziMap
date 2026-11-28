// One-shot: pull District 1 (Saigon) from Overpass and bake it into public/city.json
// as compact local-meter coordinates. Run: npm run fetch-osm
//   node scripts/fetch-osm.mjs --signals-only   -> only (re)bake traffic signals into the existing city.json
import { readFileSync, writeFileSync } from 'node:fs';

const LAT0 = 10.7716, LON0 = 106.7044; // Bitexco = scene origin (the "Central Spire")
const BBOX = [10.7556, 106.6880, 10.7876, 106.7208]; // S, W, N, E (~1.75 km around origin)
const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
const KZ = 110540;
const SIGNALS_ONLY = process.argv.includes('--signals-only');
const CITY = new URL('../public/city.json', import.meta.url);

const SIGNALS_Q = `node["highway"="traffic_signals"](${BBOX});`;
const q = SIGNALS_ONLY ? `[out:json][timeout:60];\n${SIGNALS_Q}\nout;` : `[out:json][timeout:90];
(
  way["building"](${BBOX});
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link|living_street|service)$"](${BBOX});
  way["waterway"~"^(river|canal)$"](${BBOX});
  way["natural"="water"](${BBOX});
  way["leisure"="park"](${BBOX});
  ${SIGNALS_Q}
);
out geom;`;

const MIRRORS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
let data;
for (let attempt = 0; attempt < 6 && !data; attempt++) {
  const url = MIRRORS[attempt % MIRRORS.length];
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'zimap-demo/0.1' },
      body: 'data=' + encodeURIComponent(q),
    });
    if (!res.ok) throw new Error(res.status + ' ' + (await res.text()).slice(0, 120));
    data = await res.json();
  } catch (e) {
    console.warn(`[${url}] ${e.message} — retrying`);
    await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
  }
}
if (!data) throw new Error('All Overpass mirrors failed');

const r1 = (v) => Math.round(v * 10) / 10;
const P = (g) => g.flatMap((p) => [r1((p.lon - LON0) * KX), r1(-(p.lat - LAT0) * KZ)]);

let out;
if (SIGNALS_ONLY) {
  out = JSON.parse(readFileSync(CITY, 'utf8'));
} else {
  out = { origin: [LAT0, LON0], buildings: [], roads: [], water: [], rivers: [], parks: [] };
  for (const el of data.elements) {
    if (el.type !== 'way' || !el.geometry) continue;
    const t = el.tags || {};
    const pts = P(el.geometry);
    if (t.building) {
      let h = parseFloat(t.height);
      if (!h && t['building:levels']) h = parseFloat(t['building:levels']) * 3.4;
      out.buildings.push({ h: h || 0, n: t.name || undefined, p: pts });
    } else if (t.highway) {
      out.roads.push({ t: t.highway.replace('_link', ''), n: t.name || undefined, p: pts });
    } else if (t.waterway) {
      out.rivers.push({ t: t.waterway, n: t.name || undefined, p: pts });
    } else if (t.natural === 'water') {
      out.water.push({ p: pts });
    } else if (t.leisure === 'park') {
      out.parks.push({ n: t.name || undefined, p: pts });
    }
  }
}

// ---- traffic signals: snap to the nearest road node, merge per intersection, name by crossing roads
const CLS = { motorway: 0, trunk: 0, primary: 0, secondary: 1, tertiary: 2, residential: 3, unclassified: 3, living_street: 3, service: 4 };
const roadNodes = []; // [x, z, roadIndex]
out.roads.forEach((r, ri) => { for (let i = 0; i < r.p.length; i += 2) roadNodes.push([r.p[i], r.p[i + 1], ri]); });
const raw = data.elements.filter((el) => el.type === 'node' && el.tags?.highway === 'traffic_signals');
const snapped = [];
for (const el of raw) {
  const x = (el.lon - LON0) * KX, z = -(el.lat - LAT0) * KZ;
  let best = null, bd = 30 * 30; // only snap within 30 m
  for (const n of roadNodes) {
    if ((CLS[out.roads[n[2]].t] ?? 4) > 3) continue; // ignore service alleys
    const d = (n[0] - x) ** 2 + (n[1] - z) ** 2;
    if (d < bd) { bd = d; best = n; }
  }
  if (best) snapped.push({ x: best[0], z: best[1] });
}
// one signal per intersection: OSM often tags every approach separately
const merged = [];
for (const s of snapped) {
  const m = merged.find((o) => Math.hypot(o.x - s.x, o.z - s.z) < 28);
  if (m) { m.k++; m.sx += s.x; m.sz += s.z; } else merged.push({ x: s.x, z: s.z, sx: s.x, sz: s.z, k: 1 });
}
const signals = merged.map((m) => {
  // re-snap the cluster centre to a road node, then collect the names of roads passing within 18 m
  const cx = m.sx / m.k, cz = m.sz / m.k;
  let best = null, bd = Infinity;
  for (const n of roadNodes) {
    if ((CLS[out.roads[n[2]].t] ?? 4) > 3) continue;
    const d = (n[0] - cx) ** 2 + (n[1] - cz) ** 2;
    if (d < bd) { bd = d; best = n; }
  }
  const names = new Map(); // name -> class (best)
  for (const n of roadNodes) {
    const r = out.roads[n[2]];
    if (!r.n || Math.hypot(n[0] - best[0], n[1] - best[1]) > 18) continue;
    const c = CLS[r.t] ?? 4;
    if (!names.has(r.n) || names.get(r.n) > c) names.set(r.n, c);
  }
  const top = [...names.entries()].sort((a, b) => a[1] - b[1]).slice(0, 2).map((e) => e[0]);
  return { x: best[0], z: best[1], n: top.length ? top.join(' × ') : undefined };
});
out.signals = signals;
console.log(`signals: ${raw.length} OSM nodes -> ${snapped.length} snapped -> ${signals.length} intersections`);

writeFileSync(CITY, JSON.stringify(out));
console.log(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Array.isArray(v) ? v.length : v])));

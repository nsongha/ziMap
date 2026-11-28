// One-shot: pull District 1 (Saigon) from Overpass and bake it into public/city.json
// as compact local-meter coordinates. Run: npm run fetch-osm
import { writeFileSync } from 'node:fs';

const LAT0 = 10.7716, LON0 = 106.7044; // Bitexco = scene origin (the "Central Spire")
const BBOX = [10.7556, 106.6880, 10.7876, 106.7208]; // S, W, N, E (~1.75 km around origin)
const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
const KZ = 110540;

const q = `[out:json][timeout:90];
(
  way["building"](${BBOX});
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link|living_street|service)$"](${BBOX});
  way["waterway"~"^(river|canal)$"](${BBOX});
  way["natural"="water"](${BBOX});
  way["leisure"="park"](${BBOX});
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

const P = (g) => g.flatMap((p) => [Math.round((p.lon - LON0) * KX * 10) / 10, Math.round(-(p.lat - LAT0) * KZ * 10) / 10]);
const out = { origin: [LAT0, LON0], buildings: [], roads: [], water: [], rivers: [], parks: [] };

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
writeFileSync(new URL('../public/city.json', import.meta.url), JSON.stringify(out));
console.log(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Array.isArray(v) ? v.length : v])));

# ziMap: Orbital Map (Neo Saigon)

A just-for-fun "Hollywood movie" map: a 3D District 1 (Saigon) built from real OpenStreetMap data,
smothered in a deliberately over-the-top HUD. Every number on it is mock data.

```bash
npm install
npm run dev        # http://localhost:5199
```

- `npm run fetch-osm` re-downloads OSM data (Overpass) into `public/city.json`. The baked file is already in the repo, so the demo runs offline.
- Controls: drag to rotate, scroll to zoom, **C** chase cam (follows the car), **H** home view, click a place in *Nearby Places* or search for it to fly there.

## Structure
- `src/city.js`: buildings, glowing edges, roads with long-exposure car trails, river, radar ground (custom shaders)
- `src/fx.js`: Central Spire, Dijkstra routing over the real road graph, vehicle, data arcs, drones, searchlights, POI pins
- `src/hud/`: HUD (DOM + canvas), mock data, icons
- `src/main.js`: renderer, bloom + lens post-processing, camera director (intro / orbit / chase / fly-to)

Map data © OpenStreetMap contributors (ODbL).

# ziMap (Neo Saigon)

A just-for-fun "Hollywood movie" map: a 3D District 1 (Saigon) built from real OpenStreetMap data,
smothered in a deliberately over-the-top HUD. Every number on it is mock data.

```bash
npm install
npm run dev        # http://localhost:5199
```

- `npm run fetch-osm` re-downloads OSM data (Overpass) into `public/city.json`. The baked file is already in the repo, so the demo runs offline.
- Controls: drag to rotate, scroll to zoom, **C** chase cam (follows the car), **H** home view, **/** search. Click a place in *Nearby Places*, a POI tag in the 3D view, or search for it to fly there and lock on.
- HUD pages: **1** NAV (route, place intel, transit, signal ahead), **2** CITY (air quality, power grid, Saigon River, airspace radar, RF spectrum, spire structure), **3** VEHICLE (powertrain, hybrid energy, chassis / tyres, signal ahead). **Tab** / **Shift+Tab** cycles; the topbar tabs do the same.
- `?cam=chase` in the URL starts in chase mode once boot finishes.

## Structure
- `src/city.js`: blue-black buildings with crisp screen-space outlines, colour-coded road network, golden core, river, cartographic ground (custom shaders)
- `src/traffic.js`: ~3,000 vehicles (mostly motorbikes) on the OSM road graph with IDM car-following, obeying the real traffic signals
- `src/fx.js`: Central Spire, Dijkstra routing over the real road graph, vehicle, data arcs, drones, searchlights, POI pins
- `src/hud/`: HUD (DOM + canvas), mock data, icons
- `src/main.js`: renderer, bloom + lens post-processing, camera director (intro / orbit / chase / fly-to)

## License
Code: MIT (see `LICENSE`). Map data in `public/city.json` © OpenStreetMap contributors, available under the ODbL.

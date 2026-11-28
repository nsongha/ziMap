// All the "intelligence" in this app is made up right here.

// The default subject of the place card (scene origin).
export const SPIRE = {
  id: 'spire', name: 'Central Spire', kind: 'Metropolitan Landmark', tag: 'LANDMARK', cls: 'CLASS-S',
  lat: 10.7716, lon: 106.7044, color: '#4fd8ff', icon: 'tower',
  rating: 4.9, reviews: '2.8M', alt: 980, floors: 214, occ: 87, foot: 12402, status: 'OPEN · 24/7',
  desc: 'The iconic heart of Neo Saigon: a 980 m arcology of culture, commerce and orbital uplink relays.',
};

// Real coordinates in District 1, fake names from 2125.
export const PLACES = [
  { id: 'benthanh', name: 'Ben Thanh Arcology', kind: 'Market District', tag: 'MARKET', cls: 'CLASS-A', lat: 10.7725, lon: 106.698, color: '#ffb547', icon: 'mall',
    rating: 4.6, reviews: '940K', alt: 212, floors: 48, occ: 93, foot: 18240, status: 'OPEN · 05:00-02:00', desc: 'Forty-eight levels of street food, synth-silk and black-market firmware under one roof.' },
  { id: 'opera', name: 'Opera Nexus', kind: 'Cultural Node', tag: 'CULTURE', cls: 'HERITAGE', lat: 10.7766, lon: 106.7031, color: '#ff3dbb', icon: 'star',
    rating: 4.8, reviews: '412K', alt: 64, floors: 6, occ: 71, foot: 6120, status: 'SHOW 20:00 · HOLO-CAI LUONG', desc: 'The 1900 opera house, now wrapped in a responsive light-field shell. Performances nightly.' },
  { id: 'nguyenhue', name: 'Nguyen Hue Skywalk', kind: 'Pedestrian Plaza', tag: 'PLAZA', cls: 'PUBLIC', lat: 10.7742, lon: 106.7036, color: '#4fd8ff', icon: 'walk',
    rating: 4.7, reviews: '1.1M', alt: 38, floors: 3, occ: 58, foot: 22410, status: 'OPEN · CLIMATE DOME ON', desc: 'A kilometre of elevated boulevard with misting canopies and kinetic floor tiles.' },
  { id: 'cathedral', name: 'Cathedral Relay', kind: 'Heritage Beacon', tag: 'HERITAGE', cls: 'PROTECTED', lat: 10.7798, lon: 106.699, color: '#b78cff', icon: 'tower',
    rating: 4.8, reviews: '650K', alt: 58, floors: 2, occ: 34, foot: 4230, status: 'OPEN · MASS 06:30', desc: 'Red-brick towers retrofitted as a quantum time-beacon for the whole district grid.' },
  { id: 'metro', name: 'Metro Station A1', kind: 'Transit Hub', tag: 'TRANSIT', cls: 'CLASS-B', lat: 10.7822, lon: 106.7062, color: '#ff5a5a', icon: 'metro',
    rating: 4.3, reviews: '2.2M', alt: -24, floors: 5, occ: 81, foot: 31880, status: 'ACTIVE · 90 s HEADWAY', desc: 'Five subterranean levels, eleven lines and the fastest escalators in the Mekong megaregion.' },
  { id: 'bachdang', name: 'Bach Dang Skyport', kind: 'VTOL Terminal', tag: 'VTOL', cls: 'AIRSIDE', lat: 10.7738, lon: 106.7071, color: '#3dff9a', icon: 'drone',
    rating: 4.5, reviews: '388K', alt: 142, floors: 12, occ: 66, foot: 9740, status: 'GATES 1-14 · NOMINAL', desc: 'Riverside VTOL deck handling 1,200 air-taxi movements per hour over the Saigon River.' },
  { id: 'taodan', name: 'Lotus Park', kind: 'Bio Dome', tag: 'BIO', cls: 'GREEN', lat: 10.7748, lon: 106.6925, color: '#3dff9a', icon: 'leaf',
    rating: 4.7, reviews: '520K', alt: 46, floors: 1, occ: 42, foot: 7310, status: 'OPEN · O2 +18%', desc: 'A geodesic rainforest that scrubs a tenth of District 1 air before breakfast.' },
  { id: 'fusion', name: 'Fusion Hotel', kind: 'Hospitality', tag: 'HOTEL', cls: 'CLASS-A', lat: 10.7685, lon: 106.7005, color: '#ffb547', icon: 'bed',
    rating: 4.4, reviews: '96K', alt: 318, floors: 72, occ: 89, foot: 3120, status: 'VACANCY · 14 SUITES', desc: 'Seventy-two floors of capsule-luxe, run entirely by one very polite AI concierge.' },
];

export const TRANSIT = [
  { code: 'M1', name: 'Metro Line 1', sub: 'Ben Thanh → Suoi Tien', plt: 'PLT 2', color: '#4fd8ff', eta: 64, period: 240, load: 72 },
  { code: 'B52', name: 'Bus 152', sub: 'Autonomous · 38 seats', plt: 'BAY 14', color: '#3dff9a', eta: 131, period: 300, load: 41 },
  { code: 'S3', name: 'Skyrail S3', sub: 'Maglev · Thu Thiem loop', plt: 'DECK C', color: '#b78cff', eta: 189, period: 360, load: 88 },
  { code: 'W7', name: 'Waterbus W7', sub: 'Bach Dang → Binh An', plt: 'PIER 3', color: '#ffb547', eta: 312, period: 420, load: 23 },
];

// h = hours from now
export const FORECAST = [
  { h: 0, icon: 'sun', c: 32, rain: 5 },
  { h: 3, icon: 'sun', c: 33, rain: 10 },
  { h: 6, icon: 'cloud', c: 31, rain: 35 },
  { h: 9, icon: 'rain', c: 29, rain: 72 },
  { h: 12, icon: 'moon', c: 28, rain: 40 },
  { h: 15, icon: 'moon', c: 27, rain: 15 },
  { h: 18, icon: 'cloud', c: 28, rain: 20 },
  { h: 21, icon: 'sun', c: 30, rain: 8 },
];

export const ROUTE_OPTS = [
  ['Shortest Path', '4.8 km'],
  ['Lowest Emission', '0.21 kg'],
  ['Least Traffic', 'Δ -9 min'],
];

// up = uptime in seconds at page load, led = colour class
export const SUBSYSTEMS = [
  { name: 'GPS / GNSS', up: 412 * 86400 + 26591, led: '' },
  { name: 'NETWORK', up: 188 * 86400 + 3021, led: '' },
  { name: 'SERVER SYNC', up: 96 * 86400 + 51230, led: '' },
  { name: 'RENDER', up: 0, led: 'cyan' },
  { name: 'QUANTUM CORE', up: 1024 * 86400 + 7, led: '' },
  { name: 'LIDAR ARRAY', up: 37 * 86400 + 40113, led: '' },
  { name: 'V2X MESH', up: 12 * 86400 + 9917, led: 'amber' },
  { name: 'NEURAL NET', up: 3 * 86400 + 18001, led: 'cyan' },
];

export const ALERTS = [
  'AIRSPACE ANOMALY · SECTOR 7G · UAV SWARM REROUTED',
  'QUANTUM RELAY 04 RESYNCED · LATENCY 0.3ms',
  'MONSOON CELL DETECTED 42km SW · ETA 3h',
  'NEURAL TRAFFIC MODEL v9.2 DEPLOYED',
  'POWER GRID LOAD 94% · DISTRICT 1',
  'SATELLITE HANDOFF · ORBITAL-7 → ORBITAL-9',
  'UNIDENTIFIED SIGNAL 1420MHz · TRIANGULATING',
];

export const TICKER = [
  'VN-INDEX 18,442.7 ▲2.4%', 'HCMC POP 31.2M', 'AIR QUALITY GOOD', 'SAIGON RIVER LEVEL +1.42m', 'METRO NETWORK 99.98% UPTIME',
  'ORBITAL ELEVATOR QUEUE 14min', 'DRONE DENSITY 1,204 / km²', 'GRID SOLAR 71%', 'TIDE HIGH 18:42', 'NEXT LAUNCH: CAN GIO SPACEPORT T-02:14:55',
];

export const BOOT_LINES = [
  'ORBITAL OS v9.4.1 (build 2125.11.28-saigon)',
  'Initialising quantum navigation core ............ OK',
  'Linking orbital constellation ORBITAL-7/9 ....... OK',
  'Streaming OpenStreetMap tile matrix .............. OK',
  'Extruding {B} structures / {R} road segments ..... OK',
  'Calibrating holographic projection ............... OK',
  'Neural traffic model warm-up ..................... OK',
  'WELCOME, COMMANDER.',
];

/** smooth random walk */
export function walker(v, min, max, step) {
  let x = v, vel = 0;
  return () => {
    vel = vel * 0.9 + (Math.random() - 0.5) * step;
    x = Math.min(max, Math.max(min, x + vel));
    return x;
  };
}

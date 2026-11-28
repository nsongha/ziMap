// All the "intelligence" in this app is made up right here.

// Real coordinates in District 1, fake names from 2125.
export const PLACES = [
  { id: 'benthanh', name: 'Ben Thanh Arcology', kind: 'Market District', lat: 10.7725, lon: 106.698, color: '#ffb547', icon: 'mall' },
  { id: 'opera', name: 'Opera Nexus', kind: 'Cultural Node', lat: 10.7766, lon: 106.7031, color: '#ff3dbb', icon: 'star' },
  { id: 'nguyenhue', name: 'Nguyen Hue Skywalk', kind: 'Pedestrian Plaza', lat: 10.7742, lon: 106.7036, color: '#4fd8ff', icon: 'walk' },
  { id: 'cathedral', name: 'Cathedral Relay', kind: 'Heritage Beacon', lat: 10.7798, lon: 106.699, color: '#b78cff', icon: 'tower' },
  { id: 'metro', name: 'Metro Station A1', kind: 'Transit Hub', lat: 10.7822, lon: 106.7062, color: '#ff5a5a', icon: 'metro' },
  { id: 'bachdang', name: 'Bach Dang Skyport', kind: 'VTOL Terminal', lat: 10.7738, lon: 106.7071, color: '#3dff9a', icon: 'drone' },
  { id: 'taodan', name: 'Lotus Park', kind: 'Bio Dome', lat: 10.7748, lon: 106.6925, color: '#3dff9a', icon: 'leaf' },
  { id: 'fusion', name: 'Fusion Hotel', kind: 'Hospitality', lat: 10.7685, lon: 106.7005, color: '#ffb547', icon: 'bed' },
];

export const TRANSIT = [
  { code: 'M1', name: 'Metro Line 1', sub: 'Ben Thanh → Suoi Tien', color: '#4fd8ff', eta: 64 },
  { code: 'B52', name: 'Bus 152', sub: 'Autonomous · 38 seats', color: '#3dff9a', eta: 131 },
  { code: 'S3', name: 'Skyrail S3', sub: 'Maglev · Thu Thiem loop', color: '#b78cff', eta: 189 },
  { code: 'W7', name: 'Waterbus W7', sub: 'Bach Dang → Binh An', color: '#ffb547', eta: 312 },
];

export const FORECAST = [
  { t: 'Now', icon: 'sun', c: 32 },
  { t: '3PM', icon: 'sun', c: 33 },
  { t: '6PM', icon: 'cloud', c: 31 },
  { t: '9PM', icon: 'moon', c: 29 },
  { t: '12AM', icon: 'moon', c: 28 },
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

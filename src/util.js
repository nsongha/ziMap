// Small shared helpers: seeded RNG, geo projection, road classes, GLSL snippets.
// Deliberately free of three.js imports so scripts/fetch-osm.mjs can use it from Node.

/** scene origin (the Central Spire, at Bitexco); scripts/fetch-osm.mjs bakes city.json around it */
export const ORIGIN = { lat: 10.7716, lon: 106.7044 };
const KX = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);
const KZ = 110540;

/** lat/lon -> scene meters (x east, z south) */
export const project = (lat, lon) => [(lon - ORIGIN.lon) * KX, -(lat - ORIGIN.lat) * KZ];
/** scene meters -> lat/lon */
export const unproject = (x, z) => [ORIGIN.lat - z / KZ, ORIGIN.lon + x / KX];

/** OSM highway tag -> road class (0 arterial .. 3 residential, 4 service); unknown tags count as 4 */
export const ROAD_CLS = { motorway: 0, trunk: 0, primary: 0, secondary: 1, tertiary: 2, residential: 3, unclassified: 3, living_street: 3, service: 4 };
export const roadClass = (highway) => ROAD_CLS[highway] ?? 4;

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const RADIUS = 1550; // visible city disc radius (m)

export const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const clamp01 = (t) => Math.min(1, Math.max(0, t));
/** GLSL-style smoothstep (a > b gives the falling edge) */
export const smoothstep = (a, b, x) => { const k = clamp01((x - a) / (b - a)); return k * k * (3 - 2 * k); };
/** Vietnamese -> upper-case ASCII for the HUD fonts ("Đề Thám" -> "DE THAM") */
export const ascii = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toUpperCase();

// Shared vertex shaders: plain uv pass-through, and world position (vW) for fog / fades.
export const VS_UV = /* glsl */ `varying vec2 vUv;
void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`;
export const VS_WORLD = /* glsl */ `varying vec3 vW;
void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;

// Shared GLSL: fog + radial fade so every layer melts into the dark at the disc edge.
// Fog fades INTO near-black (uFogColor is almost black), and far surfaces are also
// darkened + desaturated before the fog so depth reads like a shallow depth-of-field.
export const GLSL_COMMON = /* glsl */ `
uniform float uTime;
uniform float uR;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uScan;
uniform float uReveal;
float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453123); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  float a = h21(i), b = h21(i+vec2(1,0)), c = h21(i+vec2(0,1)), d = h21(i+vec2(1,1));
  vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(a,b,u.x), mix(c,d,u.x), u.y);
}
float edgeFade(vec3 w){ return smoothstep(uR, uR*0.78, length(w.xz)); }
// boot reveal: uReveal is the radius (m) of a front growing out from the spire.
// riseAt: building height factor (rises behind the front); groundReveal: roads / ground linework,
// which fade in a little ahead of it; lateReveal: signals' and vehicles' lights, a beat behind.
float riseAt(vec2 xz){ return smoothstep(uReveal, uReveal - 260.0, length(xz)); }
float groundReveal(float d){ return smoothstep(uReveal + 50.0, uReveal - 150.0, d); }
float lateReveal(float d){ return smoothstep(uReveal, uReveal - 200.0, d); }
float fogF(vec3 w){
  float dist = length(cameraPosition - w);
  float x = uFogDensity * dist;
  return clamp(1.0 - exp(-x * x), 0.0, 1.0);
}
vec3 depthGrade(vec3 col, float f){
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  return mix(col, vec3(l), f * 0.7) * (1.0 - f * 0.45);
}
vec3 applyFog(vec3 col, vec3 w){
  float f = fogF(w);
  col = depthGrade(col, f);
  // faint low-lying haze: only near the ground and only at distance
  float dist = length(cameraPosition - w);
  col += uFogColor * 1.6 * exp(-max(w.y, 0.0) / 30.0) * smoothstep(400.0, 2600.0, dist);
  return mix(col, uFogColor, f);
}
// additive layers fade to nothing instead of to the fog colour
vec3 addFog(vec3 col, vec3 w){ float f = fogF(w); return depthGrade(col, f) * (1.0 - f); }
// view-distance governor for hot focal layers: full HDR from orbit; dimmer and capped (hue kept,
// below the bloom threshold) close to the camera so chase mode reads crisp instead of glaring
vec3 hdrByDist(vec3 col, vec3 w, float nearK){
  float far = smoothstep(450.0, 1500.0, length(cameraPosition - w));
  col *= mix(nearK, 1.0, far);
  float m = max(max(col.r, col.g), col.b);
  return col * min(1.0, mix(0.75, 8.0, far * far) / max(m, 1e-4));
}
// radar scan wave: x = distance behind the front (m). .x = razor-thin hot front, .y = decaying wake
vec2 scanWave(float d){
  float x = uScan - d;
  float front = exp(-abs(x) / 2.5) + exp(-abs(x) / 12.0) * 0.35;
  float wake = step(0.0, x) * exp(-x / 70.0);
  float life = 1.0 - smoothstep(uR * 0.85, uR * 1.15, uScan);
  return vec2(front, wake) * life;
}
`;

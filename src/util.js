// Small shared helpers: seeded RNG, geo projection, GLSL snippets.

export const ORIGIN = { lat: 10.7716, lon: 106.7044 }; // must match scripts/fetch-osm.mjs
const KX = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);
const KZ = 110540;

/** lat/lon -> scene meters (x east, z south) */
export const project = (lat, lon) => [(lon - ORIGIN.lon) * KX, -(lat - ORIGIN.lat) * KZ];
/** scene meters -> lat/lon */
export const unproject = (x, z) => [ORIGIN.lat - z / KZ, ORIGIN.lon + x / KX];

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

// Shared GLSL: fog + radial fade so every layer melts into the dark at the disc edge.
export const GLSL_COMMON = /* glsl */ `
uniform float uTime;
uniform float uR;
uniform vec3 uFogColor;
uniform float uFogDensity;
float h21(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453123); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  float a = h21(i), b = h21(i+vec2(1,0)), c = h21(i+vec2(0,1)), d = h21(i+vec2(1,1));
  vec2 u = f*f*(3.0-2.0*f);
  return mix(mix(a,b,u.x), mix(c,d,u.x), u.y);
}
float edgeFade(vec3 w){ return smoothstep(uR, uR*0.78, length(w.xz)); }
float fogF(vec3 w){
  float dist = length(cameraPosition - w);
  return clamp(1.0 - exp(-pow(uFogDensity * dist, 2.0)), 0.0, 1.0);
}
vec3 applyFog(vec3 col, vec3 w){ return mix(col, uFogColor, fogF(w)); }
// additive layers fade to nothing instead of to the fog colour
vec3 addFog(vec3 col, vec3 w){ return col * (1.0 - fogF(w)); }
`;

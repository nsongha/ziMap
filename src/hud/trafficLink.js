// Reads the live traffic simulation (src/traffic.js, handed over as ctx.traffic) for the HUD.
// Accepts the documented contract and the earlier shape (stats.avgSpeed, queueAt -> {A, B});
// every field is optional, and callers fall back to their mock data when this returns null.
//
//   stats: { count, avgSpeedKmh, stopped, atRed, flowVehH, congestion 0..1 }
//   queueAt(i) -> int
//   density: { n, half, data: Float32Array(n*n) 0..1 row-major z then x, version }   (~2 Hz)
//   hotspots: [{ x, z, name, value 0..100 }]                                          (~1 Hz)
//   byClass: { trunk|primary|secondary|tertiary|residential: { count, avgSpeedKmh } }

/** resolve the sim: ctx.traffic, or (dev only) the debug handle until main.js passes it in */
export const trafficOf = (ctx) => ctx?.traffic ?? (import.meta.env.DEV ? window.__dbg?.traffic : undefined);

export function trafficStats(T) {
  const s = T?.stats;
  if (!s || !s.count) return null;
  const count = s.count, stopped = s.stopped ?? 0, avgKmh = s.avgSpeedKmh ?? s.avgSpeed ?? 0;
  return {
    count, stopped, moving: count - stopped, atRed: s.atRed ?? 0, avgKmh,
    flowVehH: s.flowVehH ?? Math.round((count - stopped) * avgKmh * 0.6),
    congestion: s.congestion ?? stopped / count,
  };
}

export function trafficQueue(T, i) {
  if (!T?.queueAt || i == null) return null;
  const q = T.queueAt(i);
  return q == null ? null : typeof q === 'number' ? q : (q.A ?? 0) + (q.B ?? 0);
}

export const CLASSES = ['trunk', 'primary', 'secondary', 'tertiary', 'residential'];

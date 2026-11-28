// Altimeter tape (#alti, CITY page): camera height scale with a vertical-speed bar,
// ground hatch below 0 m and a chevron at the orbit target height. Redraws only when the
// altitude moves.
import { clamp } from '../lib.js';

export function createAlti(canvas) {
  const g = canvas.getContext('2d');
  let last = -1;
  /** alt / tgtY in m, vs = vertical speed (m/s) */
  return function draw(alt, tgtY, vs) {
    if (Math.abs(alt - last) < 0.05) return;
    last = alt;
    const W = canvas.width, H = canvas.height, mid = H / 2, ppm = H / 700;
    g.clearRect(0, 0, W, H);
    g.font = '500 17px "JetBrains Mono", monospace'; g.textAlign = 'right'; g.textBaseline = 'middle';
    const lo = alt - mid / ppm, hi = alt + mid / ppm;
    for (let m = Math.ceil(lo / 20) * 20; m <= hi; m += 20) {
      const y = Math.round(mid - (m - alt) * ppm), maj = m % 100 === 0;
      g.fillStyle = maj ? 'rgba(170,215,240,0.7)' : 'rgba(120,170,210,0.3)';
      g.fillRect(W - (maj ? 30 : 14), y, maj ? 30 : 14, 2);
      if (maj && Math.abs(y - mid) > 30) { g.fillStyle = 'rgba(150,185,210,0.6)'; g.fillText(String(m), W - 38, y); }
    }
    if (lo < 0) { // ground hatch
      const y0 = mid + alt * ppm;
      g.save(); g.beginPath(); g.rect(0, y0, W, H - y0); g.clip();
      g.strokeStyle = 'rgba(255,180,77,0.35)'; g.lineWidth = 2;
      for (let k = -H; k < W + H; k += 14) { g.beginPath(); g.moveTo(k, y0); g.lineTo(k - 40, y0 + 40); g.stroke(); }
      g.restore();
      g.fillStyle = 'rgba(255,180,77,0.8)'; g.fillRect(0, y0, W, 2);
    }
    g.fillStyle = 'rgba(120,170,210,0.25)'; g.fillRect(W - 2, 0, 2, H);
    // vertical speed bar
    const vh = (clamp(vs, -300, 300) / 300) * (mid - 30);
    g.fillStyle = vs >= 0 ? 'rgba(89,211,255,0.8)' : 'rgba(255,180,77,0.8)';
    g.fillRect(4, Math.min(mid, mid - vh), 5, Math.abs(vh));
    g.fillStyle = 'rgba(120,170,210,0.3)'; g.fillRect(2, mid, 9, 1);
    // target height chevron
    const ty = mid - (tgtY - alt) * ppm;
    if (ty > 8 && ty < H - 8) { g.fillStyle = '#59d3ff'; g.beginPath(); g.moveTo(W - 34, ty); g.lineTo(W - 46, ty - 7); g.lineTo(W - 46, ty + 7); g.closePath(); g.fill(); }
  };
}

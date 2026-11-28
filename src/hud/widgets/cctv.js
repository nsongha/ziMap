// Live place-card thumbnails: crops of the main WebGL framebuffer with a CCTV look
// (exposure lift, cyan tint, scanlines, rolling bar, vignette).
const FILTER = 'saturate(0.55) contrast(1.08)';

/** two passes, the second in 'screen' mode: roughly doubles the shadows but can never clip past white */
export function grab(g, src, sx, sy, sw, sh, w, h) {
  g.filter = FILTER;
  g.globalCompositeOperation = 'source-over';
  g.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  g.globalCompositeOperation = 'screen';
  g.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
}

const scanTile = document.createElement('canvas');
scanTile.width = 4; scanTile.height = 3;
{ const g = scanTile.getContext('2d'); g.fillStyle = 'rgba(0,0,0,0.38)'; g.fillRect(0, 2, 4, 1); }

/** CCTV grade over whatever grab() put into the canvas */
export function cctv(g, w, h, t) {
  g.filter = 'none';
  g.globalCompositeOperation = 'screen';
  g.fillStyle = 'rgba(14,52,70,0.55)'; g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = (g.canvas._pat ??= g.createPattern(scanTile, 'repeat')); g.fillRect(0, 0, w, h);
  const y = ((t * 45) % (h + 40)) - 40;
  g.fillStyle = 'rgba(150,225,255,0.07)'; g.fillRect(0, y, w, 26);
  const v = g.canvas._vig ??= (() => { const r = g.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.75); r.addColorStop(0, 'rgba(0,0,0,0)'); r.addColorStop(1, 'rgba(0,0,0,0.6)'); return r; })();
  g.fillStyle = v; g.fillRect(0, 0, w, h);
}

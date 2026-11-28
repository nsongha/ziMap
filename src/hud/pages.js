// HUD pages (NAV / CITY / VEHICLE). Panels opt into pages with data-pg="nav veh"; CSS hides
// the rest (features.css, #hud[data-page]). Outgoing panels fold shut (clip to a line), then
// the page flips, a scan line sweeps down and each incoming panel powers on as it is passed:
// frame draws, glass fills, content types in.
import { $, $$, clamp } from './lib.js';

export const PAGES = ['nav', 'city', 'veh'];
export const PAGE_NAMES = { nav: 'NAVIGATION', city: 'CITY INTEL', veh: 'VEHICLE SYSTEMS' };

const inPage = (el, p) => (el.dataset.pg || '').split(' ').includes(p);

function powerOn(el, d) {
  const o = { delay: d, fill: 'backwards' };
  if (el.classList.contains('panel')) {
    el.animate([{ maskSize: '0% 100%', webkitMaskSize: '0% 100%', opacity: 0 }, { opacity: 1, offset: 0.1 }, { opacity: 0.3, offset: 0.25 }, { opacity: 1, offset: 0.35 }, { maskSize: '100% 100%', webkitMaskSize: '100% 100%', opacity: 1 }],
      { ...o, duration: 500, easing: 'cubic-bezier(.7,0,.2,1)', pseudoElement: '::after' });
    el.animate([{ opacity: 0 }, { opacity: 0.7, offset: 0.4 }, { opacity: 0.2, offset: 0.55 }, { opacity: 1 }], { ...o, delay: d + 180, duration: 380, pseudoElement: '::before' });
    for (const c of el.children) if (!c.classList.contains('sn')) c.animate([{ opacity: 0, clipPath: 'inset(0 100% 0 0)' }, { opacity: 1, offset: 0.1 }, { opacity: 1, clipPath: 'inset(0 0 0 0)' }], { ...o, delay: d + 300, duration: 420, easing: 'steps(10, end)' });
  } else {
    el.animate([{ opacity: 0, clipPath: 'inset(0 100% 0 0)' }, { opacity: 1, offset: 0.3 }, { opacity: 0.35, offset: 0.45 }, { opacity: 1, clipPath: 'inset(0 0 0 0)' }], { ...o, duration: 600 });
  }
}

/**
 * @param root     #hud
 * @param getScale current #hud scale
 * @param onFlip   called when a switch starts (glitch kick)
 * @param onShown  called after the new page is in the DOM (re-read label obstacles)
 */
export function createPages(root, { getScale, onFlip, onShown }) {
  let page = 'nav', tok = 0, out = [];
  const banner = $('#pg-banner', root), bName = $('#pg-name', root), bSub = $('#pg-sub', root), sweep = $('.sweep', root);

  function setPage(p) {
    if (!PAGES.includes(p) || p === page || !root.classList.contains('settled')) return;
    const my = ++tok, prev = page, all = $$('[data-pg]', root);
    for (const a of out) a.cancel();
    out = all.filter((el) => inPage(el, prev) && !inPage(el, p)).map((el) =>
      el.animate([{ opacity: 1, clipPath: 'inset(0 0 0 0)' }, { opacity: 0.5, offset: 0.35 }, { opacity: 0.9, offset: 0.5 }, { opacity: 0, clipPath: 'inset(50% 0 50% 0)' }], { duration: 230, easing: 'cubic-bezier(.7,0,.3,1)', fill: 'forwards' }));
    $$('.tab', root).forEach((x) => x.classList.toggle('on', x.dataset.page === p));
    onFlip?.();
    setTimeout(() => {
      if (my !== tok) return;
      for (const a of out) a.cancel();
      out = [];
      page = p; root.dataset.page = p;
      const scale = getScale(), H = innerHeight / scale;
      for (const el of all) if (inPage(el, p) && !inPage(el, prev)) powerOn(el, 60 + clamp(el.getBoundingClientRect().top / scale / H, 0, 1) * 420);
      sweep.animate([{ top: '0%', opacity: 0 }, { opacity: 1, offset: 0.06 }, { opacity: 1, offset: 0.9 }, { top: '100%', opacity: 0 }], { duration: 560, easing: 'linear' });
      const n = PAGES.indexOf(p) + 1;
      bName.textContent = PAGE_NAMES[p];
      bSub.textContent = `PAGE 0${n} / 03 · KEY ${n}`;
      banner.animate([{ opacity: 0, letterSpacing: '0.7em' }, { opacity: 1, offset: 0.15 }, { opacity: 0.4, offset: 0.2 }, { opacity: 1, offset: 0.26 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], { duration: 1600, easing: 'ease-out' });
      onShown?.();
      setTimeout(onShown, 800);
    }, 240);
  }

  return {
    get page() { return page; },
    setPage,
    /** Tab / Shift+Tab */
    cycle(dir) { setPage(PAGES[(PAGES.indexOf(page) + (dir < 0 ? PAGES.length - 1 : 1)) % PAGES.length]); },
  };
}

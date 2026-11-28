// Boot sequence: the terminal log in #boot (index.html), then the hand-off where one
// horizontal scan line sweeps down the screen and each panel powers on as the line reaches
// its top edge (the CSS stagger in --d stays as the fallback if this never runs).
import { BOOT_LINES } from './mock.js';
import { $, $$, clamp, pad, hex } from './lib.js';

const SWEEP_T0 = 1.1, SWEEP_DUR = 1.5;

/**
 * @param root     #hud
 * @param bootEl   #boot
 * @param getCtx   scene context (null while the city is still loading; holds stats for the log)
 * @param getScale current #hud scale
 * @param onLive   called once the HUD takes over from the boot screen
 */
export function runBoot({ root, bootEl, getCtx, getScale, onLive }) {
  const pre = $('#boot-log'), bar = $('#boot-bar'), box = bootEl.querySelector('.boot-box');
  box.insertAdjacentHTML('afterbegin', '<div class="boot-head"><span><i class="led"></i>ZIMAP OS · SECURE BOOT</span><span id="boot-hex">0x00000000</span></div>');
  box.insertAdjacentHTML('beforeend', '<div class="boot-foot"><span id="boot-pct">000%</span><span id="boot-mem">MEM 00000 / 65536 MB</span><span>NODE HCMC-D1 · ORB-7</span></div>');
  bootEl.insertAdjacentHTML('beforeend', '<div class="boot-frame"><i></i><i></i><i></i><i></i></div><div class="boot-scan"></div>');
  const pct = $('#boot-pct'), mem = $('#boot-mem'), hx = $('#boot-hex');
  const N = BOOT_LINES.length;
  let i = 0;
  const next = () => {
    const ctx = getCtx();
    if (i < N) {
      const st = ctx?.stats;
      const raw = BOOT_LINES[i++].replace('{B}', st ? st.buildings.toLocaleString('en-US') : '----').replace('{R}', st ? st.roads.toLocaleString('en-US') : '----');
      const m = raw.match(/^(.*?)(\s\.{3,}\s)OK$/);
      const line = document.createElement('span');
      line.className = 'bl' + (i === N ? ' final' : '');
      line.innerHTML = m ? `<span class="bt">${m[1]}</span><span class="dots">${m[2]}</span><span class="ok">OK</span>` : `<span class="bt">${raw}</span>`;
      pre.appendChild(line);
      const k = i / N;
      bar.style.width = k * 100 + '%';
      pct.textContent = pad(k * 100, 3) + '%';
      mem.textContent = `MEM ${pad(k * 65536, 5)} / 65536 MB`;
      hx.textContent = '0x' + hex(8);
      setTimeout(next, i === N ? 650 : 170 + Math.random() * 200);
    } else if (!ctx) {
      setTimeout(next, 100); // still loading the city
    } else {
      bootEl.classList.add('done');
      onLive();
      const scale = getScale(), H = innerHeight / scale;
      for (const el of $$('.panel-in', root)) {
        const top = el.getBoundingClientRect().top / scale;
        el.style.setProperty('--t0', (SWEEP_T0 + clamp(top / H, 0, 1) * SWEEP_DUR).toFixed(2) + 's');
      }
      root.style.setProperty('--sweep-t0', SWEEP_T0 + 's');
      root.style.setProperty('--sweep-dur', SWEEP_DUR + 's');
      root.classList.add('live');
      setTimeout(() => bootEl.remove(), 1400);
      setTimeout(() => root.classList.add('settled'), (SWEEP_T0 + SWEEP_DUR + 1.8) * 1000);
    }
  };
  next();
}

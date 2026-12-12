// Debounced fragment check for the current split plane.
import { $ } from './dom.js';
import { S } from '../core/state.js';
import { num } from '../core/util.js';
import { halfFragments } from '../core/fragments.js';
let fragKey = '', fragTimer = 0;
const frag = { A: null, B: null };
export function syncFragments() {
  const sp = S.split, key = sp.on ? [sp.az, sp.el, sp.off, S.scale, S.pocketOffset, sp.anchor ? sp.anchor.join(',') : ''].join('|') : '';
  if (key === fragKey) return;
  fragKey = key;
  frag.A = frag.B = null;
  const el = $('#h-frag');
  clearTimeout(fragTimer);
  if (!sp.on) { el.textContent = ''; el.dataset.s = ''; return; }
  el.textContent = '正在检查切面是否切出碎块…';
  fragTimer = setTimeout(() => {
    frag.A = halfFragments('A'); frag.B = halfFragments('B');
    const out = [];
    for (const side of ['A', 'B']) {
      const f = frag[side];
      if (!f.pieces) { out.push(side + ' 半是空的'); continue; }
      if (f.frags) out.push(side + ' 半被切出 ' + f.frags + ' 个碎块（最大占 ' + num(f.maxFrac * 100, 1) + '%，约 ' + num(f.maxVol / 1000, 2) + ' cm³）');
      if (f.specks) out.push(side + ' 半另有 ' + f.specks + ' 个小碎屑（不到 10 mm³，最大 ' + num(f.speckMax, 1) + ' mm³）');
    }
    el.textContent = out.length ? out.join('；') + '。调整切面位置或方向可以避开，或把碎块归到另一半。' : '两半都是完整的一块，没有碎块。';
    el.dataset.s = out.length ? 'warn' : 'ok';
  }, 120);
}
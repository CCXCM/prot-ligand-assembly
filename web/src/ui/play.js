// Insertion animation: drive the travel slider and request frames.
import { S } from '../core/state.js';
import { smooth } from '../core/util.js';
import { controls } from '../core/ctx.js';
import { $ } from './dom.js';
import { refresh } from './refresh.js';
import { renderIfNeeded } from '../scene/renderer.js';

let anim = null;

export function togglePlay() {
  const btn = $('#b-play');
  if (anim) { anim = null; btn.textContent = '▶ 播放装入'; return; }
  S.split.on = true;
  const top = 24;
  anim = { t0: performance.now(), steps: [[S.split.travel, top, 1300], [top, 0, 1900]] };
  btn.textContent = '■ 停止';
  refresh();
}

export function tick(now) {
  controls.update();
  if (anim) {
    let u = (now - anim.t0) / anim.steps[0][2];
    if (u >= 1) { anim.steps.shift(); anim.t0 = now; u = 0; }
    if (!anim.steps.length) { anim = null; $('#b-play').textContent = '▶ 播放装入'; S.split.travel = 0; refresh(); }
    else { const [a, b] = anim.steps[0]; S.split.travel = a + (b - a) * smooth(0, 1, u); refresh(); }
  }
  renderIfNeeded();
}
// Save the current view as a PNG with a caption bar.
import { $, download } from './dom.js';
import { S, stats } from '../core/state.js';
import { META, LIGS } from '../core/ctx.js';
import { num, sgn, slug } from '../core/util.js';
import { renderNow } from '../scene/renderer.js';

export function screenshot() {
  if (!META) return;
  renderNow();
  const src = $('#gl'), w = src.width, h = src.height, k = w / src.clientWidth, bar = Math.round(44 * k);
  const c = document.createElement('canvas');
  c.width = w; c.height = h + bar;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(w / 2, h * 0.46, 0, w / 2, h * 0.46, Math.max(w, h) * 0.75);
  grd.addColorStop(0, '#343c48'); grd.addColorStop(1, '#0b0d10');
  g.fillStyle = grd; g.fillRect(0, 0, w, h);
  g.drawImage(src, 0, 0);
  g.fillStyle = '#121519'; g.fillRect(0, h, w, bar);
  g.textBaseline = 'middle';
  const names = LIGS.map((L) => String(L.meta.name));
  g.fillStyle = '#ffb224'; g.font = '600 ' + Math.round(13 * k) + 'px sans-serif';
  g.fillText(META.receptor.name + ' · ' + names.join('、') + ' 装配检具', 14 * k, h + bar / 2);
  g.fillStyle = '#9ba3ae'; g.textAlign = 'right';
  g.fillText('1 Å = ' + num(S.scale, 2) + ' mm · 最小间隙 ' + sgn(stats.minClear, 2) + ' mm · ' + $('#v-path .v').textContent + ' · 磁铁 ' + S.magnets.length + ' 个', w - 14 * k, h + bar / 2);
  c.toBlob((b) => download(b, 'asm-' + slug(META.receptor.name) + '-' + names.map(slug).join('-') + '.png'), 'image/png');
}
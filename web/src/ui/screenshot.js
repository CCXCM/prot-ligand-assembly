// Save the current view as a PNG with a caption bar showing the model identity and summary.
import { $, download, flash } from './dom.js';
import { num, sgn, slug } from '../domain/units.js';

export function createScreenshot(app, scene) {
  function screenshot() {
    if (!app.ready) { flash('还没有载入模型'); return; }
    scene.renderNow();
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
    const rn = app.model.receptor && app.model.receptor.name != null && app.model.receptor.name !== '' ? String(app.model.receptor.name) : '受体';
    const names = app.model.ligands.map((l) => String(l.name || '配体'));
    g.fillStyle = '#ffb224'; g.font = '600 ' + Math.round(13 * k) + 'px sans-serif';
    g.fillText(rn + ' · ' + names.join('、') + ' 装配检具', 14 * k, h + bar / 2);
    g.fillStyle = '#9ba3ae'; g.textAlign = 'right';
    g.fillText('1 Å = ' + num(app.state.project.fit.scale, 2) + ' mm · 最小间隙 ' + sgn(app.derived.fit.minClear, 2) +
      ' mm · 磁铁 ' + app.state.project.connectors.magnets.length + ' 个', w - 14 * k, h + bar / 2);
    c.toBlob((b) => {
      if (b) download(b, 'asm-' + slug(rn) + '-' + names.map(slug).join('-') + '.png');
    }, 'image/png');
  }

  $('#b-shot').addEventListener('click', screenshot);
  return { screenshot };
}

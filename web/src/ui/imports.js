// Imported-parts list (the parts themselves are parsed in scene/imports.js).
import { $, esc, dim3 } from './dom.js';
import { S } from '../core/state.js';
import { DEG, num } from '../core/util.js';
let dirty = true;

export function markImportsDirty() { dirty = true; }
export function applyImport(im) {
  im.obj.scale.setScalar(im.k);
  im.obj.position.set(im.t[0], im.t[1], im.t[2]);
  im.obj.rotation.set(im.r[0] * DEG, im.r[1] * DEG, im.r[2] * DEG);
  im.obj.visible = im.visible;
}
export function renderImports() {
  if (!dirty) return;
  dirty = false;
  const list = $('#import-list');
  if (!S.imports.length) { list.innerHTML = ''; return; }
  list.innerHTML = S.imports.map((im) => {
    return '<div class="mag" data-s="ok"><div class="mag-top"><span class="where">' + esc(im.name) + '</span>' +
      '<button data-act="vis" data-id="' + im.id + '">' + (im.visible ? '隐藏' : '显示') + '</button><button data-act="del" data-id="' + im.id + '" class="danger">删除</button></div>' +
      '<div class="mag-pos">尺寸 ' + dim3(im.dims.map((x) => x * im.k * S.scale)) + ' mm <button data-act="tolig" data-id="' + im.id + '">移到配体处</button></div>' +
      '<div class="imp-grid"><label>缩放<input type="number" data-key="k" step="0.01" value="' + num(im.k, 3) + '"></label>' +
      '<label>X<input type="number" data-key="t" data-i="0" step="0.5" value="' + im.t[0] + '"></label><label>Y<input type="number" data-key="t" data-i="1" step="0.5" value="' + im.t[1] + '"></label><label>Z<input type="number" data-key="t" data-i="2" step="0.5" value="' + im.t[2] + '"></label>' +
      '<label>RX<input type="number" data-key="r" data-i="0" step="5" value="' + im.r[0] + '"></label><label>RY<input type="number" data-key="r" data-i="1" step="5" value="' + im.r[1] + '"></label><label>RZ<input type="number" data-key="r" data-i="2" step="5" value="' + im.r[2] + '"></label></div></div>';
  }).join('');
}

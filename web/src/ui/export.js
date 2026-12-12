// STL export actions (the binary writer lives in core/stl.js).
import { download, flash } from './dom.js';
import { S } from '../core/state.js';
import { LIGS, REC, META } from '../core/ctx.js';
import { num, slug } from '../core/util.js';
import { buildHalf, orientFaceDown } from '../core/clip.js';
import { trianglesFromGeometry, writeSTL } from '../core/stl.js';

const fitTag = () => 'fit_' + num(S.scale, 2) + 'mm-per-A';
function send(tris, tag) {
  download(writeSTL(tris, S.scale), tag + '.stl');
  flash('已导出 ' + tag + '.stl（' + tris.length / 9 + ' 个三角形，单位 mm）');
}

export function exportReceptor() {
  if (!META || !REC.geo) { flash('还没有载入模型'); return; }
  send(trianglesFromGeometry(REC.geo), 'receptor_' + slug(META.receptor.name) + '_' + fitTag());
}

// ligand k in its current fitted, posed position; exportLigands() writes all of them into one file
export function exportLigand(k) {
  const L = LIGS[k];
  if (!L) { flash('还没有载入模型'); return; }
  send(trianglesFromGeometry(L.geo), 'ligand_' + slug(L.meta.name) + '_' + fitTag());
}
export function exportLigands() {
  if (!LIGS.length) { flash('还没有载入模型'); return; }
  const parts = LIGS.map((L) => trianglesFromGeometry(L.geo)), tris = new Float64Array(parts.reduce((n, t) => n + t.length, 0));
  let o = 0;
  for (const t of parts) { tris.set(t, o); o += t.length; }
  send(tris, 'ligands_all_' + fitTag());
}

export function exportHalf(side) {
  if (!META) { flash('还没有载入模型'); return; }
  if (!S.split.on) { flash('先在“拆分”页启用拆分'); return; }
  const h = buildHalf(side, { holes: S.holes });
  if (S.faceDown) orientFaceDown(h.tris, side);
  const tag = 'receptor_' + slug(META.receptor.name) + '_half' + side + (S.holes ? '_holes' : '') + (S.faceDown ? '_facedown' : '') + '_' + fitTag();
  download(writeSTL(h.tris, S.scale), tag + '.stl');
  flash('已导出 ' + tag + '.stl（' + h.nTris + ' 个三角形，' + (h.holes ? '含 ' + h.holes + ' 个磁铁孔' : '未打孔') + (h.repaired ? '，切面自动修补 ' + h.repaired + ' 处' : '') +
    (h.skipped.length ? '；磁铁 #' + h.skipped.join('、#') + ' 的孔会穿透或重叠，未导出' : '') + (h.open ? '；有 ' + h.open + ' 条轮廓未闭合，请检查' : '') + '）');
}
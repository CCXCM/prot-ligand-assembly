// STL export actions (the binary writer lives in core/stl.js).
import { download, flash } from './dom.js';
import { S } from '../core/state.js';
import { LIGS, REC, META } from '../core/ctx.js';
import { num, slug } from '../core/util.js';
import { buildHalf, orientFaceDown } from '../core/clip.js';
import { standPlan } from '../core/stand.js';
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

// the stand is generated in millimetres already; its bed is z=0
const FIT_SCALE = () => 'fit_' + num(S.scale, 2) + 'mm-per-A';
export function exportStand() {
  const plan = standPlan();
  if (!plan) { flash(S.stand.on ? '还没有可用的模型' : '先在“打印”页启用展示支架'); return; }
  const tris = plan.tris;
  const tag = 'stand_' + FIT_SCALE();
  download(writeSTL(tris, 1), tag + '.stl');
  flash('已导出 ' + tag + '.stl（' + (tris.length / 9) + ' 个三角形，' + num(plan.size, 1) + ' × ' + num(plan.topMax, 1) + ' mm，体积 ' + num(plan.volume / 1000, 1) + ' cm³，底面 z=0）');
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
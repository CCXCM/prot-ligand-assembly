// STL export actions (the binary writer lives in core/stl.js).
import { download, flash } from './dom.js';
import { S } from '../core/state.js';
import { LIG, REC, META } from '../core/ctx.js';
import { num, slug } from '../core/util.js';
import { buildHalf, orientFaceDown } from '../core/clip.js';
import { trianglesFromGeometry, writeSTL } from '../core/stl.js';

export function exportSTL(which) {
  if (!META || !REC.geo || !LIG.geo) { flash('还没有载入模型'); return; }
  const geo = which === 'rec' ? REC.geo : LIG.geo;
  const tris = trianglesFromGeometry(geo), nTri = tris.length / 9;
  const part = which === 'rec' ? 'receptor_' + slug(META.receptor.name) : 'ligand_' + slug(META.ligand.name);
  const tag = part + '_fit_' + num(S.scale, 2) + 'mm-per-A';
  download(writeSTL(tris, S.scale), tag + '.stl');
  flash('已导出 ' + tag + '.stl（' + nTri + ' 个三角形，单位 mm）');
}

export function exportHalf(side) {
  if (!META) { flash('还没有载入模型'); return; }
  if (!S.split.on) { flash('先在“拆分”页启用拆分'); return; }
  const h = buildHalf(side, { holes: S.holes });
  if (S.faceDown) orientFaceDown(h.tris, side);
  const tag = 'receptor_' + slug(META.receptor.name) + '_half' + side + (S.holes ? '_holes' : '') + (S.faceDown ? '_facedown' : '') + '_fit_' + num(S.scale, 2) + 'mm-per-A';
  download(writeSTL(h.tris, S.scale), tag + '.stl');
  flash('已导出 ' + tag + '.stl（' + h.nTris + ' 个三角形，' + (h.holes ? '含 ' + h.holes + ' 个磁铁孔' : '未打孔') + (h.repaired ? '，切面自动修补 ' + h.repaired + ' 处' : '') +
    (h.skipped.length ? '；磁铁 #' + h.skipped.join('、#') + ' 的孔会穿透或重叠，未导出' : '') + (h.open ? '；有 ' + h.open + ' 条轮廓未闭合，请检查' : '') + '）');
}
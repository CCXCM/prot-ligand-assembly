// Mouse picking on the canvas: place a magnet pair on the cut plane or a magnet on a surface.
import * as THREE from 'three';
import { $, flash } from './dom.js';
import { S } from '../core/state.js';
import { camera, raycaster, LIG, SDFR, META } from '../core/ctx.js';
import { march } from '../core/picking.js';
import { splitN, splitD } from '../core/split.js';
import { addMagnet, addPlanePair } from '../core/magnets.js';
import { aa, V3 } from '../core/util.js';
import { refresh } from './refresh.js';
export function pickAt(ev) {
  if (!META) return;
  const r = $('#gl').getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), camera);
  const o = raycaster.ray.origin, dir = raycaster.ray.direction;
  if (S.pick === 'plane') {
    if (!S.split.on) { flash('先在“拆分”里启用拆分'); return; }
    const n = splitN(), d = splitD(), den = dir.dot(n);
    if (Math.abs(den) < 1e-6) return;
    const t = (d - o.dot(n)) / den;
    if (t <= 0) return;
    const p = o.clone().addScaledVector(dir, t);
    if (SDFR.at(p.x, p.y, p.z) + aa(S.pocketOffset) > -aa(0.6)) { flash('这里不是实心区域，换个位置'); return; }
    const a = addPlanePair(p);
    flash('已放置磁铁对 #' + a.id + '（A 半 + B 半）');
  } else if (S.pick === 'surface') {
    const hr = S.showRec ? march(o, dir, 'rec') : null, hl = S.showLig ? march(o, dir, 'lig') : null;
    const hit = hr && hl ? (hr.t < hl.t ? hr : hl) : hr || hl;
    if (!hit) return;
    const axis = hit.n.clone().negate(), center = hit.p.clone().addScaledVector(axis, aa(S.magH) / 2);
    if (hit.which === 'lig') {
      const c = LIG.c, s = S.ligScale, local = center.clone().sub(LIG.mesh.position);
      addMagnet('lig', V3(c.x + (local.x - c.x) / s, c.y + (local.y - c.y) / s, c.z + (local.z - c.z) / s), axis);
      flash('已在配体表面嵌入磁铁');
    } else {
      addMagnet('rec', center, axis);
      flash('已在受体表面嵌入磁铁');
    }
  }
  refresh();
}
export function setPick(mode) {
  S.pick = S.pick === mode ? null : mode;
  syncPickUi();
}

export function syncPickUi() {
  $('#stage').classList.toggle('picking', !!S.pick);
  $('#b-pick-plane').classList.toggle('on', S.pick === 'plane');
  $('#b-pick-surf').classList.toggle('on', S.pick === 'surface');
  const tag = $('#pick-tag');
  tag.hidden = !S.pick;
  tag.textContent = S.pick === 'plane' ? '点选模式：在切面上放置磁铁对（Esc 取消）' : S.pick === 'surface' ? '点选模式：在受体 / 配体表面嵌入磁铁（Esc 取消）' : '';
}

// Canvas picking: place magnet pairs on the split plane or embed magnets on receptor/ligand surfaces.
import { $, flash } from './dom.js';
import { aa } from '../domain/units.js';
import { ligandLabel } from '../domain/manufacturing/outputs.js';

export function createPickingPanel(app, scene) {
  function pickAt(ev) {
    const rt = app.runtime;
    if (!rt) return;
    const st = app.state, mode = st.session.pickMode;
    if (!mode) return;
    const ray = scene.pickRay(ev.clientX, ev.clientY);
    const o = ray.origin, dir = ray.direction;
    if (mode === 'plane') {
      if (!st.project.split.enabled) { flash('先在“拆分”里启用拆分'); return; }
      const plane = app.getSplitPlane();
      const n = plane.normal;
      const den = dir.dot(n);
      if (Math.abs(den) < 1e-6) return;
      const t = (plane.d - o.dot(n)) / den;
      if (t <= 0) return;
      const p = o.clone().addScaledVector(dir, t);
      const scale = st.project.fit.scale;
      const sv = rt.receptor.sdf.at(p.x, p.y, p.z) + aa(st.project.fit.pocketOffset, scale);
      if (sv > -aa(0.6, scale)) { flash('这里不是实心区域，换个位置'); return; }
      const a = app.actions.addPlanePair(p);
      if (a) flash('已放置磁铁对 #' + a.id + '（A 半 + B 半）');
    } else if (mode === 'surface') {
      const hits = [];
      if (st.view.showRec !== false) {
        const h = app.march(o, dir, 'rec');
        if (h) hits.push(h);
      }
      for (let k = 0; k < rt.ligands.length; k++) {
        if (Array.isArray(st.view.showLig) && st.view.showLig[k] === false) continue;
        const h = app.march(o, dir, k);
        if (h) hits.push(h);
      }
      hits.sort((a, b) => a.t - b.t);
      const hit = hits[0];
      if (!hit) return;
      const entity = app.actions.addSurfaceMagnet(hit);
      if (!entity) return;
      const where = hit.which === 'lig' && rt.ligands[hit.k] ? ligandLabel(rt.ligands[hit.k].meta, hit.k, rt.ligands.length) : '受体';
      flash('已在' + where + '表面嵌入磁铁');
    }
  }

  function bind() {
    const cv = $('#gl');
    let down = null;
    cv.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
    cv.addEventListener('pointerup', (e) => {
      if (down && app.state.session.pickMode && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) pickAt(e);
      down = null;
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && app.state.session.pickMode) app.actions.setPick(null);
    });
  }

  function sync(state) {
    const pick = state.session.pickMode;
    $('#stage').classList.toggle('picking', !!pick);
    $('#b-pick-plane').classList.toggle('on', pick === 'plane');
    $('#b-pick-surf').classList.toggle('on', pick === 'surface');
    const tag = $('#pick-tag');
    tag.hidden = !pick;
    tag.textContent = pick === 'plane' ? '点选模式：在切面上放置磁铁对（Esc 取消）' : pick === 'surface' ? '点选模式：在受体 / 配体表面嵌入磁铁（Esc 取消）' : '';
  }

  bind();
  return { sync };
}

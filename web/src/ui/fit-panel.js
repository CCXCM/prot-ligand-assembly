// Fit tab: scale/target/pocket, per-ligand fit and pose, solve buttons, ligand chips, readouts and
// the multi-ligand status table. All numbers come from app.derived.fit and domain helpers.
import { $, esc, setRange, setText, verdict, fitState, FIT_TEXT, renderStats } from './dom.js';
import { num, sgn, clamp } from '../domain/units.js';
import { ligandLabel, ligandDims } from '../domain/manufacturing/outputs.js';

export function createFitPanel(app) {
  let chipKey = null;
  let tableKey = null;

  function bind() {
    const updateFit = (mut) => app.store.update(['fit'], mut);
    $('#r-scale').addEventListener('input', (e) => updateFit((s) => { s.project.fit.scale = parseFloat(e.target.value); }));
    $('#r-target').addEventListener('input', (e) => updateFit((s) => { s.project.fit.target = parseFloat(e.target.value); }));
    $('#r-poff').addEventListener('input', (e) => updateFit((s) => { s.project.fit.pocketOffset = parseFloat(e.target.value); }));
    $('#r-loff').addEventListener('input', (e) => updateFit((s) => {
      const k = Math.round(s.session.selectedLigand || 0);
      const st = s.project.fit.ligands[k];
      if (st) st.offset = parseFloat(e.target.value);
    }));
    $('#r-lscl').addEventListener('input', (e) => updateFit((s) => {
      const k = Math.round(s.session.selectedLigand || 0);
      const st = s.project.fit.ligands[k];
      if (st) st.scale = parseFloat(e.target.value);
    }));
    const axes = ['x', 'y', 'z'];
    for (let i = 0; i < 3; i++) {
      $('#r-p' + axes[i]).addEventListener('input', (e) => updateFit((s) => {
        const k = Math.round(s.session.selectedLigand || 0);
        const st = s.project.fit.ligands[k];
        if (st) st.pose.t[i] = parseFloat(e.target.value);
      }));
      $('#r-pr' + axes[i]).addEventListener('input', (e) => updateFit((s) => {
        const k = Math.round(s.session.selectedLigand || 0);
        const st = s.project.fit.ligands[k];
        if (st) st.pose.r[i] = parseFloat(e.target.value);
      }));
    }
    const trimUpdate = (mut) => updateFit((s) => {
      const fit = s.project.fit;
      const k = Math.round(s.session.selectedLigand || 0);
      const st = fit.ligands && fit.ligands[k];
      if (!st) return;
      if (!st.trim) st.trim = { enabled: false, receptorShare: 0.5, fillet: 1.5 };
      mut(st.trim);
    });
    $('#c-trim').addEventListener('change', (e) => trimUpdate((t) => { t.enabled = e.target.checked; }));
    $('#r-trim-share').addEventListener('input', (e) => trimUpdate((t) => {
      t.receptorShare = clamp(parseFloat(e.target.value) / 100, 0, 1);
    }));
    $('#r-trim-fillet').addEventListener('input', (e) => trimUpdate((t) => {
      t.fillet = clamp(parseFloat(e.target.value), 0, 5);
    }));
    $('#b-auto-pocket').addEventListener('click', () => app.actions.solveFit('pocket'));
    $('#b-auto-half').addEventListener('click', () => app.actions.solveFit('half'));
    $('#b-auto-lig').addEventListener('click', () => app.actions.solveFit('lig'));
    $('#b-fit-reset').addEventListener('click', () => app.actions.resetFit());
    $('#b-pose-reset').addEventListener('click', () => updateFit((s) => {
      const k = Math.round(s.session.selectedLigand || 0);
      const st = s.project.fit.ligands[k];
      if (st) st.pose = { t: [0, 0, 0], r: [0, 0, 0] };
    }));
    $('#lig-chips').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) app.actions.selectLigand(+b.dataset.k);
    });
    $('#lig-body').addEventListener('click', (e) => {
      const row = e.target.closest('tr');
      if (row && row.dataset.k !== undefined) app.actions.selectLigand(+row.dataset.k);
    });
  }

  function sync(state, derived, runtime) {
    const fit = state.project.fit;
    const n = runtime ? runtime.ligands.length : 0;
    const sel = n ? clamp(Math.round(state.session.selectedLigand || 0), 0, n - 1) : 0;
    const st = fit.ligands[sel] || { scale: 1, offset: 0, pose: { t: [0, 0, 0], r: [0, 0, 0] } };

    setRange('r-scale', fit.scale, num(fit.scale, 2));
    setRange('r-target', fit.target, num(fit.target, 2));
    setRange('r-poff', fit.pocketOffset, num(fit.pocketOffset, 2));
    setRange('r-loff', st.offset, num(st.offset, 2));
    setRange('r-lscl', st.scale, num(st.scale * 100, 1));
    for (let i = 0; i < 3; i++) {
      setRange('r-p' + 'xyz'[i], st.pose.t[i], num(st.pose.t[i], 2));
      setRange('r-pr' + 'xyz'[i], st.pose.r[i], num(st.pose.r[i], 0));
    }
    const trim = st.trim || { enabled: false, receptorShare: 0.5, fillet: 1.5 };
    $('#c-trim').checked = !!trim.enabled;
    setRange('r-trim-share', trim.receptorShare * 100, num(trim.receptorShare * 100, 0));
    setRange('r-trim-fillet', trim.fillet, num(trim.fillet, 1));
    const trimInfo = $('#trim-info');
    const dtrimRoot = derived && derived.fit && derived.fit.trim;
    const ltrim = dtrimRoot && Array.isArray(dtrimRoot.ligands) ? dtrimRoot.ligands[sel] : null;
    if (!runtime || !trim.enabled || !ltrim || !ltrim.active) {
      trimInfo.innerHTML = '';
      trimInfo.dataset.s = 'idle';
    } else {
      const maxMm = Math.max(ltrim.maxReceptorMm || 0, ltrim.maxLigandMm || 0);
      renderStats(trimInfo, [
        ['受体削除', String(ltrim.receptorVertices || 0), '点'],
        ['配体削除', String(ltrim.ligandVertices || 0), '点'],
        ['最大削除', num(maxMm, 2), 'mm'],
      ]);
      trimInfo.dataset.s = 'ok';
    }

    const label = runtime ? ligandLabel(runtime.ligands[sel].meta, sel, n) : '配体';
    $('#h-fit-title').textContent = '配合调整 · ' + label;
    $('#h-pose-title').textContent = '配体位姿 · ' + label;
    $('#h-trim-title').textContent = '局部修形 · ' + label;
    $('#lg-target').textContent = '目标 ' + num(fit.target, 2);

    // ligand chips (multi-ligand selection)
    const chips = $('#lig-chips');
    if (runtime && n >= 2) {
      chips.hidden = false;
      const key = runtime.ligands.map((L, k) => ligandLabel(L.meta, k, n) + '|' + (k === sel)).join(';');
      if (key !== chipKey) {
        chipKey = key;
        chips.innerHTML = runtime.ligands.map((L, k) =>
          '<button type="button" data-k="' + k + '"' + (k === sel ? ' class="on"' : '') + '>' + esc(ligandLabel(L.meta, k, n)) + '</button>'
        ).join('');
      }
    } else {
      chips.hidden = true;
      if (chipKey !== null) { chipKey = null; chips.innerHTML = ''; }
    }

    // size summary
    if (runtime) {
      const sc = fit.scale, rec = runtime.receptor;
      const rd = [rec.hi.x - rec.lo.x, rec.hi.y - rec.lo.y, rec.hi.z - rec.lo.z].map((x) => x * sc);
      const parts = runtime.ligands.map((L, k) => {
        const d = ligandDims(state, runtime, k);
        return esc(String(L.meta.name || '配体')) + ' <b>' + d.map((x) => num(x, 1)).join(' × ') + ' mm</b>';
      });
      $('#h-size').innerHTML = '受体 <b>' + rd.map((x) => num(x, 1)).join(' × ') + ' mm</b>' + (parts.length ? '；' + parts.join('，') : '');
    } else {
      $('#h-size').innerHTML = '';
    }

    if (!runtime) {
      setText('m-clear', '—'); setText('m-inter', '—'); setText('m-tight', '—');
      setText('m-contact', '—'); setText('m-buried', '—'); setText('m-shift', '—');
      verdict('v-fit', 'idle', '—');
      $('#lig-table').hidden = true;
      $('#lig-body').innerHTML = '';
      tableKey = null;
      return;
    }

    const dfit = derived.fit;
    const selStats = dfit.ligands[sel] || { minClear: 0, tight: 0, contact: 0, buried: 0 };
    const tgt = fit.target, mc = selStats.minClear, s = fitState(mc, tgt);
    setText('m-clear', sgn(mc, 2) + ' mm', s);
    setText('m-inter', mc < 0 ? num(-mc, 2) + ' mm' : '0', mc < 0 ? 'bad' : 'ok');
    setText('m-tight', num(selStats.tight * 100, 0) + ' %', selStats.tight > 0.02 ? 'warn' : 'ok');
    setText('m-contact', num(selStats.contact * 100, 0) + ' %');
    setText('m-buried', num(selStats.buried * 100, 0) + ' %');
    const pt = st.pose.t;
    setText('m-shift', num(Math.hypot(pt[0], pt[1], pt[2]), 2) + ' mm');

    const wc = dfit.minClear, sFit = fitState(wc, tgt);
    verdict('v-fit', sFit, FIT_TEXT[sFit]);

    const table = $('#lig-table');
    table.hidden = n < 2;
    if (n >= 2) {
      const key = runtime.ligands.map((L, k) => {
        const o = dfit.ligands[k] || {};
        return ligandLabel(L.meta, k, n) + '|' + o.minClear + '|' + (k === sel);
      }).join(';') + '|' + tgt;
      if (key !== tableKey) {
        tableKey = key;
        $('#lig-body').innerHTML = runtime.ligands.map((L, k) => {
          const o = dfit.ligands[k] || { minClear: 0 };
          const sk = fitState(o.minClear || 0, tgt);
          return '<tr data-k="' + k + '"' + (k === sel ? ' class="sel"' : '') + '><td>' + esc(ligandLabel(L.meta, k, n)) + '</td>' +
            '<td class="n" data-s="' + sk + '">' + sgn(o.minClear || 0, 2) + '</td>' +
            '<td data-s="' + sk + '">' + FIT_TEXT[sk] + '</td></tr>';
        }).join('');
      }
    } else {
      tableKey = null;
      $('#lig-body').innerHTML = '';
    }
  }

  bind();
  return { sync };
}

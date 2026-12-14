// Left panel: part tree (receptor / ligands / cavity / magnets) and viewport display controls
// (receptor styles, opacity, colour mode, projection, bed/axes/auto-rotate).
import { $, setRange, esc, dim3 } from './dom.js';
import { num } from '../domain/units.js';
import { ligandLabel, ligandDims } from '../domain/manufacturing/outputs.js';

const REC_STYLES = {
  solid: { recOpacity: 1, wire: false },
  translucent: { recOpacity: 0.38, wire: false },
  ghost: { recOpacity: 0.14, wire: false },
  wire: { recOpacity: 0.8, wire: true },
};

function activeRecStyle(view) {
  if (view.wire) return 'wire';
  const op = view.recOpacity != null ? view.recOpacity : 0.38;
  if (op >= 0.995) return 'solid';
  if (Math.abs(op - 0.38) < 0.02) return 'translucent';
  if (Math.abs(op - 0.14) < 0.02) return 'ghost';
  return null;
}

export function createPartsPanel(app) {
  let rowKey = null;

  function updateView(patch) {
    app.store.update(['view'], (s) => { Object.assign(s.view, patch); });
  }

  function bind() {
    $('#c-rec').addEventListener('change', (e) => updateView({ showRec: e.target.checked }));
    $('#c-cav').addEventListener('change', (e) => updateView({ showCav: e.target.checked }));
    $('#c-mag').addEventListener('change', (e) => updateView({ showMag: e.target.checked }));
    $('#c-bed').addEventListener('change', (e) => updateView({ showBed: e.target.checked }));
    $('#c-axes').addEventListener('change', (e) => updateView({ showAxes: e.target.checked }));
    $('#c-autorotate').addEventListener('change', (e) => updateView({ autoRotate: e.target.checked }));
    $('#r-rec-op').addEventListener('input', (e) => updateView({ recOpacity: parseFloat(e.target.value) }));
    $('#r-lig-op').addEventListener('input', (e) => updateView({ ligOpacity: parseFloat(e.target.value) }));
    $('#rec-styles').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const preset = REC_STYLES[b.dataset.recStyle];
      if (!preset) return;
      updateView({ recOpacity: preset.recOpacity, wire: preset.wire });
    });
    $('#s-color-mode').addEventListener('change', (e) => {
      const v = e.target.value;
      if (v === 'clearance' || v === 'part' || v === 'mono') updateView({ colorMode: v });
    });
    $('#s-projection').addEventListener('change', (e) => {
      const v = e.target.value;
      if (v === 'perspective' || v === 'orthographic') updateView({ projection: v });
    });

    $('#lig-list').addEventListener('click', (e) => {
      if (e.target.closest('.check')) return;
      const row = e.target.closest('.lig-row');
      if (row) app.actions.selectLigand(+row.dataset.k);
    });
    $('#lig-list').addEventListener('change', (e) => {
      const row = e.target.closest('.lig-row');
      if (!row || e.target.dataset.act !== 'vis') return;
      const k = +row.dataset.k;
      app.store.update(['view'], (s) => {
        if (!Array.isArray(s.view.showLig)) s.view.showLig = [];
        s.view.showLig[k] = e.target.checked;
      });
    });
  }

  function renderLigandRows(state, runtime) {
    const list = $('#lig-list');
    if (!runtime) {
      rowKey = null;
      list.innerHTML = '';
      return;
    }
    const view = state.view, ligs = runtime.ligands, sel = state.session.selectedLigand;
    const key = ligs.map((L, k) => ligandLabel(L.meta, k, ligs.length) + '|' + L.tint.getHexString() + '|' + (view.showLig[k] !== false) + '|' + (k === sel)).join(';');
    if (key !== rowKey) {
      rowKey = key;
      list.innerHTML = ligs.map((L, k) =>
        '<div class="part lig-row' + (k === sel ? ' sel' : '') + '" data-k="' + k + '"><div class="part-head">' +
        '<span class="sw" style="background:#' + L.tint.getHexString() + '"></span>' +
        '<span class="name">' + esc(ligandLabel(L.meta, k, ligs.length)) + '</span>' +
        '<span class="dim" id="d-lig-' + k + '"></span>' +
        '<label class="check"><input type="checkbox" data-act="vis"' + (view.showLig[k] !== false ? ' checked' : '') + ' aria-label="显示配体"></label>' +
        '</div></div>'
      ).join('');
    }
    for (let k = 0; k < ligs.length; k++) {
      const el = document.getElementById('d-lig-' + k);
      if (el) el.textContent = dim3(ligandDims(state, runtime, k));
    }
  }

  function sync(state, derived, runtime) {
    const view = state.view;
    const checks = [
      ['c-rec', view.showRec !== false], ['c-cav', !!view.showCav], ['c-mag', view.showMag !== false],
      ['c-bed', view.showBed !== false], ['c-axes', view.showAxes !== false], ['c-autorotate', !!view.autoRotate],
    ];
    for (const [id, v] of checks) {
      const el = $('#' + id);
      if (el) el.checked = v;
    }
    setRange('r-rec-op', view.recOpacity, num(view.recOpacity * 100, 0));
    setRange('r-lig-op', view.ligOpacity, num(view.ligOpacity * 100, 0));

    const style = activeRecStyle(view);
    for (const b of $('#rec-styles').querySelectorAll('button')) {
      b.classList.toggle('on', b.dataset.recStyle === style);
    }
    const colorMode = view.colorMode || 'clearance';
    const cmSel = $('#s-color-mode');
    if (cmSel.value !== colorMode) cmSel.value = ['clearance', 'part', 'mono'].includes(colorMode) ? colorMode : 'clearance';
    const proj = view.projection === 'orthographic' ? 'orthographic' : 'perspective';
    const projSel = $('#s-projection');
    if (projSel.value !== proj) projSel.value = proj;

    if (!runtime) {
      $('#d-rec').textContent = '';
      $('#d-mag').textContent = '0 个';
      $('#part-rec').textContent = '受体';
      renderLigandRows(state, runtime);
      return;
    }
    const scale = state.project.fit.scale;
    const rec = runtime.receptor;
    const rd = [rec.hi.x - rec.lo.x, rec.hi.y - rec.lo.y, rec.hi.z - rec.lo.z].map((x) => x * scale);
    $('#d-rec').textContent = dim3(rd);
    const rn = rec.name != null && rec.name !== '' ? String(rec.name) : '';
    $('#part-rec').textContent = rn ? '受体 ' + rn : '受体';
    $('#d-mag').textContent = state.project.connectors.magnets.length + ' 个';
    renderLigandRows(state, runtime);
  }

  bind();
  return { sync };
}

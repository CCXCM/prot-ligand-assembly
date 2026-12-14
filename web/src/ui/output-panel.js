// Output tab: printer/nozzle/bed settings, active printable output table, all STL exports,
// magnet position list export (seated world coordinates) and face-down toggle.
import { $, esc, flash, verdict, dim3, download } from './dom.js';
import { num, slug } from '../domain/units.js';
import { ligandLabel } from '../domain/manufacturing/outputs.js';
import { PRINTERS, DEFAULT_PRINTER } from '../domain/manufacturing/printers.js';
import { writeSTL } from '../domain/manufacturing/stl.js';

const rd = (x, nd) => {
  const v = Math.round(x * Math.pow(10, nd)) / Math.pow(10, nd);
  return Object.is(v, -0) ? 0 : v;
};

// Active printable parts: receptor when whole or A/B halves when split; every ligand; display stand
// only while enabled; dowel base only while enabled. Aggregate ligands_all is never a table row.
function selectActiveOutputs(state, outputs) {
  const splitOn = !!state.project.split.enabled;
  const standOn = !!state.project.stand.enabled;
  const dowelOn = !!state.project.connectors.dowel.enabled;
  const byId = new Map(outputs.map((o) => [o.id, o]));
  const active = [];
  const push = (id) => { const o = byId.get(id); if (o) active.push(o); };
  if (splitOn) { push('halfA'); push('halfB'); } else push('receptor');
  for (const o of outputs) if (o.kind === 'ligand') active.push(o);
  if (standOn) push('stand');
  if (dowelOn) push('dowelBase');
  return active;
}

export function createOutputPanel(app) {
  let exportKey = null;

  const printer = $('#s-printer');
  for (const [key, p] of Object.entries(PRINTERS)) {
    const o = document.createElement('option');
    o.value = key; o.textContent = p[0];
    printer.appendChild(o);
  }

  function exportPart(id) {
    try {
      const out = app.exportData(id);
      const blob = writeSTL(out.triangles, 1);
      download(blob, out.filename);
      const extraWarn = (out.warnings || []).filter((w) => !out.summary.includes(w));
      const warn = extraWarn.length ? '；' + extraWarn.join('；') : '';
      flash(out.summary + warn);
    } catch (err) {
      flash(err && err.message ? err.message : String(err));
    }
  }

  function exportMagnets() {
    if (!app.ready) { flash('还没有载入模型'); return; }
    const st = app.state, rt = app.runtime, scale = st.project.fit.scale, model = rt.model;
    const dm = app.derived.magnets || [];
    const magnets = dm.map((m) => {
      const pos = m.seatedPos || m.worldPos;
      const axis = m.seatedAxis || m.worldAxis;
      return {
        id: m.id,
        host: m.host,
        center_mm: pos.map((v) => rd(v * scale, 3)),
        axis: axis.map((v) => rd(v, 4)),
        diameter_mm: rd(m.radius * 2 * scale, 4),
        thickness_mm: rd(m.height * scale, 4),
        pole: m.pole,
        pair_id: m.pairId != null ? m.pairId : null,
        outer: m.outer,
        repel: !!m.repel,
        status: m.status,
        check: m.check ? {
          lat_mm: rd(m.check.lat, 2), end_mm: rd(m.check.end, 2), other_mm: rd(m.check.other, 2),
          embedded: rd(m.check.embedded, 3), other_ligand: m.check.otherLig,
        } : null,
      };
    });
    const bad = magnets.filter((m) => m.status === 'bad').length;
    const warn = magnets.filter((m) => m.status === 'warn').length;
    const receptorName = model.receptor && model.receptor.name != null ? String(model.receptor.name) : '';
    const payload = {
      format: 'asm-magnets', version: 1, created: new Date().toISOString(), units: 'mm',
      model: { receptor: receptorName, ligands: model.ligands.map((l) => String(l.name != null ? l.name : '')) },
      magnets,
      summary: { count: magnets.length, bad, warn },
    };
    const filename = 'magnets_' + slug(receptorName || 'model') + '.json';
    download(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), filename);
    flash('已导出 ' + filename + '（' + magnets.length + ' 个磁铁' +
      (bad ? '，' + bad + ' 个不合格' : '') + (warn ? '，' + warn + ' 个偏薄' : '') + '）');
  }

  function bind() {
    printer.addEventListener('change', () => {
      const key = printer.value;
      const bed = (PRINTERS[key] || PRINTERS[DEFAULT_PRINTER]).slice(1, 4);
      app.store.update(['manufacturing'], (s) => {
        s.project.manufacturing.printer = key;
        s.project.manufacturing.bed = bed.slice();
      });
    });
    $('#s-nozzle').addEventListener('change', (e) => {
      const v = parseFloat(e.target.value);
      app.store.update(['manufacturing'], (s) => { s.project.manufacturing.nozzle = v; });
    });
    for (const id of ['n-bx', 'n-by', 'n-bz']) {
      $('#' + id).addEventListener('input', () => {
        const bed = ['n-bx', 'n-by', 'n-bz'].map((bid) => Math.max(20, +$('#' + bid).value || 0));
        app.store.update(['manufacturing'], (s) => {
          s.project.manufacturing.printer = 'custom';
          s.project.manufacturing.bed = bed;
        });
      });
    }
    $('#c-facedown').addEventListener('change', (e) => {
      app.store.update(['manufacturing'], (s) => { s.project.manufacturing.faceDown = e.target.checked; });
    });
    $('#b-stl-rec').addEventListener('click', () => exportPart('receptor'));
    $('#b-stl-a').addEventListener('click', () => exportPart('halfA'));
    $('#b-stl-b').addEventListener('click', () => exportPart('halfB'));
    $('#b-stand').addEventListener('click', () => exportPart('stand'));
    $('#b-post-base').addEventListener('click', () => exportPart('dowelBase'));
    $('#lig-export').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.k === 'all') exportPart('ligands_all');
      else exportPart('ligand:' + b.dataset.k);
    });
    $('#b-mag-export').addEventListener('click', exportMagnets);
  }

  function updateExportButton(btn, meta, defaultTitle) {
    const ok = !!(meta && meta.available);
    btn.disabled = !ok;
    btn.title = ok ? defaultTitle : (meta && meta.reason ? meta.reason : '还没有载入模型');
  }

  function sync(state, derived, runtime) {
    const man = state.project.manufacturing;
    if (printer.value !== man.printer) printer.value = man.printer;
    const nozzle = $('#s-nozzle');
    if (nozzle.value !== String(man.nozzle)) nozzle.value = String(man.nozzle);
    $('#custom-bed').hidden = man.printer !== 'custom';
    const bedIds = ['n-bx', 'n-by', 'n-bz'];
    for (let i = 0; i < 3; i++) {
      const el = $('#' + bedIds[i]);
      if (el && document.activeElement !== el) el.value = man.bed[i];
    }
    $('#bed-hint').textContent = '打印床 ' + man.bed[0] + ' × ' + man.bed[1] + ' mm，最大高度 ' + man.bed[2] + ' mm';

    const outputs = (derived && derived.outputs) || [];
    const byId = new Map(outputs.map((o) => [o.id, o]));
    const active = selectActiveOutputs(state, outputs);
    let rows = '', total = 0;
    for (const o of active) {
      let dimsText = '—', volText = '—', fitCell = '<td>—</td>';
      if (o.available) {
        dimsText = dim3(o.dims);
        const vol = o.volume / 1000;
        volText = num(vol, vol < 10 ? 2 : 1) + ' cm³';
        const cls = o.fitsBed ? 'ok' : 'bad';
        fitCell = '<td class="' + cls + '">' + (o.fitsBed ? '✓' : '✗') + '</td>';
        total += vol;
      }
      const warnings = Array.isArray(o.warnings) ? o.warnings : [];
      const tipParts = [];
      if (o.reason) tipParts.push(o.reason);
      for (const w of warnings) tipParts.push(w);
      const titleAttr = tipParts.length ? ' title="' + esc(tipParts.join('；')) + '"' : '';
      const labelWarn = warnings.length ? ' data-s="warn"' : '';
      rows += '<tr data-id="' + esc(o.id) + '"' + (o.available ? '' : ' class="off"') + titleAttr + '>' +
        '<td' + labelWarn + '>' + esc(o.label) + '</td><td class="n">' + dimsText + '</td><td class="n">' + volText + '</td>' + fitCell + '</tr>';
    }
    if (!rows) rows = '<tr><td colspan="4" class="empty">载入模型后显示输出部件</td></tr>';
    rows += '<tr class="total"><td>合计</td><td class="n"></td><td class="n">' + num(total, 1) + ' cm³</td><td></td></tr>';
    $('#dims-body').innerHTML = rows;

    const ligExport = $('#lig-export');
    if (!runtime) {
      if (exportKey !== '') { exportKey = ''; ligExport.innerHTML = ''; }
    } else {
      const ligs = runtime.ligands;
      const key = ligs.map((L, k) => ligandLabel(L.meta, k, ligs.length)).join(';');
      if (key !== exportKey) {
        exportKey = key;
        ligExport.innerHTML = ligs.map((L, k) =>
          '<button type="button" data-k="' + k + '"' + (ligs.length === 1 ? ' id="b-stl-lig"' : '') + '>' +
          (ligs.length > 1 ? esc(String(L.meta.name || '配体')) + ' STL' : '配体 STL') + '</button>'
        ).join('') + (ligs.length > 1 ? '<button type="button" data-k="all">全部配体 STL</button>' : '');
      }
      for (const btn of ligExport.querySelectorAll('button')) {
        const k = btn.dataset.k;
        const id = k === 'all' ? 'ligands_all' : 'ligand:' + k;
        const meta = byId.get(id);
        const ok = !!(meta && meta.available);
        btn.disabled = !ok;
        btn.title = ok ? '导出配体 STL' : (meta && meta.reason ? meta.reason : '还没有载入模型');
      }
    }

    updateExportButton($('#b-stl-rec'), byId.get('receptor'), '导出完整受体 STL');
    updateExportButton($('#b-stl-a'), byId.get('halfA'), '导出 A 半 STL（需先启用拆分）');
    updateExportButton($('#b-stl-b'), byId.get('halfB'), '导出 B 半 STL（需先启用拆分）');
    updateExportButton($('#b-stand'), byId.get('stand'), '导出展示支架 STL（需先启用展示支架）');
    updateExportButton($('#b-post-base'), byId.get('dowelBase'), '导出立柱底座 STL（需先启用立柱底座）');
    const magBtn = $('#b-mag-export');
    magBtn.disabled = !runtime;
    magBtn.title = runtime ? '导出磁铁位置、朝向与极性清单（JSON）' : '还没有载入模型';

    const fd = $('#c-facedown');
    const dowel = !!state.project.connectors.dowel.enabled;
    fd.checked = !!man.faceDown;
    fd.disabled = dowel;
    fd.title = dowel ? '启用立柱底座时按共用坐标导出，不做切面朝下变换' : '切面朝下导出（切面贴床、水平居中）';

    if (!runtime) {
      verdict('v-out', 'idle', '—');
    } else if (!active.length) {
      verdict('v-out', 'idle', '未启用');
    } else {
      const avail = active.filter((o) => o.available);
      const unavailable = active.length - avail.length;
      const over = avail.filter((o) => !o.fitsBed);
      if (over.length) verdict('v-out', 'bad', over.length + ' 件超床');
      else if (unavailable > 0) verdict('v-out', 'warn', unavailable + ' 件需调整');
      else verdict('v-out', 'ok', active.length + ' 件适配');
    }
  }

  bind();
  return { sync };
}

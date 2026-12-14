// Left panel: model asset import, part tree (receptor / ligands / cavity / magnets), display toggles
// and imported STL/3MF/OBJ parts.
import { $, flash, setRange, esc, dim3 } from './dom.js';
import { num } from '../domain/units.js';
import { ligandLabel, ligandDims } from '../domain/manufacturing/outputs.js';

const IMPORT_PLACEHOLDER = '<div class="empty">尚未导入外部部件</div>';

export function createPartsPanel(app, ctx) {
  let rowKey = null;
  let importKey = null;

  function updateView(patch) {
    app.store.update(['view'], (s) => { Object.assign(s.view, patch); });
  }

  async function loadBlobFile(file) {
    try {
      const model = await ctx.loadModel(await file.arrayBuffer());
      const rn = model && model.receptor && model.receptor.name ? String(model.receptor.name) : '受体';
      const names = model && Array.isArray(model.ligands) ? model.ligands.map((l) => String(l.name || '配体')).join('、') : '';
      flash('已载入模型：' + rn + ' 受体' + (names ? ' · ' + names + ' 配体' : ''));
    } catch (err) {
      flash('模型数据导入失败：' + (err && err.message ? err.message : String(err)));
    }
  }

  async function importFiles(files) {
    const list = Array.from(files || []);
    if (!list.length) return;
    try {
      const results = await app.actions.importFiles(...list);
      const scale = app.state.project.fit.scale;
      for (const r of results) {
        if (r.ok) flash('已导入 ' + r.name + '（按 1 单位 = ' + num(scale, 2) + ' mm 换算，可在下方调整）');
        else flash('导入失败：' + r.name + '（' + (r.error || '未知错误') + '）');
      }
    } catch (err) {
      flash('导入失败：' + (err && err.message ? err.message : String(err)));
    }
  }

  function bind() {
    $('#b-blob').addEventListener('click', () => $('#f-blob').click());
    const welcomeImport = $('#b-welcome-import');
    if (welcomeImport) welcomeImport.addEventListener('click', () => $('#f-blob').click());
    $('#f-blob').addEventListener('change', (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) loadBlobFile(file);
    });
    $('#b-import').addEventListener('click', () => $('#f-import').click());
    $('#f-import').addEventListener('change', (e) => {
      const files = Array.from(e.target.files);
      e.target.value = '';
      if (files.length) importFiles(files);
    });

    $('#c-rec').addEventListener('change', (e) => updateView({ showRec: e.target.checked }));
    $('#c-cav').addEventListener('change', (e) => updateView({ showCav: e.target.checked }));
    $('#c-mag').addEventListener('change', (e) => updateView({ showMag: e.target.checked }));
    $('#c-color').addEventListener('change', (e) => updateView({ showColor: e.target.checked }));
    $('#c-bed').addEventListener('change', (e) => updateView({ showBed: e.target.checked }));
    $('#c-axes').addEventListener('change', (e) => updateView({ showAxes: e.target.checked }));
    $('#c-wire').addEventListener('change', (e) => updateView({ wire: e.target.checked }));
    $('#r-rec-op').addEventListener('input', (e) => updateView({ recOpacity: parseFloat(e.target.value) }));
    $('#r-lig-op').addEventListener('input', (e) => updateView({ ligOpacity: parseFloat(e.target.value) }));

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

    $('#import-list').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const id = +b.dataset.id;
      const im = (app.state.session.imports || []).find((x) => x.id === id);
      if (!im) return;
      if (b.dataset.act === 'del') {
        app.store.update(['session'], (s) => {
          const i = s.session.imports.findIndex((x) => x.id === id);
          if (i >= 0) s.session.imports.splice(i, 1);
        });
      } else if (b.dataset.act === 'tolig') {
        const rt = app.runtime;
        if (!rt) return;
        const sel = app.state.session.selectedLigand || 0;
        const L = rt.ligands[sel] || rt.ligands[0];
        if (!L) return;
        const t = [L.c.x, L.c.y, L.c.z];
        app.store.update(['session'], (s) => {
          const x = s.session.imports.find((y) => y.id === id);
          if (x) x.t = t.slice();
        });
        flash('已把 ' + im.name + ' 平移到当前配体中心');
      } else {
        app.store.update(['session'], (s) => {
          const x = s.session.imports.find((y) => y.id === id);
          if (x) x.visible = !x.visible;
        });
      }
    });
    $('#import-list').addEventListener('input', (e) => {
      const t = e.target;
      if (!t.dataset || !t.dataset.key) return;
      const row = t.closest('.mag');
      if (!row) return;
      const id = +row.dataset.impId;
      const v = parseFloat(t.value);
      if (!isFinite(v)) return;
      app.store.update(['session'], (s) => {
        const im = s.session.imports.find((x) => x.id === id);
        if (!im) return;
        if (t.dataset.key === 'k') im.k = v;
        else im[t.dataset.key][+t.dataset.i] = v;
      });
    });
  }

  function renderImports(state) {
    const list = $('#import-list');
    const imports = (state.session && state.session.imports) || [];
    const key = imports.map((im) => im.id).join(',');
    if (key !== importKey) {
      importKey = key;
      if (!imports.length) {
        list.innerHTML = IMPORT_PLACEHOLDER;
      } else {
        list.innerHTML = imports.map((im) =>
          '<div class="mag" data-s="ok" data-imp-id="' + im.id + '">' +
          '<div class="mag-top"><span class="where">' + esc(im.name) + '</span>' +
          '<button type="button" data-act="vis" data-id="' + im.id + '">' + (im.visible ? '隐藏' : '显示') + '</button>' +
          '<button type="button" data-act="del" data-id="' + im.id + '" class="danger">删除</button></div>' +
          '<div class="mag-pos">尺寸 <span class="imp-dims" data-id="' + im.id + '"></span> mm ' +
          '<button type="button" data-act="tolig" data-id="' + im.id + '">移到配体处</button></div>' +
          '<div class="imp-grid"><label>缩放<input type="number" data-key="k" step="0.01" value="' + num(im.k, 3) + '"></label>' +
          '<label>X<input type="number" data-key="t" data-i="0" step="0.5" value="' + num(im.t[0], 3) + '"></label>' +
          '<label>Y<input type="number" data-key="t" data-i="1" step="0.5" value="' + num(im.t[1], 3) + '"></label>' +
          '<label>Z<input type="number" data-key="t" data-i="2" step="0.5" value="' + num(im.t[2], 3) + '"></label>' +
          '<label>RX<input type="number" data-key="r" data-i="0" step="5" value="' + num(im.r[0], 1) + '"></label>' +
          '<label>RY<input type="number" data-key="r" data-i="1" step="5" value="' + num(im.r[1], 1) + '"></label>' +
          '<label>RZ<input type="number" data-key="r" data-i="2" step="5" value="' + num(im.r[2], 1) + '"></label></div></div>'
        ).join('');
      }
    }
    if (!imports.length) return;
    const scale = state.project.fit.scale;
    for (const im of imports) {
      const dimEl = list.querySelector('.imp-dims[data-id="' + im.id + '"]');
      if (dimEl) dimEl.textContent = dim3(im.dims.map((x) => x * im.k * scale));
      const row = list.querySelector('.mag[data-imp-id="' + im.id + '"]');
      if (!row) continue;
      const visBtn = row.querySelector('button[data-act="vis"]');
      if (visBtn) visBtn.textContent = im.visible ? '隐藏' : '显示';
      for (const input of row.querySelectorAll('input[data-key]')) {
        if (document.activeElement === input) continue;
        const field = input.dataset.key;
        if (field === 'k') input.value = num(im.k, 3);
        else if (field === 't') input.value = num(im.t[+input.dataset.i], 3);
        else if (field === 'r') input.value = num(im.r[+input.dataset.i], 1);
      }
    }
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
      ['c-color', view.showColor !== false], ['c-bed', view.showBed !== false],
      ['c-axes', view.showAxes !== false], ['c-wire', !!view.wire],
    ];
    for (const [id, v] of checks) {
      const el = $('#' + id);
      if (el) el.checked = v;
    }
    setRange('r-rec-op', view.recOpacity, num(view.recOpacity * 100, 0));
    setRange('r-lig-op', view.ligOpacity, num(view.ligOpacity * 100, 0));

    if (!runtime) {
      $('#d-rec').textContent = '';
      $('#d-mag').textContent = '0 个';
      $('#part-rec').textContent = '受体';
      renderLigandRows(state, runtime);
      renderImports(state);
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
    renderImports(state);
  }

  bind();
  return { sync, importFiles, loadBlobFile };
}
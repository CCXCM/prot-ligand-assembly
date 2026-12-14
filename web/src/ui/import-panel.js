// Import tab: model file loading (.blob / welcome button), model info summary, and external reference
// parts (STL/3MF/OBJ) with per-part colour / opacity / wireframe controls.
import { $, flash, esc, dim3 } from './dom.js';
import { num } from '../domain/units.js';
import { ligandLabel } from '../domain/manufacturing/outputs.js';

const IMPORT_PLACEHOLDER = '<div class="empty">尚未导入外部部件</div>';
const DEFAULT_COLOR = '#2ed1c2';

export function createImportPanel(app, ctx) {
  let importKey = null;
  let modelKey = null;
  let modelHtml = '';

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

  function onImportField(e) {
    const t = e.target;
    if (!t.dataset || !t.dataset.key) return;
    const row = t.closest('.mag');
    if (!row) return;
    const id = +row.dataset.impId;
    const field = t.dataset.key;
    if (field === 'wireframe') {
      const checked = !!t.checked;
      app.store.update(['session'], (s) => {
        const im = s.session.imports.find((x) => x.id === id);
        if (im) im.wireframe = checked;
      });
      return;
    }
    if (field === 'color') {
      const v = String(t.value || '');
      if (!/^#[0-9a-fA-F]{6}$/.test(v)) return;
      app.store.update(['session'], (s) => {
        const im = s.session.imports.find((x) => x.id === id);
        if (im) im.color = v.toLowerCase();
      });
      return;
    }
    const v = parseFloat(t.value);
    if (!isFinite(v)) return;
    if (field === 'opacity') {
      const op = Math.min(1, Math.max(0.05, v));
      app.store.update(['session'], (s) => {
        const im = s.session.imports.find((x) => x.id === id);
        if (im) im.opacity = op;
      });
      return;
    }
    app.store.update(['session'], (s) => {
      const im = s.session.imports.find((x) => x.id === id);
      if (!im) return;
      if (field === 'k') im.k = v;
      else if (field === 't' || field === 'r') im[field][+t.dataset.i] = v;
    });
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
    $('#import-list').addEventListener('input', onImportField);
    $('#import-list').addEventListener('change', (e) => {
      const t = e.target;
      if (t && t.dataset && (t.dataset.key === 'wireframe' || t.dataset.key === 'color')) onImportField(e);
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
          '<label>RZ<input type="number" data-key="r" data-i="2" step="5" value="' + num(im.r[2], 1) + '"></label></div>' +
          '<div class="imp-style"><label>颜色<input type="color" class="imp-color" data-key="color" value="' + esc(im.color || DEFAULT_COLOR) + '"></label>' +
          '<label>透明度<input type="range" class="imp-opacity" data-key="opacity" min="0.1" max="1" step="0.05" value="' + num(im.opacity != null ? im.opacity : 1, 2) + '"></label>' +
          '<label class="imp-wire"><input type="checkbox" data-key="wireframe"' + (im.wireframe ? ' checked' : '') + '><span>线框</span></label></div></div>'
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
        else if (field === 'color') input.value = im.color || DEFAULT_COLOR;
        else if (field === 'opacity') input.value = num(im.opacity != null ? im.opacity : 1, 2);
        else if (field === 'wireframe') input.checked = !!im.wireframe;
      }
    }
  }

  function renderModelInfo(model) {
    const el = $('#import-model-info');
    if (!el) return;
    if (!model) {
      if (modelKey !== '') { modelKey = ''; modelHtml = ''; el.innerHTML = ''; }
      return;
    }
    const rec = model.receptor || {};
    const ligs = Array.isArray(model.ligands) ? model.ligands : [];
    const key = JSON.stringify([
      model.format || '', rec.name || '', rec.nVerts || 0, rec.nTris || 0,
      ligs.map((L) => [L.name || '', L.role || '', L.nVerts || 0, L.nTris || 0]),
    ]);
    if (key !== modelKey) {
      modelKey = key;
      const fmt = String(model.format || '').toUpperCase();
      const recName = rec.name != null && rec.name !== '' ? String(rec.name) : '受体';
      let html = '<dl>' +
        '<div class="mi-row mi-head"><span class="mi-label">格式</span><span class="mi-pill" data-s="ok">' + esc(fmt || 'ASM') + '</span>' +
        '<span class="mi-label">受体</span><span class="mi-val">' + esc(recName) + '</span>' +
        '<span class="mi-pill">' + (rec.nVerts || 0) + ' 顶点 · ' + (rec.nTris || 0) + ' 三角</span></div>';
      if (ligs.length) {
        html += '<div class="mi-list">' + ligs.map((L, k) => {
          const label = ligandLabel(L, k, ligs.length);
          return '<div class="mi-row"><span class="mi-label">配体 ' + (k + 1) + '</span>' +
            '<span class="mi-val">' + esc(label) + '</span>' +
            '<span class="mi-pill">' + (L.nVerts || 0) + ' 顶点 · ' + (L.nTris || 0) + ' 三角</span></div>';
        }).join('') + '</div>';
      }
      html += '</dl>';
      modelHtml = html;
    }
    if (el.innerHTML !== modelHtml) el.innerHTML = modelHtml;
  }

  function sync(state, derived, runtime) {
    renderModelInfo(runtime ? runtime.model : null);
    renderImports(state);
  }

  bind();
  return { sync, importFiles, loadBlobFile };
}

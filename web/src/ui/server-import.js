// Server mode: upload a receptor and one or more ligands, ask the local server to prepare a bundle, then
// load it through the normal loadBundle() path. Only initialised when window.__ASM_SERVER__ is set.
import { $, flash } from './dom.js';
import { hooks } from '../core/ctx.js';
import { loadBundle } from './loader.js';

const STATUS = {
  receptor: '正在上传受体模型…',
  prepare: '正在预处理（模型较大时可能需要 1–2 分钟）…',
  load: '正在载入…',
};

function setStatus(text, state) {
  const el = $('#server-status');
  if (!el) return;
  el.textContent = text;
  if (state) el.dataset.s = state; else delete el.dataset.s;
}

function fail(message) {
  setStatus(message, 'err');
  flash(message);
}

async function fetchJson(url, options) {
  let res;
  try {
    res = await fetch(url, options);
  } catch (err) {
    throw new Error('网络请求失败：' + (err && err.message ? err.message : String(err)), { cause: err });
  }
  if (!res.ok) throw new Error('服务器返回 HTTP ' + res.status);
  const type = (res.headers.get('content-type') || '').toLowerCase();
  if (!type.includes('application/json')) throw new Error('服务器返回了非 JSON 内容（' + (type.split(';')[0] || '未知类型') + '）');
  try {
    return await res.json();
  } catch (err) {
    throw new Error('服务器返回的 JSON 无法解析', { cause: err });
  }
}

async function upload(file) {
  const data = await fetchJson('/api/upload?name=' + encodeURIComponent(file.name), { method: 'POST', body: file });
  if (!data || typeof data.id !== 'string' || !data.id) throw new Error('服务器没有返回上传文件的编号');
  return data.id;
}

async function fetchBlob(url) {
  let res;
  try {
    res = await fetch(url);
  } catch (err) {
    throw new Error('下载模型数据失败：' + (err && err.message ? err.message : String(err)), { cause: err });
  }
  if (!res.ok) throw new Error('下载模型数据失败：HTTP ' + res.status);
  return res.arrayBuffer();
}

function nameOrNull(value) {
  const text = String(value || '').trim();
  return text ? text : null;
}

// The prepared bundle can be saved: the server keeps it under a URL with an attachment filename.
let saved = null;

function sizeText(bytes) {
  if (typeof bytes !== 'number' || !isFinite(bytes) || bytes <= 0) return '';
  return bytes >= 1e6 ? (bytes / 1e6).toFixed(2) + ' MB' : Math.max(1, Math.round(bytes / 1000)) + ' KB';
}

function rememberBlob(data) {
  const filename = typeof data.filename === 'string' && data.filename ? data.filename : 'model-data.blob';
  saved = { url: data.blob, filename };
  const row = $('#blob-save'), hint = $('#blob-save-hint'), button = $('#b-blob-save');
  if (!row || !hint || !button) return;
  button.dataset.url = data.blob;
  button.dataset.filename = filename;
  row.hidden = false;
  hint.hidden = false;
  hint.textContent = filename + (sizeText(data.size) ? ' · ' + sizeText(data.size) : '');
}

// Hidden again whenever another model is loaded, so the button always matches what is on screen.
function forgetBlob() {
  saved = null;
  const row = $('#blob-save'), hint = $('#blob-save-hint'), button = $('#b-blob-save');
  if (row) row.hidden = true;
  if (hint) { hint.hidden = true; hint.textContent = ''; }
  if (button) { delete button.dataset.url; delete button.dataset.filename; }
}

function saveBlob() {
  if (!saved) return;
  const link = document.createElement('a');
  link.href = saved.url;
  link.download = saved.filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  flash('已保存 ' + saved.filename);
}

function renumber() {
  const rows = Array.from($('#lig-rows').children), n = rows.length;
  rows.forEach((r, i) => {
    r.querySelector('.b-del-lig').hidden = n < 2;
    r.querySelector('.l-lig-model').textContent = n > 1 ? '配体 ' + (i + 1) + ' 模型' : '配体模型';
  });
}

// one block of inputs per ligand; the first block keeps the ids the single-ligand form had
function addLigandRow() {
  const rows = $('#lig-rows'), row = document.createElement('div'), first = !rows.children.length;
  row.className = 'lig-form';
  row.innerHTML = '<div class="row"><label class="l-lig-model">配体模型</label><input type="file" class="f-lig-model"' + (first ? ' id="f-lig-model"' : '') + ' required></div>' +
    '<div class="row"><label>名称 / 角色</label><input type="text" class="in-lig-name"' + (first ? ' id="in-lig-name"' : '') + ' placeholder="名称"><input type="text" class="in-lig-role" placeholder="角色（如 辅因子）"></div>' +
    '<div class="row lig-form-foot"><button type="button" class="b-del-lig danger">删除配体</button></div>';
  rows.appendChild(row);
  renumber();
}

async function prepare(ev) {
  ev.preventDefault();
  const button = $('#b-server-prepare');
  if (button.disabled) return;
  const receptorFile = $('#f-rec-model').files[0];
  const rows = Array.from($('#lig-rows').children).map((r) => ({
    file: r.querySelector('.f-lig-model').files[0],
    name: nameOrNull(r.querySelector('.in-lig-name').value),
    role: nameOrNull(r.querySelector('.in-lig-role').value),
  }));
  if (!receptorFile || rows.some((r) => !r.file)) {
    setStatus('请选择受体模型和每个配体的模型文件', 'err');
    return;
  }
  button.disabled = true;
  try {
    setStatus(STATUS.receptor, 'busy');
    const receptor = await upload(receptorFile);
    const ligands = [];
    for (let i = 0; i < rows.length; i++) {
      setStatus('正在上传配体 ' + (rows.length > 1 ? i + 1 : '') + ' 模型…', 'busy');
      ligands.push({ file: await upload(rows[i].file), name: rows[i].name, role: rows[i].role });
    }
    setStatus(STATUS.prepare, 'busy');
    const data = await fetchJson('/api/prepare', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        receptor,
        ligands,
        receptor_name: nameOrNull($('#in-rec-name').value),
        units: $('#s-units').value || 'auto',
        h: 0.5,
        clearance: 0.2,
      }),
    });
    if (!data || data.ok !== true) throw new Error(data && data.error ? String(data.error) : '服务器预处理失败');
    if (typeof data.blob !== 'string' || !data.blob) throw new Error('服务器没有返回模型数据地址');
    setStatus(STATUS.load, 'busy');
    const meta = await loadBundle(await fetchBlob(data.blob));
    const ligs = meta.ligands, placed = (data.summary && data.summary.ligands) || [];
    let text = '已载入：' + meta.receptor.name + ' / ' + ligs.map((l) => l.name).join('、') +
      '\n受体 ' + meta.receptor.nVerts + ' 个顶点；' + ligs.map((l) => l.name + ' ' + l.nVerts + ' 个顶点').join('，');
    const loose = ligs.filter((l, k) => placed[k] && placed[k].alignment_found === false).map((l) => l.name);
    if (loose.length) text += '\n受体文件中没有找到' + loose.join('、') + '的拷贝，按原坐标放置，请用“配体位姿”滑块调整';
    setStatus(text, 'ok');
    rememberBlob(data);
  } catch (err) {
    console.warn(err);
    fail(err && err.message ? err.message : String(err));
  } finally {
    button.disabled = false;
  }
}

// Wire the server form; called from main.js once window.__ASM_SERVER__ is known to be set.
export function initServerImport() {
  const block = $('#server-import-block'), form = $('#server-import');
  if (!block || !form || block.dataset.ready === '1') return;
  block.dataset.ready = '1';
  // The .blob button stays in the DOM but hidden; .blob drag-and-drop keeps working.
  $('#b-blob').hidden = true;
  $('#blob-import').hidden = true;
  block.hidden = false;
  const reset = hooks.sessionReset;
  hooks.sessionReset = () => { reset(); forgetBlob(); };
  $('#b-blob-save').addEventListener('click', saveBlob);
  addLigandRow();
  $('#b-add-lig').addEventListener('click', addLigandRow);
  $('#lig-rows').addEventListener('click', (e) => {
    const b = e.target.closest('.b-del-lig');
    if (!b || $('#lig-rows').children.length < 2) return;
    b.closest('.lig-form').remove();
    renumber();
  });
  form.addEventListener('submit', prepare);
  // If the build has no embedded model, point the overlay at this form instead of the .blob button.
  const fatal = $('#fatal');
  if (fatal && !fatal.hidden && fatal.classList.contains('info')) {
    fatal.innerHTML = '<b>没有嵌入模型数据</b>三维视图需要模型数据才能显示。请用左侧的“导入受体 / 配体模型”表单上传文件。';
  }
}
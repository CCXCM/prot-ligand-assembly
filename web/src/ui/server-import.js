// Server mode: upload receptor / ligand / licorice files, ask the local server to prepare a bundle,
// then load it through the normal loadBundle() path. Only initialised when window.__ASM_SERVER__ is set.
import { $, flash } from './dom.js';
import { loadBundle } from './loader.js';

const STATUS = {
  receptor: '正在上传受体模型…',
  ligand: '正在上传配体模型…',
  licorice: '正在上传配体骨架…',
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

async function prepare(ev) {
  ev.preventDefault();
  const button = $('#b-server-prepare');
  if (button.disabled) return;
  const receptorFile = $('#f-rec-model').files[0];
  const ligandFile = $('#f-lig-model').files[0];
  const licoriceFile = $('#f-licorice').files[0];
  if (!receptorFile || !ligandFile) {
    setStatus('请选择受体和配体模型文件', 'err');
    return;
  }
  button.disabled = true;
  try {
    setStatus(STATUS.receptor, 'busy');
    const receptor = await upload(receptorFile);
    setStatus(STATUS.ligand, 'busy');
    const ligand = await upload(ligandFile);
    let licorice = null;
    if (licoriceFile) {
      setStatus(STATUS.licorice, 'busy');
      licorice = await upload(licoriceFile);
    }
    setStatus(STATUS.prepare, 'busy');
    const payload = {
      receptor,
      ligand,
      licorice,
      receptor_name: nameOrNull($('#in-rec-name').value),
      ligand_name: nameOrNull($('#in-lig-name').value),
      units: $('#s-units').value || 'auto',
      h: 0.5,
      clearance: 0.2,
    };
    const data = await fetchJson('/api/prepare', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!data || data.ok !== true) throw new Error(data && data.error ? String(data.error) : '服务器预处理失败');
    if (typeof data.blob !== 'string' || !data.blob) throw new Error('服务器没有返回模型数据地址');
    setStatus(STATUS.load, 'busy');
    const buffer = await fetchBlob(data.blob);
    const meta = await loadBundle(buffer);
    let text = '已载入：' + meta.receptor.name + ' / ' + meta.ligand.name +
      '（受体 ' + meta.receptor.nVerts + ' 个顶点，配体 ' + meta.ligand.nVerts + ' 个顶点）';
    if (data.summary && data.summary.alignment_found === false) {
      text += '\n受体文件中没有找到配体拷贝，配体按原坐标放置，请用“配体位姿”滑块调整';
    }
    setStatus(text, 'ok');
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
  form.addEventListener('submit', prepare);
  // If the build has no embedded model, point the overlay at this form instead of the .blob button.
  const fatal = $('#fatal');
  if (fatal && !fatal.hidden && fatal.classList.contains('info')) {
    fatal.innerHTML = '<b>没有嵌入模型数据</b>三维视图需要模型数据才能显示。请用左侧的“导入受体 / 配体模型”表单上传文件。';
  }
}

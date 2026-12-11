// Right-hand panel syncing: controls, read-outs, print table, magnet list, printer settings.
import { $, esc, fmm, dim3, setRange, setText, verdict } from './dom.js';
import { S, stats } from '../core/state.js';
import { num, sgn, V3 } from '../core/util.js';
import { META, REC, LIGS } from '../core/ctx.js';
import { splitN, splitD } from '../core/split.js';
import { hostLigand, magnetWorld } from '../core/magnets.js';
import { refreshBed } from '../scene/bed.js';

const NO_FIT = { scale: 1, offset: 0, pose: { t: [0, 0, 0], r: [0, 0, 0] } };
const selFit = () => S.ligands[S.sel] || NO_FIT;

export function ligandDims(k = S.sel) {
  const L = LIGS[k];
  if (!L) return [0, 0, 0];
  const p = L.geo.attributes.position.array, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < L.n; i++) for (let a = 0; a < 3; a++) { const v = p[3 * i + a]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
  return hi.map((h, a) => h - lo[a]);
}
export function halfDims(side) {
  const n = splitN(), d = splitD(), b = REC.base, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < REC.n; i++) {
    const s = b[3 * i] * n.x + b[3 * i + 1] * n.y + b[3 * i + 2] * n.z - d;
    if (side === 'A' ? s > 0 : s < 0) continue;
    for (let a = 0; a < 3; a++) { const v = b[3 * i + a]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
  }
  return hi.map((h, a) => h - lo[a]);
}

// "配体 X77" / "辅因子 NADPH" / "配体 2 · SPH"
export function ligandLabel(k) {
  const m = LIGS[k] && LIGS[k].meta;
  if (!m) return '配体';
  const name = String(m.name || '配体');
  if (m.role) return m.role + ' ' + name;
  return LIGS.length > 1 ? '配体 ' + (k + 1) + ' · ' + name : '配体 ' + name;
}

// lists that depend on the set of ligands and the selection are rebuilt only when that changes
let rowKey = '', chipKey = '', expKey = '';
function renderLigandRows() {
  const key = LIGS.map((L, k) => ligandLabel(k) + '|' + L.tint.getHexString() + '|' + S.showLig[k] + '|' + (k === S.sel)).join(';');
  if (key === rowKey) return;
  rowKey = key;
  $('#lig-list').innerHTML = LIGS.map((L, k) =>
    '<div class="part lig-row' + (k === S.sel ? ' sel' : '') + '" data-k="' + k + '"><div class="part-head"><span class="sw" style="background:#' + L.tint.getHexString() + '"></span>' +
    '<span class="name">' + esc(ligandLabel(k)) + '</span><span class="dim" id="d-lig-' + k + '"></span>' +
    '<label class="check"><input type="checkbox" data-act="vis"' + (S.showLig[k] ? ' checked' : '') + '></label></div></div>').join('');
}
function renderChips() {
  const key = LIGS.map((L, k) => ligandLabel(k) + (k === S.sel)).join(';');
  if (key === chipKey) return;
  chipKey = key;
  const el = $('#lig-chips');
  el.hidden = LIGS.length < 2;
  el.innerHTML = LIGS.map((L, k) => '<button data-k="' + k + '"' + (k === S.sel ? ' class="on"' : '') + '>' + esc(ligandLabel(k)) + '</button>').join('');
}
function renderExportButtons() {
  const key = LIGS.map((L, k) => ligandLabel(k)).join(';');
  if (key === expKey) return;
  expKey = key;
  $('#lig-export').innerHTML = LIGS.map((L, k) => '<button data-k="' + k + '"' + (LIGS.length === 1 ? ' id="b-stl-lig"' : '') + '>' + (LIGS.length > 1 ? esc(String(L.meta.name)) + ' STL' : '配体 STL') + '</button>').join('') +
    (LIGS.length > 1 ? '<button data-k="all">全部配体 STL</button>' : '');
}

function fmtRmsd(x) {
  if (typeof x !== 'number' || !isFinite(x)) return '—';
  if (x === 0) return '0';
  if (x >= 0.001) return num(x, 3);
  const sup = { '-': '⁻', '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' };
  const parts = x.toExponential(0).split('e');
  return parts[0] + '×10' + parts[1].split('').map((c) => sup[c] || c).join('');
}

export function syncUI() {
  const st = selFit();
  setRange('r-scale', S.scale, num(S.scale, 2));
  setRange('r-target', S.target, num(S.target, 2));
  setRange('r-poff', S.pocketOffset, num(S.pocketOffset, 2));
  setRange('r-loff', st.offset, num(st.offset, 2));
  setRange('r-lscl', st.scale, num(st.scale * 100, 1));
  for (let i = 0; i < 3; i++) {
    setRange('r-p' + 'xyz'[i], st.pose.t[i], num(st.pose.t[i], 2));
    setRange('r-pr' + 'xyz'[i], st.pose.r[i], num(st.pose.r[i], 0));
  }
  setRange('r-rec-op', S.recOpacity, num(S.recOpacity * 100, 0));
  setRange('r-lig-op', S.ligOpacity, num(S.ligOpacity * 100, 0));
  setRange('r-stick', S.stick, num(S.stick, 2));
  setRange('r-az', S.split.az, num(S.split.az, 0));
  setRange('r-el', S.split.el, num(S.split.el, 0));
  setRange('r-off', S.split.off, num(S.split.off, 1));
  setRange('r-exp', S.split.explode, num(S.split.explode, 1));
  setRange('r-trav', S.split.travel, num(S.split.travel, 1));
  setRange('r-md', S.magD, num(S.magD, 1));
  setRange('r-mh', S.magH, num(S.magH, 1));
  setRange('r-hd', S.holeDepth, num(S.holeDepth, 1));
  setRange('r-hg', S.holeGap, num(S.holeGap, 2));
  const checks = [['c-rec', S.showRec], ['c-skel', S.showSkel], ['c-cav', S.showCav], ['c-mag', S.showMag],
    ['c-color', S.showColor], ['c-bed', S.showBed], ['c-axes', S.showAxes], ['c-wire', S.wire],
    ['c-split', S.split.on], ['c-showa', S.split.showA], ['c-showb', S.split.showB], ['c-holes', S.holes], ['c-facedown', S.faceDown]];
  for (const [id, v] of checks) $('#' + id).checked = v;

  renderLigandRows(); renderChips(); renderExportButtons();
  const rd = REC.hi.clone().sub(REC.lo).toArray().map((x) => x * S.scale);
  $('#d-rec').textContent = dim3(rd);
  const ld = LIGS.map((L, k) => {
    const d = ligandDims(k).map((x) => x * S.scale), el = $('#d-lig-' + k);
    if (el) el.textContent = dim3(d);
    return '<b>' + dim3(d) + ' mm</b>';
  });
  $('#h-size').innerHTML = '受体 <b>' + dim3(rd) + ' mm</b>' + (ld.length ? '；' + LIGS.map((L, k) => esc(String(L.meta.name)) + ' ' + ld[k]).join('，') : '');
  $('#hud-scale').textContent = '1 Å = ' + num(S.scale, 2) + ' mm · 床面网格 10 mm';
  $('#lg-target').textContent = '目标 ' + num(S.target, 2);
  $('#hole-hint').innerHTML = '孔径 = 磁铁直径 + 2 × 间隙 = <b>' + num(S.magD + 2 * S.holeGap, 2) + ' mm</b>。' +
    (S.holeDepth < S.magH - 1e-9 ? '<b>孔深小于磁铁厚度（' + num(S.magH, 1) + ' mm），磁铁会露出切面。</b>' : '') +
    '清单里的“侧壁 / 底壁”按孔的尺寸计算。表面磁铁的孔暂不导出。';
  $('#b-stl-a').disabled = $('#b-stl-b').disabled = !S.split.on;

  // headings and hints of the fit tab follow the selected ligand
  const label = ligandLabel(S.sel), m = LIGS[S.sel] ? LIGS[S.sel].meta : null, al = (m && m.alignment) || {};
  $('#h-fit-title').textContent = '配合调整 · ' + label;
  $('#h-pose-title').textContent = '配体位姿 · ' + label;
  $('#h-pose').innerHTML = al.found
    ? '默认位姿取自受体文件里自带的配体拷贝（晶体结构中的位置），与配体文件的对齐残差约 <b>' + fmtRmsd(al.rmsd) + ' Å</b>。滑块在此基础上做刚体平移 / 旋转（绕配体中心）；接触、埋藏比例和上面的间隙会实时更新，方便比较不同位姿。'
    : '受体文件里没有找到这个配体的拷贝，配体按文件坐标显示；滑块可以让它做刚体平移 / 旋转（绕配体中心），接触、埋藏比例和上面的间隙会实时更新，方便比较不同位姿。';
  const mc = m && m.fit ? m.fit.ligand_min_clearance : null;
  $('#h-fit').innerHTML = typeof mc !== 'number' ? '' : mc < 0
    ? '原始表面在口袋接触处互相嵌入，最多 <b>' + num(-mc, 2) + ' Å</b>。打印前必须留出间隙，否则配体放不进去或会蹭掉受体表面。'
    : '原始表面与口袋没有互相嵌入（最小间隙 <b>' + num(mc, 2) + ' Å</b>）。';
}

export function syncReadouts() {
  const tgt = S.target, sel = stats.lig[S.sel] || { minClear: 0, tight: 0, contact: 0, buried: 0, path: null, bound: null }, pt = selFit().pose.t;
  // fit panel: the selected ligand
  const mc = sel.minClear, sSel = mc < -0.005 ? 'bad' : mc < tgt - 0.005 ? 'warn' : 'ok';
  setText('m-clear', sgn(mc, 2) + ' mm', sSel);
  setText('m-inter', mc < 0 ? num(-mc, 2) + ' mm' : '0', mc < 0 ? 'bad' : 'ok');
  setText('m-tight', num(sel.tight * 100, 0) + ' %', sel.tight > 0.02 ? 'warn' : 'ok');
  setText('m-contact', num(sel.contact * 100, 0) + ' %');
  setText('m-buried', num(sel.buried * 100, 0) + ' %');
  setText('m-shift', num(Math.hypot(pt[0], pt[1], pt[2]), 2) + ' mm');
  // verdicts: every ligand counts
  const wc = stats.minClear, sFit = wc < -0.005 ? 'bad' : wc < tgt - 0.005 ? 'warn' : 'ok';
  verdict('v-fit', sFit, sFit === 'ok' ? '可装配' : sFit === 'warn' ? '间隙不足' : '有干涉');

  let sPath = 'idle', tPath = '未拆分';
  const cut = [], blocked = [];
  if (S.split.on) {
    let bad = false, warn = false, any = false;
    for (let k = 0; k < LIGS.length; k++) {
      const o = stats.lig[k];
      if (!o) continue;
      if (o.cut && k !== S.sel) cut.push(k);
      if (o.path === null) continue;
      any = true;
      if (!o.insertable) { bad = true; blocked.push(k); }
      else if (o.path < tgt - 0.005) warn = true;
    }
    if (!any) tPath = '—';
    else if (bad) { sPath = 'bad'; tPath = '滑入碰撞'; }
    else if (warn) { sPath = 'warn'; tPath = '间隙不足'; }
    else { sPath = 'ok'; tPath = '可装入'; }
  }
  verdict('v-path', sPath, tPath);
  setText('m-path', sel.path === null || sel.path === undefined ? '—' : sgn(sel.path, 2) + ' mm', sel.path === null || sel.path === undefined ? undefined : sPath === 'idle' ? undefined : sPath);
  setText('m-bound', sel.bound === null || sel.bound === undefined ? '—' : sgn(sel.bound, 2) + ' mm');
  setText('m-fraca', S.split.on ? num(stats.fracA * 100, 0) + ' %' : '—');
  const hl = $('#h-lig'), notes = [];
  if (cut.length) notes.push('切面穿过 ' + cut.map(ligandLabel).join('、'));
  if (blocked.length) notes.push(blocked.map(ligandLabel).join('、') + ' 无法沿该方向装入');
  hl.textContent = notes.length ? notes.join('；') + '。' : '';
  hl.dataset.s = blocked.length ? 'warn' : '';

  // table of all ligands
  const table = $('#lig-table');
  table.hidden = LIGS.length < 2;
  $('#lig-body').innerHTML = LIGS.map((L, k) => {
    const o = stats.lig[k] || {}, s = o.minClear < -0.005 ? 'bad' : o.minClear < tgt - 0.005 ? 'warn' : 'ok';
    let st = '—', ss = '';
    if (S.split.on && o.path !== null && o.path !== undefined) {
      if (!o.insertable) { st = '装不进'; ss = 'bad'; } else if (o.path < tgt - 0.005) { st = '间隙不足'; ss = 'warn'; } else { st = '可装入'; ss = 'ok'; }
      if (o.cut && k !== S.sel) st += ' · 被切面穿过';
    }
    return '<tr data-k="' + k + '"' + (k === S.sel ? ' class="sel"' : '') + '><td>' + esc(ligandLabel(k)) + '</td><td class="n" data-s="' + s + '">' + sgn(o.minClear || 0, 2) + '</td>' +
      '<td class="n">' + (o.path === null || o.path === undefined ? '—' : sgn(o.path, 2)) + '</td><td data-s="' + ss + '">' + st + '</td></tr>';
  }).join('');

  const bad = S.magnets.filter((m) => m.st === 'bad').length, warn = S.magnets.filter((m) => m.st === 'warn').length;
  const sMag = !S.magnets.length ? 'idle' : bad ? 'bad' : warn ? 'warn' : 'ok';
  verdict('v-mag', sMag, !S.magnets.length ? '未放置' : bad ? bad + ' 个不合格' : warn ? warn + ' 个偏薄' : S.magnets.length + ' 个达标');
  $('#mag-rule').innerHTML = '壁厚规则：侧壁、底壁不小于 <b>3 × 喷嘴</b>（当前 ' + num(3 * S.nozzle, 1) + ' mm）；小于 1 × 喷嘴会直接漏出。';

  const rd = REC.hi.clone().sub(REC.lo).toArray().map((x) => x * S.scale);
  setText('st-scale', '1 Å = ' + num(S.scale, 2) + ' mm');
  setText('st-size', dim3(rd) + ' mm');
  setText('st-clear', sgn(wc, 2) + ' mm');
  $('#st-clear-cell').dataset.s = sFit;
  setText('st-path', tPath);
  $('#st-path-cell').dataset.s = sPath;
  setText('st-mag', !S.magnets.length ? '未放置' : S.magnets.length + ' 个 · ' + (bad ? bad + ' 不合格' : warn ? warn + ' 偏薄' : '达标'));
  $('#st-mag-cell').dataset.s = sMag;
}

export function syncPrint() {
  const k = S.scale, rows = [];
  const fits = (d) => {
    const a = d.map((x) => x * k).sort((x, y) => y - x), b = S.bed.slice().sort((x, y) => y - x);
    return a[0] <= b[0] && a[1] <= b[1] && a[2] <= b[2];
  };
  const add = (name, d, volA3) => rows.push({ name, d: d.map((x) => x * k), vol: volA3 * k * k * k / 1000, ok: fits(d) });
  if (S.split.on) {
    add('A 半', halfDims('A'), REC.volume * stats.fracA);
    add('B 半', halfDims('B'), REC.volume * (1 - stats.fracA));
  } else {
    add('受体（整体）', REC.hi.clone().sub(REC.lo).toArray(), REC.volume);
  }
  for (let i = 0; i < LIGS.length; i++) add(ligandLabel(i), ligandDims(i), LIGS[i].volume * Math.pow(S.ligands[i].scale, 3));
  for (const im of S.imports) {
    if (!im.visible) continue;
    const d = im.dims.map((x) => x * im.k * k);
    rows.push({ name: im.name, d, vol: im.volume * Math.pow(im.k * k, 3) / 1000, ok: fits(d) });
  }
  const total = rows.reduce((s, r) => s + r.vol, 0);
  $('#dims-body').innerHTML = rows.map((r) =>
    '<tr><td>' + esc(r.name) + '</td><td class="n">' + dim3(r.d) + '</td><td class="n">' + num(r.vol, r.vol < 10 ? 2 : 1) + ' cm³</td><td class="' + (r.ok ? 'ok' : 'bad') + '">' + (r.ok ? '✓' : '✗') + '</td></tr>').join('') +
    '<tr class="total"><td>合计</td><td class="n"></td><td class="n">' + num(total, 1) + ' cm³</td><td></td></tr>';
  $('#print-note').innerHTML = '按 15% 填充、3 层壁粗估，全部零件约需 <b>' + num(total * 0.45 * 1.24, 0) + ' g</b> PLA（1.24 g/cm³），仅供参考。零件可在切片软件里任意旋转摆放，这里只判断三边尺寸是否放得下。';
}

export function renderMagnets() {
  const list = $('#mag-list'), units = [], seen = new Set();
  for (const m of S.magnets) {
    if (seen.has(m)) continue;
    if (m.pair) { seen.add(m.pair); units.push([m, m.pair]); } else units.push([m]);
  }
  $('#mag-count').textContent = String(S.magnets.length);
  $('#d-mag').textContent = S.magnets.length + ' 个';
  if (!units.length) { list.innerHTML = '<div class="empty">还没有磁铁</div>'; return; }
  const wallS = (x) => (x < S.nozzle ? 'bad' : x < 3 * S.nozzle ? 'warn' : 'ok');
  list.innerHTML = units.map(([a, b]) => {
    const w = magnetWorld(a, { pos: V3(), axis: V3() }), k = hostLigand(a);
    const cs = b ? [a.chk, b.chk] : [a.chk];
    const lat = Math.min.apply(null, cs.map((c) => c.lat)), end = Math.min.apply(null, cs.map((c) => c.end)), other = Math.min.apply(null, cs.map((c) => c.other));
    const repel = b && a.pole !== b.pole;
    let st = b ? (a.st === 'bad' || b.st === 'bad' ? 'bad' : a.st === 'warn' || b.st === 'warn' ? 'warn' : 'ok') : a.st;
    if (repel && st === 'ok') st = 'warn';
    const where = b ? 'A 半 + B 半' : a.host === 'rec' ? '受体' : ligandLabel(Math.max(k, 0));
    const near = k < 0 && LIGS.length > 1 && a.chk.otherLig >= 0 ? '距 ' + esc(String(LIGS[a.chk.otherLig].meta.name)) : '距配体';
    const pos = [w.pos.x, w.pos.y, w.pos.z].map((v) => num(v * S.scale, 1)).join(', ');
    return '<div class="mag" data-s="' + st + '"><div class="mag-top"><span class="id">#' + a.id + '</span><span class="where">' + esc(where) +
      (b ? (repel ? ' · 同极相斥' : ' · 异极相吸') : '') + '</span>' +
      '<button data-act="pole" data-id="' + a.id + '">换极性</button><button data-act="del" data-id="' + a.id + '" class="danger">删除</button></div>' +
      '<div class="mag-pos">⌀' + num(S.magD, 1) + '×' + num(S.magH, 1) + ' mm · 中心 (' + pos + ')</div><div class="mag-chk">' +
      '<div>侧壁<b data-s="' + wallS(lat) + '">' + fmm(lat) + '</b></div><div>底壁<b data-s="' + wallS(end) + '">' + fmm(end) + '</b></div>' +
      '<div>' + (k >= 0 ? '距受体' : near) + '<b' + (k >= 0 ? '' : ' data-s="' + wallS(other) + '"') + '>' + fmm(other) + '</b></div></div></div>';
  }).join('');
}

export function applyPrinter(key, bed) {
  S.printer = key;
  S.bed = bed.slice(0, 3);
  $('#s-printer').value = key;
  $('#custom-bed').hidden = key !== 'custom';
  $('#n-bx').value = S.bed[0]; $('#n-by').value = S.bed[1]; $('#n-bz').value = S.bed[2];
  $('#bed-hint').textContent = '打印床 ' + S.bed[0] + ' × ' + S.bed[1] + ' mm，最大高度 ' + S.bed[2] + ' mm';
  refreshBed(true);
}

// Receptor and ligand names come from the bundle metadata.
export function syncNames() {
  if (!META) return;
  const rn = String(META.receptor.name || '受体'), names = LIGS.map((L) => String(L.meta.name || '配体'));
  const short = names.length > 2 ? names.slice(0, 2).join('、') + ' 等 ' + names.length + ' 个' : names.join('、');
  document.title = rn + ' · ' + short + ' 装配检具 — 3D 打印前预览';
  $('#brand-sub').textContent = names.length > 1 ? rn + ' · ' + short + ' · 打印前预览' : rn + ' 受体 · ' + short + ' 配体 · 打印前预览';
  $('#part-rec').textContent = '受体 ' + rn;
}
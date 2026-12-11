// Right-hand panel syncing: controls, read-outs, print table, magnet list, printer settings.
import { $, esc, fmm, dim3, setRange, setText, verdict } from './dom.js';
import { S, stats } from '../core/state.js';
import { num, sgn, V3 } from '../core/util.js';
import { META, REC, LIG } from '../core/ctx.js';
import { splitN, splitD } from '../core/split.js';
import { magnetWorld } from '../core/magnets.js';
import { refreshBed } from '../scene/bed.js';
export function ligandDims() {
  const p = LIG.geo.attributes.position.array, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < LIG.n; i++) for (let a = 0; a < 3; a++) { const v = p[3 * i + a]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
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

export function syncUI() {
  setRange('r-scale', S.scale, num(S.scale, 2));
  setRange('r-target', S.target, num(S.target, 2));
  setRange('r-poff', S.pocketOffset, num(S.pocketOffset, 2));
  setRange('r-loff', S.ligOffset, num(S.ligOffset, 2));
  setRange('r-lscl', S.ligScale, num(S.ligScale * 100, 1));
  for (let i = 0; i < 3; i++) {
    setRange('r-p' + 'xyz'[i], S.pose.t[i], num(S.pose.t[i], 2));
    setRange('r-pr' + 'xyz'[i], S.pose.r[i], num(S.pose.r[i], 0));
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
  const checks = [['c-rec', S.showRec], ['c-lig', S.showLig], ['c-skel', S.showSkel], ['c-cav', S.showCav], ['c-mag', S.showMag],
    ['c-color', S.showColor], ['c-bed', S.showBed], ['c-axes', S.showAxes], ['c-wire', S.wire],
    ['c-split', S.split.on], ['c-showa', S.split.showA], ['c-showb', S.split.showB], ['c-holes', S.holes], ['c-facedown', S.faceDown]];
  for (const [id, v] of checks) $('#' + id).checked = v;
  const rd = REC.hi.clone().sub(REC.lo).toArray().map((x) => x * S.scale), ld = ligandDims().map((x) => x * S.scale);
  $('#d-rec').textContent = dim3(rd);
  $('#d-lig').textContent = dim3(ld);
  $('#h-size').innerHTML = '受体 <b>' + dim3(rd) + ' mm</b>，配体 <b>' + dim3(ld) + ' mm</b>';
  $('#hud-scale').textContent = '1 Å = ' + num(S.scale, 2) + ' mm · 床面网格 10 mm';
  $('#lg-target').textContent = '目标 ' + num(S.target, 2);
  $('#hole-hint').innerHTML = '孔径 = 磁铁直径 + 2 × 间隙 = <b>' + num(S.magD + 2 * S.holeGap, 2) + ' mm</b>。' +
    (S.holeDepth < S.magH - 1e-9 ? '<b>孔深小于磁铁厚度（' + num(S.magH, 1) + ' mm），磁铁会露出切面。</b>' : '') +
    '清单里的“侧壁 / 底壁”按孔的尺寸计算。表面磁铁的孔暂不导出。';
  $('#b-stl-a').disabled = $('#b-stl-b').disabled = !S.split.on;
}

export function syncReadouts() {
  const mc = stats.minClear, tgt = S.target;
  const sFit = mc < -0.005 ? 'bad' : mc < tgt - 0.005 ? 'warn' : 'ok';
  setText('m-clear', sgn(mc, 2) + ' mm', sFit);
  setText('m-inter', mc < 0 ? num(-mc, 2) + ' mm' : '0', mc < 0 ? 'bad' : 'ok');
  setText('m-tight', num(stats.tight * 100, 0) + ' %', stats.tight > 0.02 ? 'warn' : 'ok');
  setText('m-contact', num(stats.contact * 100, 0) + ' %');
  setText('m-buried', num(stats.buried * 100, 0) + ' %');
  setText('m-shift', num(Math.hypot(S.pose.t[0], S.pose.t[1], S.pose.t[2]), 2) + ' mm');
  verdict('v-fit', sFit, sFit === 'ok' ? '可装配' : sFit === 'warn' ? '间隙不足' : '有干涉');

  let sPath = 'idle', tPath = '未拆分';
  if (S.split.on) {
    if (stats.path === null) { tPath = '—'; }
    else if (stats.path < -0.005 && stats.path < stats.bound - 0.05 * S.scale) { sPath = 'bad'; tPath = '滑入碰撞'; }
    else if (stats.path < tgt - 0.005) { sPath = 'warn'; tPath = '间隙不足'; }
    else { sPath = 'ok'; tPath = '可装入'; }
  }
  verdict('v-path', sPath, tPath);
  setText('m-path', stats.path === null ? '—' : sgn(stats.path, 2) + ' mm', stats.path === null ? undefined : sPath === 'idle' ? undefined : sPath);
  setText('m-bound', stats.bound === null ? '—' : sgn(stats.bound, 2) + ' mm');
  setText('m-fraca', S.split.on ? num(stats.fracA * 100, 0) + ' %' : '—');

  const bad = S.magnets.filter((m) => m.st === 'bad').length, warn = S.magnets.filter((m) => m.st === 'warn').length;
  const sMag = !S.magnets.length ? 'idle' : bad ? 'bad' : warn ? 'warn' : 'ok';
  verdict('v-mag', sMag, !S.magnets.length ? '未放置' : bad ? bad + ' 个不合格' : warn ? warn + ' 个偏薄' : S.magnets.length + ' 个达标');
  $('#mag-rule').innerHTML = '壁厚规则：侧壁、底壁不小于 <b>3 × 喷嘴</b>（当前 ' + num(3 * S.nozzle, 1) + ' mm）；小于 1 × 喷嘴会直接漏出。';

  const rd = REC.hi.clone().sub(REC.lo).toArray().map((x) => x * S.scale);
  setText('st-scale', '1 Å = ' + num(S.scale, 2) + ' mm');
  setText('st-size', dim3(rd) + ' mm');
  setText('st-clear', sgn(mc, 2) + ' mm');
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
  add('配体', ligandDims(), LIG.volume * Math.pow(S.ligScale, 3));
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
    const w = magnetWorld(a, { pos: V3(), axis: V3() });
    const cs = b ? [a.chk, b.chk] : [a.chk];
    const lat = Math.min.apply(null, cs.map((c) => c.lat)), end = Math.min.apply(null, cs.map((c) => c.end)), other = Math.min.apply(null, cs.map((c) => c.other));
    const repel = b && a.pole !== b.pole;
    let st = b ? (a.st === 'bad' || b.st === 'bad' ? 'bad' : a.st === 'warn' || b.st === 'warn' ? 'warn' : 'ok') : a.st;
    if (repel && st === 'ok') st = 'warn';
    const where = b ? 'A 半 + B 半' : a.host === 'rec' ? '受体' : '配体';
    const pos = [w.pos.x, w.pos.y, w.pos.z].map((v) => num(v * S.scale, 1)).join(', ');
    return '<div class="mag" data-s="' + st + '"><div class="mag-top"><span class="id">#' + a.id + '</span><span class="where">' + where +
      (b ? (repel ? ' · 同极相斥' : ' · 异极相吸') : '') + '</span>' +
      '<button data-act="pole" data-id="' + a.id + '">换极性</button><button data-act="del" data-id="' + a.id + '" class="danger">删除</button></div>' +
      '<div class="mag-pos">⌀' + num(S.magD, 1) + '×' + num(S.magH, 1) + ' mm · 中心 (' + pos + ')</div><div class="mag-chk">' +
      '<div>侧壁<b data-s="' + wallS(lat) + '">' + fmm(lat) + '</b></div><div>底壁<b data-s="' + wallS(end) + '">' + fmm(end) + '</b></div>' +
      '<div>' + (a.host === 'lig' ? '距受体' : '距配体') + '<b' + (a.host === 'lig' ? '' : ' data-s="' + wallS(other) + '"') + '>' + fmm(other) + '</b></div></div></div>';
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

// Model names and the two model-dependent hints come from the bundle metadata.
function modelName(part, fallback) { return String((part && part.name) || fallback); }

function fmtRmsd(x) {
  if (typeof x !== 'number' || !isFinite(x)) return '—';
  if (x === 0) return '0';
  if (x >= 0.001) return num(x, 3);
  const sup = { '-': '⁻', '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' };
  const parts = x.toExponential(0).split('e');
  return parts[0] + '×10' + parts[1].split('').map((c) => sup[c] || c).join('');
}

export function syncNames() {
  if (!META) return;
  const rn = modelName(META.receptor, '受体'), ln = modelName(META.ligand, '配体');
  document.title = rn + ' · ' + ln + ' 装配检具 — 3D 打印前预览';
  $('#brand-sub').textContent = rn + ' 受体 · ' + ln + ' 配体 · 打印前预览';
  $('#part-rec').textContent = '受体 ' + rn;
  $('#part-lig').textContent = '配体 ' + ln;
  const al = META.alignment || {};
  const poseHint = $('#h-pose');
  if (poseHint) {
    poseHint.innerHTML = al.found
      ? '默认位姿取自受体文件里自带的配体拷贝（晶体结构中的位置），与配体文件的对齐残差约 <b>' + fmtRmsd(al.rmsd) + ' Å</b>。滑块在此基础上做刚体平移 / 旋转（绕配体中心）；接触、埋藏比例和上面的间隙会实时更新，方便比较不同位姿。'
      : '受体文件里没有找到配体拷贝，配体按文件坐标显示；滑块可以让配体做刚体平移 / 旋转（绕配体中心），接触、埋藏比例和上面的间隙会实时更新，方便比较不同位姿。';
  }
  const mc = META.fit && META.fit.ligand_min_clearance;
  const fitHint = $('#h-fit');
  if (fitHint && typeof mc === 'number') {
    fitHint.innerHTML = '原始表面在口袋接触处互相嵌入，最多 <b>' + num(-mc, 2) + ' Å</b>。打印前必须留出间隙，否则配体放不进去或会蹭掉受体表面。';
  }
}

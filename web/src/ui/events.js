// All DOM event wiring: panels, tabs, views, imports, exports, config files and model bundles.
import { $, $$, flash } from './dom.js';
import { S, PRINTERS } from '../core/state.js';
import { AX, DEG, V3, num, clamp } from '../core/util.js';
import { META, REC, LIG, camera, controls, scene, requestRender } from '../core/ctx.js';
import { setSplitNormal, splitN } from '../core/split.js';
import { solveFit } from '../core/fit.js';
import { applyImport, markImportsDirty } from './imports.js';
import { removeMagnet } from '../core/magnets.js';
import { paintMagnet } from '../scene/magnets.js';
import { applyPrinter } from './panels.js';
import { refresh, selectLigand } from './refresh.js';
import { pickAt, setPick } from './picking.js';
import { exportHalf, exportLigand, exportLigands, exportReceptor, exportStand } from './export.js';
import { standPlan, standUp } from '../core/stand.js';
import { exportConfig, loadConfigFile } from './config.js';
import { screenshot } from './screenshot.js';
import { viewDir, resetView } from '../scene/renderer.js';
import { loadImport } from '../scene/imports.js';
import { loadBundle } from './loader.js';
// Show the chosen bottom face as the view's up, so the stand looks upright and the complex appears in the
// display orientation it would have on the stand. The standard views reset the camera up to +Z.
function standView() {
  if (!S.stand.on) { flash('先启用展示支架'); return; }
  const W = V3(...standUp()).normalize();
  const H = V3(-0.55, -0.75, 0).projectOnPlane(W);
  if (H.lengthSq() < 1e-6) H.set(1, 0, 0).projectOnPlane(W);
  H.normalize();
  const dist = Math.max(40, camera.position.distanceTo(controls.target));
  camera.up.copy(W);
  camera.position.copy(controls.target).addScaledVector(H, dist);
  camera.lookAt(controls.target);
  controls.update();
  requestRender();
}

export function initUI() {
  const on = (id, ev, fn) => $('#' + id).addEventListener(ev, fn);
  const rng = (id, fn) => on(id, 'input', (e) => { fn(parseFloat(e.target.value)); refresh(); });
  const chk = (id, fn) => on(id, 'change', (e) => { fn(e.target.checked); refresh(); });
  const sel = () => S.ligands[S.sel];               // the ligand the fit and pose sliders act on
  rng('r-scale', (v) => { S.scale = v; });
  rng('r-target', (v) => { S.target = v; });
  rng('r-poff', (v) => { S.pocketOffset = v; });
  rng('r-loff', (v) => { sel().offset = v; });
  rng('r-lscl', (v) => { sel().scale = v; });
  rng('r-rec-op', (v) => { S.recOpacity = v; });
  rng('r-lig-op', (v) => { S.ligOpacity = v; });
  rng('r-az', (v) => { S.split.on = true; S.split.az = v; });
  rng('r-el', (v) => { S.split.on = true; S.split.el = v; });
  rng('r-off', (v) => { S.split.on = true; S.split.off = v; });
  rng('r-exp', (v) => { S.split.on = true; S.split.explode = v; });
  rng('r-md', (v) => { S.magD = v; });
  rng('r-mh', (v) => { S.magH = v; });
  rng('r-hd', (v) => { S.holeDepth = v; });
  rng('r-hg', (v) => { S.holeGap = v; });
  chk('c-holes', (v) => { S.holes = v; });
  chk('c-facedown', (v) => { S.faceDown = v; });
  chk('c-stand', (v) => { S.stand.on = v; });
  on('s-s-type', 'change', (e) => { S.stand.type = e.target.value; refresh(); });
  rng('r-pdia', (v) => { S.stand.post.dia = v; });
  rng('r-pdep', (v) => { S.stand.post.depth = v; });
  rng('r-pgap', (v) => { S.stand.post.gap = v; });
  rng('r-bdia', (v) => { S.stand.post.baseDia = v; });
  rng('r-bthk', (v) => { S.stand.post.baseThk = v; });
  rng('r-s-az', (v) => { S.stand.az = v; });
  rng('r-s-el', (v) => { S.stand.el = v; });
  rng('r-s-lift', (v) => { S.stand.lift = v; });
  rng('r-s-baseh', (v) => { S.stand.baseH = v; });
  rng('r-s-baser', (v) => { S.stand.baseR = v; });
  rng('r-s-stemd', (v) => { S.stand.stemD = v; });
  rng('r-s-sr', (v) => { S.stand.supportR = v; });
  rng('r-s-st', (v) => { S.stand.supportT = v; });
  rng('r-s-clr', (v) => { S.stand.clearance = v; });
  rng('r-s-smooth', (v) => { S.stand.smooth = v; });
  rng('r-s-plat', (v) => { const p = standPlan(); if (p && p.platMax > p.platMin) S.stand.platFrac = clamp((v - p.platMin) / (p.platMax - p.platMin), 0, 1); });
  rng('r-s-ou', (v) => { S.stand.offU = v; });
  rng('r-s-ov', (v) => { S.stand.offV = v; });
  on('s-s-axis', 'change', (e) => { S.stand.axis = e.target.value; refresh(); });
  on('b-stand-view', 'click', standView);
  chk('c-rec', (v) => { S.showRec = v; });
  chk('c-cav', (v) => { S.showCav = v; });
  chk('c-mag', (v) => { S.showMag = v; });
  chk('c-color', (v) => { S.showColor = v; });
  chk('c-bed', (v) => { S.showBed = v; });
  chk('c-axes', (v) => { S.showAxes = v; });
  chk('c-wire', (v) => { S.wire = v; });
  chk('c-split', (v) => { S.split.on = v; });
  chk('c-showa', (v) => { S.split.on = true; S.split.showA = v; });
  chk('c-showb', (v) => { S.split.on = true; S.split.showB = v; });

  // ligand list (left panel), ligand chips and the ligand table all select a ligand
  $('#lig-list').addEventListener('click', (e) => {
    if (e.target.closest('.check')) return;
    const row = e.target.closest('.lig-row');
    if (row) selectLigand(+row.dataset.k);
  });
  $('#lig-list').addEventListener('change', (e) => {
    const row = e.target.closest('.lig-row');
    if (row && e.target.dataset.act === 'vis') { S.showLig[+row.dataset.k] = e.target.checked; refresh(); }
  });
  $('#lig-chips').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) selectLigand(+b.dataset.k); });
  $('#lig-body').addEventListener('click', (e) => { const r = e.target.closest('tr'); if (r && r.dataset.k) selectLigand(+r.dataset.k); });

  on('b-auto-pocket', 'click', () => solveFit('pocket'));
  on('b-auto-half', 'click', () => solveFit('half'));
  on('b-auto-lig', 'click', () => solveFit('lig'));
  on('b-fit-reset', 'click', () => { for (const st of S.ligands) { st.scale = 1; st.offset = 0; } S.pocketOffset = 0; refresh(); });
  for (let i = 0; i < 3; i++) {
    rng('r-p' + 'xyz'[i], (v) => { sel().pose.t[i] = v; });
    rng('r-pr' + 'xyz'[i], (v) => { sel().pose.r[i] = v; });
  }
  on('b-pose-reset', 'click', () => { sel().pose = { t: [0, 0, 0], r: [0, 0, 0] }; refresh(); });

  $('#split-presets').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const p = b.dataset.p;
    if (p === 'flip') {
      // reverse the normal: the same plane seen from the other side, A and B swap
      S.split.az = S.split.az > 0 ? S.split.az - 180 : S.split.az + 180; S.split.el = -S.split.el; S.split.off = -S.split.off;
    } else {
      const n = p === 'x' ? AX.X : p === 'y' ? AX.Y : p === 'z' ? AX.Z : META.split_presets && META.split_presets[+p] ? V3(...META.split_presets[+p].n) : null;
      if (!n) return;
      setSplitNormal(n); S.split.off = 0; S.split.anchor = null; S.split.on = true;
    }
    refresh();
  });
  on('b-look', 'click', () => { if (!META) return; viewDir(splitN(), REC.radius / Math.sin(camera.fov * DEG / 2) * 1.12); });
  on('b-pick-plane', 'click', () => setPick('plane'));
  on('b-pick-surf', 'click', () => setPick('surface'));
  $('#mag-presets').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    S.magD = parseFloat(b.dataset.d); S.magH = parseFloat(b.dataset.h);
    refresh();
  });
  $('#mag-list').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const m = S.magnets.find((x) => x.id === +b.dataset.id);
    if (!m) return;
    if (b.dataset.act === 'del') removeMagnet(m);
    else { const t = m.pair || m; t.pole = -t.pole; paintMagnet(t); }
    refresh();
  });

  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    $$('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
    $$('.tab').forEach((x) => x.classList.toggle('on', x.dataset.tab === b.dataset.tab));
  });

  $('#views').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const v = b.dataset.view, dist = REC.radius / Math.sin(camera.fov * DEG / 2) * 1.12;
    $$('#views button').forEach((x) => x.classList.toggle('on', x === b && v !== 'reset'));
    if (v === 'asm') {
      S.split.on = false; S.split.explode = 0; S.split.showA = S.split.showB = true; S.showRec = true;
      if (S.recOpacity > 0.9) S.recOpacity = 0.38;
    } else if (v === 'a' || v === 'b') {
      S.split.on = true; S.split.explode = 0; S.showRec = true;
      S.split.showA = v === 'a'; S.split.showB = v === 'b';
      if (S.recOpacity < 0.9) S.recOpacity = 1;
      viewDir(v === 'a' ? splitN() : splitN().negate(), dist);
    } else if (v === 'top') viewDir(V3(0, -0.001, 1), dist);
    else if (v === 'front') viewDir(V3(0, -1, 0), dist);
    else if (v === 'side') viewDir(V3(1, 0, 0), dist);
    else if (v === 'reset') resetView();
    refresh();
  });

  on('b-stl-a', 'click', () => exportHalf('A'));
  on('b-stl-b', 'click', () => exportHalf('B'));
  on('b-stl-rec', 'click', exportReceptor);
  on('b-stand', 'click', exportStand);
  $('#lig-export').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.k === 'all') exportLigands(); else exportLigand(+b.dataset.k);
  });
  on('b-config2', 'click', exportConfig);
  on('b-shot', 'click', screenshot);
  on('b-config', 'click', exportConfig);
  on('b-config-in', 'click', () => $('#f-config').click());
  on('f-config', 'change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) loadConfigFile(file);
  });
  on('b-import', 'click', () => $('#f-import').click());
  on('f-import', 'change', (e) => { importFiles(Array.from(e.target.files)); e.target.value = ''; });
  const st = $('#stage');
  st.addEventListener('dragover', (e) => { e.preventDefault(); });
  st.addEventListener('drop', (e) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files), cfg = files.filter((x) => /\.json$/i.test(x.name)), rest = files.filter((x) => !/\.json$/i.test(x.name));
    for (const x of cfg) loadConfigFile(x);
    if (rest.length) importFiles(rest);
  });

  const printer = $('#s-printer');
  for (const [key, p] of Object.entries(PRINTERS)) {
    const o = document.createElement('option');
    o.value = key; o.textContent = p[0];
    printer.appendChild(o);
  }
  printer.value = S.printer;
  $('#bed-hint').textContent = '打印床 ' + S.bed[0] + ' × ' + S.bed[1] + ' mm，最大高度 ' + S.bed[2] + ' mm';
  printer.addEventListener('change', () => { applyPrinter(printer.value, PRINTERS[printer.value].slice(1)); refresh(); });
  for (const id of ['n-bx', 'n-by', 'n-bz']) {
    on(id, 'input', () => {
      applyPrinter('custom', [Math.max(20, +$('#n-bx').value || 0), Math.max(20, +$('#n-by').value || 0), Math.max(20, +$('#n-bz').value || 0)]);
      refresh();
    });
  }
  on('s-nozzle', 'change', (e) => { S.nozzle = parseFloat(e.target.value); refresh(); });

  $('#import-list').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const im = S.imports.find((x) => x.id === +b.dataset.id);
    if (!im) return;
    if (b.dataset.act === 'del') { scene.remove(im.obj); S.imports.splice(S.imports.indexOf(im), 1); }
    else if (b.dataset.act === 'tolig') { if (!LIG) return; im.t = LIG.c.toArray(); applyImport(im); flash('已把 ' + im.name + ' 平移到当前配体中心'); }
    else im.visible = !im.visible;
    markImportsDirty();
    refresh();
  });
  $('#import-list').addEventListener('input', (e) => {
    const t = e.target;
    if (!t.dataset || !t.dataset.key) return;
    const im = S.imports.find((x) => x.id === +t.closest('.mag').querySelector('button').dataset.id);
    if (!im) return;
    const v = parseFloat(t.value);
    if (!isFinite(v)) return;
    if (t.dataset.key === 'k') im.k = v; else im[t.dataset.key][+t.dataset.i] = v;
    applyImport(im);
    refresh();
  });

  const cv = $('#gl');
  let down = null;
  cv.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  cv.addEventListener('pointerup', (e) => {
    if (down && S.pick && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) pickAt(e);
    down = null;
  });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.pick) setPick(null); });

  on('b-blob', 'click', () => $('#f-blob').click());
  on('f-blob', 'change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) loadBundleFile(file);
  });
  // a .blob dropped anywhere on the page loads a new model (the stage drop keeps handling STL / JSON)
  window.addEventListener('dragover', (e) => { e.preventDefault(); }, true);
  window.addEventListener('drop', (e) => {
    const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
    const blobFile = files.find((f) => /\.blob$/i.test(f.name));
    if (!blobFile) return;
    e.preventDefault();
    e.stopPropagation();
    loadBundleFile(blobFile);
  }, true);
}

async function loadBundleFile(file) {
  try {
    const meta = await loadBundle(await file.arrayBuffer());
    flash('已载入模型：' + meta.receptor.name + ' 受体 · ' + meta.ligands.map((l) => l.name).join('、') + ' 配体');
  } catch (err) {
    console.warn(err);
    flash('模型数据导入失败：' + (err && err.message ? err.message : err));
  }
}

async function importFiles(files) {
  for (const file of files) {
    try {
      const { obj, dims, volume } = await loadImport(file, S.nextImp);
      const im = { id: S.nextImp++, name: file.name, obj, k: 1 / S.scale, t: [0, 0, 0], r: [0, 0, 0], dims, volume, visible: true };
      applyImport(im);
      S.imports.push(im);
      scene.add(obj);
      markImportsDirty();
      flash('已导入 ' + file.name + '（按 1 单位 = ' + num(S.scale, 2) + ' mm 换算，可在下方调整）');
    } catch (err) {
      console.warn(err);
      flash('导入失败：' + file.name + '（' + (err && err.message ? err.message : err) + '）');
    }
  }
  refresh();
}
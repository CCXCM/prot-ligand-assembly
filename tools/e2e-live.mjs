// Live end-to-end check: the real asmfit server and the model-free viewer (Round 2).
//
//   node tools/e2e-live.mjs [path/to/dist/assembly-viewer.html] [--multi RECEPTOR LIGAND1 LIGAND2]
//
// Starts `python3 -m asmfit serve --html <html>` (default dist/assembly-viewer.html), verifies the
// model-free server-mode welcome state, uploads receptor and ligand meshes extracted from
// tests/fixtures/6w63-x77.blob, waits for the model to load, saves the prepared ASM2 bundle through
// the form and checks what the viewer shows. With --multi it also uploads a real complex with two
// ligands through a two-row form.
// Needs python3 with numpy and scipy; takes about a minute (the receptor distance field is the slow part).
import puppeteer from 'puppeteer-core';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const multiAt = args.indexOf('--multi');
const multi = multiAt >= 0 ? args.slice(multiAt + 1, multiAt + 4).map((f) => path.resolve(f)) : null;
if (multiAt >= 0) args.splice(multiAt);
const html = path.resolve(args[0] || path.join(root, 'dist', 'assembly-viewer.html'));
const port = 8700 + Math.floor(Math.random() * 200);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asm-live-'));
const dl = fs.mkdtempSync(path.join(os.tmpdir(), 'asm-live-dl-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : '')); };

// Read gzip(ASM1|ASM2 | uint32 jsonLen | JSON meta | sections) without touching the sections.
function readBundleMeta(file) {
  const raw = zlib.gunzipSync(fs.readFileSync(file));
  const magic = raw.toString('latin1', 0, 4);
  if (magic !== 'ASM1' && magic !== 'ASM2') throw new Error('not an ASM1/ASM2 bundle');
  const jsonLen = raw.readUInt32LE(4);
  const meta = JSON.parse(raw.subarray(8, 8 + jsonLen).toString());
  if (magic === 'ASM2') {
    const model = meta.model || {};
    const ligands = (model.ligands || []).map((l) => ({ name: l.name, role: l.role || '' }));
    return {
      format: 'asm2', version: meta.version,
      receptor: { name: model.receptor && model.receptor.name != null ? model.receptor.name : '' },
      ligands,
    };
  }
  const ligs = Array.isArray(meta.ligands) && meta.ligands.length ? meta.ligands : (meta.ligand ? [meta.ligand] : []);
  return {
    format: 'asm1',
    receptor: meta.receptor || { name: '' },
    ligands: ligs.map((l) => ({ name: l.name, role: l.role || '' })),
  };
}

async function waitFiles(re, count) {
  for (let t = 0; t < 300; t++) {
    const files = fs.readdirSync(dl).filter((x) => re.test(x) && !x.endsWith('.crdownload'));
    if (files.length >= count) { await sleep(300); return files.sort(); }
    await sleep(100);
  }
  throw new Error('download timed out: ' + re);
}
async function waitServerBoot(pg) {
  await pg.waitForFunction(() => window.__asm && window.__asm.scene &&
    document.getElementById('server-import-block') &&
    !document.getElementById('server-import-block').hidden &&
    document.getElementById('lig-rows') &&
    document.getElementById('lig-rows').children.length >= 1, { timeout: 120000 });
}

const extract = `
import sys
import numpy as np
from asmfit.bundle import read_bundle
from asmfit.geometry import mesh
b = read_bundle(open(sys.argv[1], 'rb').read())
model = b.meta['model']
rec = model['receptor']['geometry']
lig = model['ligands'][0]['geometry']
for part, out in ((rec, sys.argv[2]), (lig, sys.argv[3])):
    lo, hi = np.array(part['bbox'], dtype='float64')
    V = lo + b.sections[part['pos']].astype('float64') * (hi - lo) / 65535.0
    mesh.write_stl(out, V, b.sections[part['idx']].astype('int64'))
`;
const rec = path.join(tmp, 'receptor.stl'), lig = path.join(tmp, 'ligand.stl');
const ex = spawnSync('python3', ['-c', extract, path.join(root, 'tests/fixtures/6w63-x77.blob'), rec, lig], { cwd: root, encoding: 'utf8' });
if (ex.status !== 0) { console.log('FAIL  could not extract fixture meshes: ' + ex.stderr.trim()); process.exit(1); }

const srv = spawn('python3', ['-m', 'asmfit', 'serve', '--port', String(port), '--html', html], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
srv.stdout.on('data', (d) => { out += d; });
srv.stderr.on('data', (d) => { out += d; });
const browser = await puppeteer.launch({
  executablePath: process.env.CHROMIUM || '/usr/bin/chromium', headless: 'new',
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const cdp = await browser.target().createCDPSession();
await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
try {
  for (let t = 0; t < 200 && !out.includes('listening'); t++) await sleep(100);
  if (!out.includes('listening')) throw new Error('server did not start: ' + out);
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
  await waitServerBoot(page);
  const ui = await page.evaluate(() => {
    const w = document.getElementById('welcome');
    return {
      ready: window.__asm.ready,
      form: !document.getElementById('server-import-block').hidden,
      formVisible: !!document.getElementById('server-import').offsetParent,
      blob: getComputedStyle(document.getElementById('blob-import')).display,
      panel: window.__asm.state.session.panel,
      activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '',
      serverInImportTab: !!document.querySelector('.tab[data-tab="import"] #server-import-block'),
      welcomeHidden: w ? w.hidden : null,
      welcomeImportHidden: document.getElementById('b-welcome-import') ? document.getElementById('b-welcome-import').hidden : null,
      serverHintHidden: document.getElementById('welcome-server-hint') ? document.getElementById('welcome-server-hint').hidden : null,
    };
  });
  check('server mode boots model-free in the default 导入 tab with the welcome hint, upload form and no .blob button', ui.ready === false && ui.form && ui.formVisible && ui.blob === 'none' && ui.panel === 'import' && ui.activeTab === 'import' && ui.serverInImportTab && ui.welcomeHidden === false && ui.welcomeImportHidden === true && ui.serverHintHidden === false, JSON.stringify(ui));
  await page.evaluate(() => {
    document.getElementById('in-rec-name').value = '6W63';
    const ligName = document.getElementById('in-lig-name') || document.querySelector('#lig-rows .in-lig-name');
    if (ligName) ligName.value = 'X77';
    const u = document.getElementById('s-units'); u.value = 'angstrom'; u.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await (await page.$('#f-rec-model')).uploadFile(rec);
  await (await page.$('#f-lig-model')).uploadFile(lig);
  const status = () => page.evaluate(() => document.getElementById('server-status').textContent);
  await page.evaluate(() => document.getElementById('b-server-prepare').click());
  let st = '';
  for (let t = 0; t < 480 && !st.includes('已载入') && !/失败|错误/.test(st); t++) { await sleep(500); st = await status(); }
  check('upload, prepare and load finish', st.includes('已载入'), st.slice(0, 90));
  const m = await page.evaluate(() => {
    const a = window.__asm;
    const model = a.model, rt = a.runtime;
    return {
      names: [model.receptor.name, model.ligands[0].name],
      found: model.ligands[0].alignment.found,
      verts: [rt.receptor.n, rt.ligands[0].n],
      minClear: a.derived.fit.minClear,
      title: document.title, brandSub: document.getElementById('brand-sub').textContent,
      welcomeHidden: document.getElementById('welcome').hidden,
      gizmoHidden: document.getElementById('gizmo-bar').hidden,
      hint: document.body.innerText.includes('没有找到') || document.getElementById('server-status').textContent.includes('没有找到'),
      status: document.getElementById('server-status').textContent,
      panel: a.state.session.panel,
      activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '',
      modelInfo: document.getElementById('import-model-info').textContent,
    };
  });
  check('loading the prepared model hides the welcome overlay and shows the gizmo bar', m.welcomeHidden === true && m.gizmoHidden === false, JSON.stringify({ welcomeHidden: m.welcomeHidden, gizmoHidden: m.gizmoHidden }));
  check('names typed into the form reach the model', m.names[0] === '6W63' && m.names[1] === 'X77' && (m.title.includes('6W63') || m.brandSub.includes('6W63')) && (m.title.includes('X77') || m.brandSub.includes('X77')), m.names.join('/') + ' | ' + m.title + ' | ' + m.brandSub);
  check('meshes are the uploaded ones', m.verts[0] === 74153 && m.verts[1] === 2453, m.verts.join('/'));
  check('no ligand copy in the receptor file: ligand kept at file coordinates, viewer says so', m.found === false && m.hint && m.status.includes('没有找到'), 'found=' + m.found);
  check('fit numbers match the embedded model', Math.abs(m.minClear + 0.6793) < 0.01, m.minClear.toFixed(4));
  check('loading switches to the fit tab and renders model info in the import tab', m.panel === 'fit' && m.activeTab === 'fit' && m.modelInfo.includes('ASM2') && m.modelInfo.includes('6W63') && m.modelInfo.includes('X77') && m.modelInfo.includes('74153 顶点'), JSON.stringify({ panel: m.panel, active: m.activeTab, info: m.modelInfo }).slice(0, 260));

  // the prepared bundle can be saved through the import tab (server sends the attachment name)
  await page.evaluate(() => { document.querySelector('#tabs [data-tab="import"]').click(); });
  await sleep(100);
  const importTab = await page.evaluate(() => ({ activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '', saveVisible: !!document.getElementById('b-blob-save').offsetParent }));
  check('the import tab exposes the prepared bundle save action', importTab.activeTab === 'import' && importTab.saveVisible, JSON.stringify(importTab));
  const save = await page.evaluate(() => {
    const row = document.getElementById('blob-save'), hint = document.getElementById('blob-save-hint'), button = document.getElementById('b-blob-save');
    return { hidden: row.hidden, hint: hint.hidden ? '' : hint.textContent, url: button.dataset.url || '' };
  });
  check('the prepared bundle can be saved', !save.hidden && save.hint.startsWith('model-data-6W63.blob') && /KB|MB/.test(save.hint) && save.url.startsWith('/api/blob/'), save.hint);
  await page.click('#b-blob-save');
  const saved = await waitFiles(/^model-data-6W63\.blob$/, 1);
  const savedMeta = readBundleMeta(path.join(dl, saved[0]));
  check('the saved file is the prepared ASM2 bundle', savedMeta.format === 'asm2' && savedMeta.receptor.name === '6W63' && savedMeta.ligands[0].name === 'X77', savedMeta.format + ' ' + savedMeta.receptor.name + ' / ' + savedMeta.ligands[0].name);
  fs.renameSync(path.join(dl, saved[0]), path.join(dl, 'single.blob'));
  check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));

  // ---- a real complex with two ligands (--multi) ---------------------------------------
  if (multi) {
    const errors2 = [];
    const p2 = await browser.newPage();
    await p2.setViewport({ width: 1440, height: 900 });
    p2.on('pageerror', (e) => errors2.push('pageerror: ' + e.message));
    p2.on('console', (m) => { if (m.type() === 'error') errors2.push('console: ' + m.text()); });
    await p2.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
    await waitServerBoot(p2);
    const stems = multi.slice(1).map((f) => path.basename(f).replace(/\.[^.]+$/, '').toUpperCase());
    await p2.click('#b-add-lig');
    const rows = await p2.$$('#lig-rows .lig-form');
    await (await p2.$('#f-rec-model')).uploadFile(multi[0]);
    await (await rows[0].$('.f-lig-model')).uploadFile(multi[1]);
    await (await rows[1].$('.f-lig-model')).uploadFile(multi[2]);
    for (const [i, role] of [[0, '配体'], [1, '辅因子']]) {
      await rows[i].$eval('.in-lig-name', (el, v) => { el.value = v; }, stems[i]);
      await rows[i].$eval('.in-lig-role', (el, v) => { el.value = v; }, role);
    }
    await p2.click('#b-server-prepare');
    let st2 = '';
    for (let t = 0; t < 1200 && !st2.includes('已载入') && !/失败|错误/.test(st2); t++) { await sleep(500); st2 = await p2.evaluate(() => document.getElementById('server-status').textContent); }
    const two = await p2.evaluate(() => {
      const a = window.__asm;
      const model = a.model, rt = a.runtime;
      return {
        names: model.ligands.map((l) => l.name),
        roles: model.ligands.map((l) => l.role),
        verts: rt.ligands.map((L) => L.n),
        found: model.ligands.map((l) => l.alignment.found),
        clear: a.derived.fit.ligands.map((o) => o.minClear),
        status: document.getElementById('server-status').textContent,
        welcomeHidden: document.getElementById('welcome').hidden,
        rows: document.querySelectorAll('#lig-list .lig-row').length,
        sub: document.getElementById('brand-sub').textContent,
        panel: a.state.session.panel,
        activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '',
        modelInfo: document.getElementById('import-model-info').textContent,
      };
    });
    check('two ligands: upload, prepare and load finish', st2.includes('已载入'), st2.slice(0, 80));
    check('two ligands: welcome hides, fit becomes active and names/roles from the form load', two.welcomeHidden === true && two.names.join() === stems.join() && two.roles.join() === '配体,辅因子' && two.rows === 2 && two.panel === 'fit' && two.activeTab === 'fit' && two.modelInfo.includes(stems[0]) && two.modelInfo.includes(stems[1]), two.names.join('/') + ' ' + two.roles.join('/') + ' | ' + two.panel + '/' + two.activeTab);
    check('two ligands: each keeps its own clearance and the status names both', two.clear.length === 2 && two.clear.every((v) => typeof v === 'number') && two.status.includes(stems[0]) && two.status.includes(stems[1]), two.clear.map((v) => v.toFixed(3)).join(' / '));
    await p2.evaluate(() => { document.querySelector('#tabs [data-tab="import"]').click(); });
    await sleep(100);
    const save2 = await p2.evaluate(() => ({ hidden: document.getElementById('blob-save').hidden, hint: document.getElementById('blob-save-hint').textContent, activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '', visible: !!document.getElementById('b-blob-save').offsetParent }));
    check('two ligands: the bundle can be saved from the import tab', !save2.hidden && save2.hint.startsWith('model-data-DHFR.blob') && save2.activeTab === 'import' && save2.visible, save2.hint);
    check('two ligands: no console errors', errors2.length === 0, errors2.slice(0, 3).join(' | '));
  }
} catch (err) {
  failed++;
  console.log('FAIL  run aborted: ' + (err && err.stack ? err.stack : err));
} finally {
  await browser.close();
  srv.kill('SIGINT');
  await sleep(500);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(dl, { recursive: true, force: true });
}
console.log(failed ? failed + ' check(s) failed' : 'all checks passed');
process.exit(failed ? 1 : 0);

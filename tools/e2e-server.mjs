// End-to-end test for the server-mode import form (model-free viewer, Round 2).
//
//   node tools/e2e-server.mjs [dist/assembly-viewer.html] [single.blob] [multi.blob]
//
// Defaults: dist/assembly-viewer.html, tests/fixtures/6w63-x77.blob, tests/fixtures/multiligand.blob.
// Starts tools/mock-server.mjs on a free port, drives the server import form in headless Chromium,
// then checks the failure path (the mock is told to fail /api/prepare) leaves the previous model loaded.
// With a third file (a bundle with several ligands) a second mock serves a two-row form.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { startMockServer } from './mock-server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = path.resolve(process.argv[2] || path.join(root, 'dist', 'assembly-viewer.html'));
const blob = path.resolve(process.argv[3] || path.join(root, 'tests', 'fixtures', '6w63-x77.blob'));
const multiArg = process.argv[4];
const multiDefault = path.join(root, 'tests', 'fixtures', 'multiligand.blob');
const multiBlob = multiArg === '' ? null : path.resolve(multiArg || (fs.existsSync(multiDefault) ? multiDefault : ''));
const singleBlob = path.resolve(process.argv[3] || path.join(root, 'tests', 'fixtures', '6w63-x77.blob'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asm-server-e2e-'));
const dl = fs.mkdtempSync(path.join(os.tmpdir(), 'asm-server-dl-'));
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : '')); };
const REC_NAME = 'MockRec', LIG_NAME = 'MockLig';
const recFile = path.join(tmp, 'receptor.pdb');
const ligFile = path.join(tmp, 'ligand.sdf');
const lig2File = path.join(tmp, 'ligand2.sdf');
fs.writeFileSync(recFile, 'HEADER mock receptor\nEND\n');
fs.writeFileSync(ligFile, 'mock ligand\n');
fs.writeFileSync(lig2File, 'mock ligand 2\n');

async function typeNames(page, receptor, ligand) {
  await page.evaluate((r, l) => {
    document.getElementById('in-rec-name').value = r;
    const ligEl = document.getElementById('in-lig-name') || document.querySelector('#lig-rows .in-lig-name');
    if (ligEl) ligEl.value = l;
  }, receptor, ligand);
}
// Normalise gzip(ASM1|ASM2 | uint32 jsonLen | JSON meta | sections) -> {format, receptor, ligands}
function readBundleMeta(file) {
  const raw = zlib.gunzipSync(fs.readFileSync(file));
  const magic = raw.toString('latin1', 0, 4);
  if (magic !== 'ASM1' && magic !== 'ASM2') throw new Error('not an ASM1/ASM2 bundle');
  const jsonLen = raw.readUInt32LE(4);
  const meta = JSON.parse(raw.subarray(8, 8 + jsonLen).toString());
  if (magic === 'ASM2') {
    const model = meta.model || {};
    return {
      format: 'asm2',
      receptor: { name: (model.receptor && model.receptor.name) || '' },
      ligands: (model.ligands || []).map((l) => ({ name: l.name, role: l.role || '' })),
    };
  }
  const ligs = Array.isArray(meta.ligands) && meta.ligands.length ? meta.ligands : (meta.ligand ? [meta.ligand] : []);
  return {
    format: 'asm1',
    receptor: { name: (meta.receptor && meta.receptor.name) || '' },
    ligands: ligs.map((l) => ({ name: l.name, role: l.role || '' })),
  };
}

async function waitFiles(re, count) {
  for (let t = 0; t < 200; t++) {
    const files = fs.readdirSync(dl).filter((x) => re.test(x) && !x.endsWith('.crdownload'));
    if (files.length >= count) { await new Promise((r) => setTimeout(r, 300)); return files.sort(); }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('download timed out: ' + re);
}

function watchErrors(page, sink) {
  page.on('pageerror', (e) => sink.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') sink.push('console: ' + m.text()); });
}
async function open(browser, url, errors) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  watchErrors(page, errors);
  await page.goto(url, { waitUntil: 'load' });
  // The viewer is model-free now: wait for the app + server form to be ready, not for a loaded model.
  await page.waitForFunction(() => window.__asm && window.__asm.scene &&
    document.getElementById('server-import-block') &&
    !document.getElementById('server-import-block').hidden &&
    document.getElementById('lig-rows') &&
    document.getElementById('lig-rows').children.length >= 1, { timeout: 120000 });
  return page;
}
const ligFileSel = '#f-lig-model, #lig-rows .f-lig-model';

let mock = null, mock2 = null, browser = null;
try {
  mock = await startMockServer({ port: 0, htmlPath: html, blobPath: blob });
  const health = await (await fetch(mock.url + 'api/health')).json();
  check('mock server: /api/health', health && health.ok === true, JSON.stringify(health));
  const served = await (await fetch(mock.url)).text();
  check('mock server: injects __ASM_SERVER__ before </body>',
    served.includes('window.__ASM_SERVER__ = true;') && served.indexOf('window.__ASM_SERVER__') < served.lastIndexOf('</body>'));

  browser = await puppeteer.launch({
    executablePath: process.env.CHROMIUM || '/usr/bin/chromium', headless: 'new',
    args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  const cdp = await browser.target().createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });

  // ---- happy path -------------------------------------------------------------------
  const errors = [];
  const page = await open(browser, mock.url, errors);
  const ui = await page.evaluate(() => {
    const block = document.getElementById('server-import-block');
    const form = document.getElementById('server-import');
    const welcome = document.getElementById('welcome');
    return {
      flag: window.__ASM_SERVER__ === true,
      ready: window.__asm.ready,
      blockHidden: block.hidden,
      visible: !!form.offsetParent,
      heading: document.querySelector('.server-head').textContent.trim(),
      blobHidden: document.getElementById('b-blob').hidden,
      blobGroupHidden: document.getElementById('blob-import').hidden,
      welcomeHidden: welcome ? welcome.hidden : null,
      welcomeImportHidden: document.getElementById('b-welcome-import') ? document.getElementById('b-welcome-import').hidden : null,
      serverHintHidden: document.getElementById('welcome-server-hint') ? document.getElementById('welcome-server-hint').hidden : null,
      serverHintText: document.getElementById('welcome-server-hint') ? document.getElementById('welcome-server-hint').textContent : '',
      required: document.getElementById('f-rec-model').required && !!document.querySelector('#lig-rows .f-lig-model[required]'),
      panel: window.__asm.state.session.panel,
      activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '',
      serverInImportTab: !!document.querySelector('.tab[data-tab="import"] #server-import-block'),
      leftHasImport: !!(document.querySelector('.panel.left #server-import-block') || document.querySelector('.panel.left #b-blob')),
      rows: document.querySelectorAll('#lig-rows .lig-form').length,
      placeholder: document.getElementById('in-rec-name').placeholder,
      units: Array.from(document.querySelectorAll('#s-units option')).map((o) => o.value + ':' + o.textContent).join(','),
      button: document.getElementById('b-server-prepare').textContent.trim(),
    };
  });
  check('server mode boots model-free in the default 导入 tab with the upload form visible', ui.flag && ui.ready === false && !ui.blockHidden && ui.visible && ui.heading.includes('导入受体 / 配体模型') && ui.panel === 'import' && ui.activeTab === 'import' && ui.serverInImportTab && !ui.leftHasImport, JSON.stringify({ panel: ui.panel, active: ui.activeTab, form: ui.serverInImportTab }) + ' ' + ui.heading);
  check('server mode welcome shows the server hint and hides the blob import action', ui.welcomeHidden === false && ui.welcomeImportHidden === true && ui.serverHintHidden === false && ui.serverHintText.includes('本地服务模式') && ui.ready === false, ui.serverHintText);
  check('server mode: .blob button in the DOM but hidden', ui.blobHidden && ui.blobGroupHidden);
  check('server mode: one ligand row, fields and units', ui.rows === 1 && ui.required && ui.placeholder === '默认取文件名' && ui.units === 'auto:自动,angstrom:Å,mm:mm' && ui.button === '生成并载入', ui.units + ' / ' + ui.button);

  await page.click('#b-server-prepare');
  await page.waitForFunction(() => document.getElementById('server-status').textContent.includes('请选择受体模型和每个配体的模型文件'), { timeout: 5000 });
  check('missing files: status line asks for the files', true);

  await (await page.$('#f-rec-model')).uploadFile(recFile);
  await (await page.$(ligFileSel)).uploadFile(ligFile);
  await typeNames(page, REC_NAME, LIG_NAME);
  await page.select('#s-units', 'angstrom');
  await page.click('#b-server-prepare');
  await page.waitForFunction(() => document.getElementById('server-status').textContent.includes('已载入'), { timeout: 120000 });
  const loaded = await page.evaluate(() => ({
    status: document.getElementById('server-status').textContent,
    state: document.getElementById('server-status').dataset.s,
    receptor: window.__asm.model.receptor.name,
    ligand: window.__asm.model.ligands[0].name,
    n: window.__asm.model.ligands.length,
    ready: window.__asm.ready,
    welcomeHidden: document.getElementById('welcome').hidden,
    gizmoHidden: document.getElementById('gizmo-bar').hidden,
    partReceptor: document.getElementById('part-rec').textContent,
    buttonDisabled: document.getElementById('b-server-prepare').disabled,
    panel: window.__asm.state.session.panel,
    activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '',
    modelInfo: document.getElementById('import-model-info').textContent,
  }));
  const posted = mock.lastPrepare();
  check('server import: names typed into the form are in the bundle', loaded.receptor === REC_NAME && loaded.ligand === LIG_NAME && loaded.n === 1, loaded.receptor + ' / ' + loaded.ligand);
  check('server import: the request carries a one-entry ligand list', posted && Array.isArray(posted.ligands) && posted.ligands.length === 1 && posted.ligands[0].name === LIG_NAME && posted.units === 'angstrom' && !('licorice' in posted.ligands[0]), JSON.stringify(posted && posted.ligands));
  check('server import: status line reports the loaded model',
    loaded.status.includes('已载入：' + REC_NAME + ' / ' + LIG_NAME) && loaded.status.includes('个顶点') && loaded.state === 'ok',
    loaded.status.slice(0, 70));
  check('server import: loading hides the welcome overlay and shows the gizmo bar', loaded.ready === true && loaded.welcomeHidden === true && loaded.gizmoHidden === false, JSON.stringify({ welcomeHidden: loaded.welcomeHidden, gizmoHidden: loaded.gizmoHidden }));
  check('server import: labels follow the names and the button is usable again', loaded.partReceptor === '受体 ' + REC_NAME && loaded.buttonDisabled === false, loaded.partReceptor);
  check('server import: loading switches to the fit tab and renders model info in the import tab', loaded.panel === 'fit' && loaded.activeTab === 'fit' && loaded.modelInfo.includes('ASM1') && loaded.modelInfo.includes(REC_NAME) && loaded.modelInfo.includes(LIG_NAME) && loaded.modelInfo.includes('顶点'), JSON.stringify({ panel: loaded.panel, active: loaded.activeTab, info: loaded.modelInfo }).slice(0, 260));
  await page.evaluate(() => { document.querySelector('#tabs [data-tab="import"]').click(); });
  await new Promise((r) => setTimeout(r, 80));
  const importTab = await page.evaluate(() => ({ activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '', saveVisible: !!document.getElementById('b-blob-save').offsetParent }));
  check('server import: the import tab holds the save action after loading', importTab.activeTab === 'import' && importTab.saveVisible, JSON.stringify(importTab));

  const save = await page.evaluate(() => {
    const row = document.getElementById('blob-save'), hint = document.getElementById('blob-save-hint'), button = document.getElementById('b-blob-save');
    return { hidden: row.hidden, label: button.textContent.trim(), hint: hint.hidden ? '' : hint.textContent, url: button.dataset.url || '', filename: button.dataset.filename || '' };
  });
  check('server import: the prepared bundle can be saved', !save.hidden && save.label === '保存模型数据 (.blob)' && save.filename === 'model-data-' + REC_NAME + '.blob' && save.hint.startsWith(save.filename) && /KB|MB/.test(save.hint) && save.url.startsWith('/api/blob/'), save.hint);
  await page.click('#b-blob-save');
  const saved = await waitFiles(new RegExp('^model-data-' + REC_NAME + '\\.blob$'), 1);
  const savedMeta = readBundleMeta(path.join(dl, saved[0]));
  check('server import: the saved file is the prepared bundle', savedMeta.receptor.name === REC_NAME && savedMeta.ligands[0].name === LIG_NAME, savedMeta.format + ' ' + savedMeta.receptor.name + ' / ' + savedMeta.ligands[0].name);
  fs.renameSync(path.join(dl, saved[0]), path.join(dl, 'single.blob'));
  check('server import: no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));

  // ---- prepare failure keeps the current model ---------------------------------------
  mock.setFailPrepare(true);
  const errors2 = [];
  const page2 = await open(browser, mock.url, errors2);
  // load a model through the API first (the server-mode page has no .blob button) so we can
  // verify that a failed prepare leaves the previously loaded model in place.
  await page2.evaluate(async (b64) => { await window.__asm.loadBundle(b64); }, fs.readFileSync(singleBlob).toString('base64'));
  await page2.waitForFunction(() => window.__asm.ready === true && document.getElementById('welcome').hidden === true, { timeout: 30000 });
  const before = await page2.evaluate(() => ({ receptor: window.__asm.model.receptor.name, ligand: window.__asm.model.ligands[0].name, panel: window.__asm.state.session.panel, activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '' }));
  check('prepare failure setup: API load switches to fit, then the user returns to the import form', before.panel === 'fit' && before.activeTab === 'fit', JSON.stringify({ panel: before.panel, active: before.activeTab }));
  await page2.evaluate(() => { document.querySelector('#tabs [data-tab="import"]').click(); });
  await new Promise((r) => setTimeout(r, 80));
  await (await page2.$('#f-rec-model')).uploadFile(recFile);
  await (await page2.$(ligFileSel)).uploadFile(ligFile);
  await typeNames(page2, 'FailRec', 'FailLig');
  await page2.click('#b-server-prepare');
  await page2.waitForFunction(() => document.getElementById('server-status').textContent.includes('预处理失败'), { timeout: 120000 });
  const failedState = await page2.evaluate(() => ({
    status: document.getElementById('server-status').textContent,
    state: document.getElementById('server-status').dataset.s,
    receptor: window.__asm.model.receptor.name,
    ligand: window.__asm.model.ligands[0].name,
    ready: window.__asm.ready,
    welcomeHidden: document.getElementById('welcome').hidden,
    message: document.getElementById('st-msg').textContent,
    buttonDisabled: document.getElementById('b-server-prepare').disabled,
    saveHidden: document.getElementById('blob-save').hidden,
    hintHidden: document.getElementById('blob-save-hint').hidden,
  }));
  check('prepare failure: error text in the status line (red)', failedState.status.includes('预处理失败') && failedState.state === 'err', failedState.status.slice(0, 60));
  check('prepare failure: previous model stays loaded and the welcome stays hidden',
    failedState.receptor === before.receptor && failedState.ligand === before.ligand && failedState.ready === true && failedState.welcomeHidden === true,
    failedState.receptor + ' / ' + failedState.ligand);
  check('prepare failure: flash message and button re-enabled', failedState.message.includes('预处理失败') && failedState.buttonDisabled === false, failedState.message.slice(0, 60));
  check('prepare failure: no stale save button', failedState.saveHidden && failedState.hintHidden);
  check('prepare failure: no console errors', errors2.length === 0, errors2.slice(0, 3).join(' | '));

  // ---- alignment not found adds the extra hint line ----------------------------------
  mock.setFailPrepare(false);
  mock.setAlignmentFound(false);
  const errors3 = [];
  const page3 = await open(browser, mock.url, errors3);
  await (await page3.$('#f-rec-model')).uploadFile(recFile);
  await (await page3.$(ligFileSel)).uploadFile(ligFile);
  await typeNames(page3, 'NoCopyRec', 'NoCopyLig');
  await page3.click('#b-server-prepare');
  await page3.waitForFunction(() => document.getElementById('server-status').textContent.includes('已载入'), { timeout: 120000 });
  const noCopy = await page3.evaluate(() => ({
    status: document.getElementById('server-status').textContent,
    receptor: window.__asm.model.receptor.name,
    welcomeHidden: document.getElementById('welcome').hidden,
    saveHint: document.getElementById('blob-save-hint').textContent,
    saveHidden: document.getElementById('blob-save').hidden,
  }));
  check('alignment not found: extra hint line in the status and welcome hidden',
    noCopy.status.includes('没有找到NoCopyLig的拷贝') && noCopy.status.includes('配体位姿') && noCopy.receptor === 'NoCopyRec' && noCopy.welcomeHidden === true,
    noCopy.status.slice(-40));
  check('alignment not found: its own bundle can be saved', !noCopy.saveHidden && noCopy.saveHint.startsWith('model-data-NoCopyRec.blob'), noCopy.saveHint);
  check('alignment not found: no console errors', errors3.length === 0, errors3.slice(0, 3).join(' | '));

  // ---- two ligand rows against a bundle with several ligands --------------------------
  if (multiBlob) {
    mock2 = await startMockServer({ port: 0, htmlPath: html, blobPath: multiBlob });
    const errors4 = [];
    const page4 = await open(browser, mock2.url, errors4);
    const rowState = () => page4.evaluate(() => ({
      rows: document.querySelectorAll('#lig-rows .lig-form').length,
      del: Array.from(document.querySelectorAll('#lig-rows .b-del-lig')).map((b) => b.hidden),
      labels: Array.from(document.querySelectorAll('#lig-rows .lig-form .row:first-child label')).map((l) => l.textContent),
    }));
    const r0 = await rowState();
    await page4.click('#b-add-lig');
    const r1 = await rowState();
    check('two ligand rows: add button creates a second row with a delete button', r0.rows === 1 && r0.del.join() === 'true' && r1.rows === 2 && r1.del.join() === 'false,false' && r1.labels.join() === '配体 1 模型,配体 2 模型', r1.labels.join(' / '));
    const rows = await page4.$$('#lig-rows .lig-form');
    await (await page4.$('#f-rec-model')).uploadFile(recFile);
    await page4.$eval('#in-rec-name', (el) => { el.value = 'MultiRec'; });
    await (await rows[0].$('.f-lig-model')).uploadFile(ligFile);
    await (await rows[1].$('.f-lig-model')).uploadFile(lig2File);
    await rows[0].$eval('.in-lig-name', (el) => { el.value = 'MultiA'; });
    await rows[0].$eval('.in-lig-role', (el) => { el.value = '药物'; });
    await rows[1].$eval('.in-lig-name', (el) => { el.value = 'MultiB'; });
    await rows[1].$eval('.in-lig-role', (el) => { el.value = '辅因子'; });
    await page4.click('#b-server-prepare');
    await page4.waitForFunction(() => document.getElementById('server-status').textContent.includes('已载入'), { timeout: 120000 });
    const two = await page4.evaluate(() => ({
      names: window.__asm.model.ligands.map((l) => l.name),
      roles: window.__asm.model.ligands.map((l) => l.role),
      status: document.getElementById('server-status').textContent,
      welcomeHidden: document.getElementById('welcome').hidden,
      rows: document.querySelectorAll('#lig-list .lig-row').length,
      panel: window.__asm.state.session.panel,
      activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '',
      modelInfo: document.getElementById('import-model-info').textContent,
    }));
    const sent = mock2.lastPrepare();
    check('two ligand rows: both ligands are loaded with their names and roles',
      two.names.join() === 'MultiA,MultiB' && two.roles.join() === '药物,辅因子' && two.rows === 2 && two.status.includes('MultiA') && two.status.includes('MultiB') && two.welcomeHidden === true && two.panel === 'fit' && two.activeTab === 'fit' && two.modelInfo.includes('MultiA') && two.modelInfo.includes('MultiB'),
      two.names.join('/') + ' ' + two.roles.join('/') + ' | ' + two.panel + '/' + two.activeTab);
    check('two ligand rows: the request lists both ligands', sent && sent.ligands.length === 2 && sent.ligands[0].name === 'MultiA' && sent.ligands[1].role === '辅因子' && typeof sent.ligands[0].file === 'string', JSON.stringify(sent && sent.ligands.map((l) => [l.name, l.role])));
    await page4.evaluate(() => { document.querySelector('#tabs [data-tab="import"]').click(); });
    await new Promise((r) => setTimeout(r, 80));
    const save2 = await page4.evaluate(() => ({ hidden: document.getElementById('blob-save').hidden, hint: document.getElementById('blob-save-hint').textContent, activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '', visible: !!document.getElementById('b-blob-save').offsetParent }));
    check('two ligand rows: the bundle can be saved from the import tab', !save2.hidden && save2.hint.startsWith('model-data-MultiRec.blob') && save2.activeTab === 'import' && save2.visible, save2.hint);
    await page4.click('#b-blob-save');
    const saved2 = await waitFiles(/^model-data-MultiRec\.blob$/, 1);
    const meta2 = readBundleMeta(path.join(dl, saved2[0]));
    check('two ligand rows: the saved bundle holds both ligands', meta2.receptor.name === 'MultiRec' && meta2.ligands.map((l) => l.name).join() === 'MultiA,MultiB', meta2.ligands.map((l) => l.name).join('/'));
    fs.renameSync(path.join(dl, saved2[0]), path.join(dl, 'multi.blob'));
    await page4.evaluate(() => { document.querySelector('#tabs [data-tab="import"]').click(); });
    await new Promise((r) => setTimeout(r, 80));
    await (await rows[1].$('.b-del-lig')).click();
    const r2 = await rowState();
    check('two ligand rows: deleting a row leaves one', r2.rows === 1 && r2.del.join() === 'true' && r2.labels.join() === '配体模型', r2.labels.join(' / '));
    check('two ligand rows: no console errors', errors4.length === 0, errors4.slice(0, 3).join(' | '));
  } else console.log('skip  two-ligand form (no multi-ligand bundle given)');
} catch (err) {
  failed++;
  console.log('FAIL  test run aborted: ' + (err && err.stack ? err.stack : err));
} finally {
  if (browser) await browser.close();
  if (mock) await mock.close();
  if (mock2) await mock2.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(dl, { recursive: true, force: true });
}
console.log(failed ? failed + ' check(s) failed' : 'all checks passed');
process.exit(failed ? 1 : 0);

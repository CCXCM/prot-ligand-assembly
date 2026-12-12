// End-to-end test for the server-mode import form.
//
//   node tools/e2e-server.mjs [path/to/assembly-viewer.html] [path/to/model-data.blob] [path/to/multiligand.blob]
//
// Starts tools/mock-server.mjs on a free port, drives the server import form in headless Chromium,
// then checks the failure path (the mock is told to fail /api/prepare) leaves the previous model loaded.
// With a third file (a bundle with several ligands) a second mock serves a two-row form.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { startMockServer } from './mock-server.mjs';

const html = path.resolve(process.argv[2] || 'assembly-viewer.html');
const blob = path.resolve(process.argv[3] || 'out/model-data.blob');
const multiBlob = process.argv[4] ? path.resolve(process.argv[4]) : null;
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

async function chooseFiles(page) {
  await (await page.$('#f-rec-model')).uploadFile(recFile);
  await (await page.$('#f-lig-model')).uploadFile(ligFile);
}
async function typeNames(page, receptor, ligand) {
  await page.evaluate((r, l) => {
    document.getElementById('in-rec-name').value = r;
    document.getElementById('in-lig-name').value = l;
  }, receptor, ligand);
}
// gzip(ASM1 | uint32 jsonLen | JSON meta | sections) -> meta
function readBundleMeta(file) {
  const raw = zlib.gunzipSync(fs.readFileSync(file));
  if (raw.toString('latin1', 0, 4) !== 'ASM1') throw new Error('not an ASM1 bundle');
  const jsonLen = raw.readUInt32LE(4);
  return JSON.parse(raw.subarray(8, 8 + jsonLen).toString());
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
  await page.waitForFunction('window.__asm && window.__asm.ready === true', { timeout: 120000 });
  return page;
}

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
    return {
      flag: window.__ASM_SERVER__ === true,
      blockHidden: block.hidden,
      visible: !!form.offsetParent,
      heading: document.querySelector('.server-head').textContent.trim(),
      blobHidden: document.getElementById('b-blob').hidden,
      blobGroupHidden: document.getElementById('blob-import').hidden,
      required: document.getElementById('f-rec-model').required && document.getElementById('f-lig-model').required,
      rows: document.querySelectorAll('#lig-rows .lig-form').length,
      placeholder: document.getElementById('in-rec-name').placeholder,
      units: Array.from(document.querySelectorAll('#s-units option')).map((o) => o.value + ':' + o.textContent).join(','),
      button: document.getElementById('b-server-prepare').textContent.trim(),
    };
  });
  check('server mode: form visible below the model heading', ui.flag && !ui.blockHidden && ui.visible && ui.heading.includes('导入受体 / 配体模型'), ui.heading);
  check('server mode: .blob button in the DOM but hidden', ui.blobHidden && ui.blobGroupHidden);
  check('server mode: one ligand row, fields and units', ui.rows === 1 && ui.required && ui.placeholder === '默认取文件名' && ui.units === 'auto:自动,angstrom:Å,mm:mm' && ui.button === '生成并载入', ui.units + ' / ' + ui.button);

  await page.click('#b-server-prepare');
  await page.waitForFunction(() => document.getElementById('server-status').textContent.includes('请选择受体模型和每个配体的模型文件'), { timeout: 5000 });
  check('missing files: status line asks for the files', true);

  await chooseFiles(page);
  await typeNames(page, REC_NAME, LIG_NAME);
  await page.select('#s-units', 'angstrom');
  await page.click('#b-server-prepare');
  await page.waitForFunction(() => document.getElementById('server-status').textContent.includes('已载入'), { timeout: 120000 });
  const loaded = await page.evaluate(() => ({
    status: document.getElementById('server-status').textContent,
    state: document.getElementById('server-status').dataset.s,
    receptor: window.__asm.META.receptor.name,
    ligand: window.__asm.META.ligand.name,
    n: window.__asm.LIGS.length,
    ready: window.__asm.ready,
    partReceptor: document.getElementById('part-rec').textContent,
    buttonDisabled: document.getElementById('b-server-prepare').disabled,
  }));
  const posted = mock.lastPrepare();
  check('server import: names typed into the form are in the bundle', loaded.receptor === REC_NAME && loaded.ligand === LIG_NAME && loaded.n === 1, loaded.receptor + ' / ' + loaded.ligand);
  check('server import: the request carries a one-entry ligand list', posted && Array.isArray(posted.ligands) && posted.ligands.length === 1 && posted.ligands[0].name === LIG_NAME && posted.units === 'angstrom' && !('licorice' in posted.ligands[0]), JSON.stringify(posted && posted.ligands));
  check('server import: status line reports the loaded model',
    loaded.status.includes('已载入：' + REC_NAME + ' / ' + LIG_NAME) && loaded.status.includes('个顶点') && loaded.state === 'ok',
    loaded.status.slice(0, 70));
  check('server import: labels follow the names and the button is usable again', loaded.partReceptor === '受体 ' + REC_NAME && loaded.buttonDisabled === false, loaded.partReceptor);

  const save = await page.evaluate(() => {
    const row = document.getElementById('blob-save'), hint = document.getElementById('blob-save-hint'), button = document.getElementById('b-blob-save');
    return { hidden: row.hidden, label: button.textContent.trim(), hint: hint.hidden ? '' : hint.textContent, url: button.dataset.url || '', filename: button.dataset.filename || '' };
  });
  check('server import: the prepared bundle can be saved', !save.hidden && save.label === '保存模型数据 (.blob)' && save.filename === 'model-data-' + REC_NAME + '.blob' && save.hint.startsWith(save.filename) && /KB|MB/.test(save.hint) && save.url.startsWith('/api/blob/'), save.hint);
  await page.click('#b-blob-save');
  const saved = await waitFiles(new RegExp('^model-data-' + REC_NAME + '\\.blob$'), 1);
  const savedMeta = readBundleMeta(path.join(dl, saved[0]));
  check('server import: the saved file is the prepared bundle', savedMeta.format === 'asm1' && savedMeta.receptor.name === REC_NAME && savedMeta.ligand.name === LIG_NAME, savedMeta.receptor.name + ' / ' + savedMeta.ligand.name);
  fs.renameSync(path.join(dl, saved[0]), path.join(dl, 'single.blob'));
  check('server import: no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));

  // ---- prepare failure keeps the current model ---------------------------------------
  mock.setFailPrepare(true);
  const errors2 = [];
  const page2 = await open(browser, mock.url, errors2);
  const before = await page2.evaluate(() => ({ receptor: window.__asm.META.receptor.name, ligand: window.__asm.META.ligand.name }));
  await chooseFiles(page2);
  await typeNames(page2, 'FailRec', 'FailLig');
  await page2.click('#b-server-prepare');
  await page2.waitForFunction(() => document.getElementById('server-status').textContent.includes('预处理失败'), { timeout: 120000 });
  const failedState = await page2.evaluate(() => ({
    status: document.getElementById('server-status').textContent,
    state: document.getElementById('server-status').dataset.s,
    receptor: window.__asm.META.receptor.name,
    ligand: window.__asm.META.ligand.name,
    ready: window.__asm.ready,
    message: document.getElementById('st-msg').textContent,
    buttonDisabled: document.getElementById('b-server-prepare').disabled,
    saveHidden: document.getElementById('blob-save').hidden,
    hintHidden: document.getElementById('blob-save-hint').hidden,
  }));
  check('prepare failure: error text in the status line (red)', failedState.status.includes('预处理失败') && failedState.state === 'err', failedState.status.slice(0, 60));
  check('prepare failure: previous model stays loaded',
    failedState.receptor === before.receptor && failedState.ligand === before.ligand && failedState.ready === true,
    failedState.receptor + ' / ' + failedState.ligand);
  check('prepare failure: flash message and button re-enabled', failedState.message.includes('预处理失败') && failedState.buttonDisabled === false, failedState.message.slice(0, 60));
  check('prepare failure: no stale save button', failedState.saveHidden && failedState.hintHidden);
  check('prepare failure: no console errors', errors2.length === 0, errors2.slice(0, 3).join(' | '));

  // ---- alignment not found adds the extra hint line ----------------------------------
  mock.setFailPrepare(false);
  mock.setAlignmentFound(false);
  const errors3 = [];
  const page3 = await open(browser, mock.url, errors3);
  await chooseFiles(page3);
  await typeNames(page3, 'NoCopyRec', 'NoCopyLig');
  await page3.click('#b-server-prepare');
  await page3.waitForFunction(() => document.getElementById('server-status').textContent.includes('已载入'), { timeout: 120000 });
  const noCopy = await page3.evaluate(() => ({
    status: document.getElementById('server-status').textContent,
    receptor: window.__asm.META.receptor.name,
    saveHint: document.getElementById('blob-save-hint').textContent,
    saveHidden: document.getElementById('blob-save').hidden,
  }));
  check('alignment not found: extra hint line in the status',
    noCopy.status.includes('没有找到NoCopyLig的拷贝') && noCopy.status.includes('配体位姿') && noCopy.receptor === 'NoCopyRec',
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
      names: window.__asm.LIGS.map((L) => L.meta.name), roles: window.__asm.LIGS.map((L) => L.meta.role),
      status: document.getElementById('server-status').textContent,
      rows: document.querySelectorAll('#lig-list .lig-row').length,
    }));
    const sent = mock2.lastPrepare();
    check('two ligand rows: both ligands are loaded with their names and roles',
      two.names.join() === 'MultiA,MultiB' && two.roles.join() === '药物,辅因子' && two.rows === 2 && two.status.includes('MultiA') && two.status.includes('MultiB'),
      two.names.join('/') + ' ' + two.roles.join('/'));
    check('two ligand rows: the request lists both ligands', sent && sent.ligands.length === 2 && sent.ligands[0].name === 'MultiA' && sent.ligands[1].role === '辅因子' && typeof sent.ligands[0].file === 'string', JSON.stringify(sent && sent.ligands.map((l) => [l.name, l.role])));
    const save2 = await page4.evaluate(() => ({ hidden: document.getElementById('blob-save').hidden, hint: document.getElementById('blob-save-hint').textContent }));
    check('two ligand rows: the bundle can be saved', !save2.hidden && save2.hint.startsWith('model-data-MultiRec.blob'), save2.hint);
    await page4.click('#b-blob-save');
    const saved2 = await waitFiles(/^model-data-MultiRec\.blob$/, 1);
    const meta2 = readBundleMeta(path.join(dl, saved2[0]));
    check('two ligand rows: the saved bundle holds both ligands', meta2.receptor.name === 'MultiRec' && (meta2.ligands || []).map((l) => l.name).join() === 'MultiA,MultiB', (meta2.ligands || []).map((l) => l.name).join('/'));
    fs.renameSync(path.join(dl, saved2[0]), path.join(dl, 'multi.blob'));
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
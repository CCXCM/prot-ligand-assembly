// End-to-end test for the server-mode import form.
//
//   node tools/e2e-server.mjs [path/to/assembly-viewer.html] [path/to/model-data.blob]
//
// Starts tools/mock-server.mjs on a free port, drives the server import form in headless Chromium,
// then checks the failure path (the mock is told to fail /api/prepare) leaves the previous model loaded.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMockServer } from './mock-server.mjs';

const html = path.resolve(process.argv[2] || 'assembly-viewer.html');
const blob = path.resolve(process.argv[3] || 'out/model-data.blob');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asm-server-e2e-'));
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : '')); };
const REC_NAME = 'MockRec', LIG_NAME = 'MockLig';
const recFile = path.join(tmp, 'receptor.pdb');
const ligFile = path.join(tmp, 'ligand.sdf');
const licFile = path.join(tmp, 'ligand.vrml');
fs.writeFileSync(recFile, 'HEADER mock receptor\nEND\n');
fs.writeFileSync(ligFile, 'mock ligand\n');
fs.writeFileSync(licFile, '#VRML V2.0 utf8\n');

async function chooseFiles(page) {
  await (await page.$('#f-rec-model')).uploadFile(recFile);
  await (await page.$('#f-lig-model')).uploadFile(ligFile);
  await (await page.$('#f-licorice')).uploadFile(licFile);
}
async function typeNames(page, receptor, ligand) {
  await page.evaluate((r, l) => {
    document.getElementById('in-rec-name').value = r;
    document.getElementById('in-lig-name').value = l;
  }, receptor, ligand);
}
function watchErrors(page, sink) {
  page.on('pageerror', (e) => sink.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') sink.push('console: ' + m.text()); });
}

let mock = null, browser = null;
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

  // ---- happy path -------------------------------------------------------------------
  const errors = [];
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  watchErrors(page, errors);
  await page.goto(mock.url, { waitUntil: 'load' });
  await page.waitForFunction('window.__asm && window.__asm.ready === true', { timeout: 120000 });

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
      placeholder: document.getElementById('in-rec-name').placeholder,
      units: Array.from(document.querySelectorAll('#s-units option')).map((o) => o.value + ':' + o.textContent).join(','),
      button: document.getElementById('b-server-prepare').textContent.trim(),
    };
  });
  check('server mode: form visible below the model heading', ui.flag && !ui.blockHidden && ui.visible && ui.heading.includes('导入受体 / 配体模型'), ui.heading);
  check('server mode: .blob button in the DOM but hidden', ui.blobHidden && ui.blobGroupHidden);
  check('server mode: fields and units', ui.required && ui.placeholder === '默认取文件名' && ui.units === 'auto:自动,angstrom:Å,mm:mm' && ui.button === '生成并载入', ui.units + ' / ' + ui.button);

  await page.click('#b-server-prepare');
  await page.waitForFunction(() => document.getElementById('server-status').textContent.includes('请选择受体和配体模型文件'), { timeout: 5000 });
  check('missing files: status line asks for both files', true);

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
    ready: window.__asm.ready,
    partReceptor: document.getElementById('part-rec').textContent,
    buttonDisabled: document.getElementById('b-server-prepare').disabled,
  }));
  check('server import: names typed into the form are in the bundle', loaded.receptor === REC_NAME && loaded.ligand === LIG_NAME, loaded.receptor + ' / ' + loaded.ligand);
  check('server import: status line reports the loaded model',
    loaded.status.includes('已载入：' + REC_NAME + ' / ' + LIG_NAME) && loaded.status.includes('个顶点') && loaded.state === 'ok',
    loaded.status.slice(0, 70));
  check('server import: labels follow the names and the button is usable again', loaded.partReceptor === '受体 ' + REC_NAME && loaded.buttonDisabled === false, loaded.partReceptor);
  check('server import: no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));

  // ---- prepare failure keeps the current model ---------------------------------------
  mock.setFailPrepare(true);
  const errors2 = [];
  const page2 = await browser.newPage();
  await page2.setViewport({ width: 1440, height: 900 });
  watchErrors(page2, errors2);
  await page2.goto(mock.url, { waitUntil: 'load' });
  await page2.waitForFunction('window.__asm && window.__asm.ready === true', { timeout: 120000 });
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
  }));
  check('prepare failure: error text in the status line (red)', failedState.status.includes('预处理失败') && failedState.state === 'err', failedState.status.slice(0, 60));
  check('prepare failure: previous model stays loaded',
    failedState.receptor === before.receptor && failedState.ligand === before.ligand && failedState.ready === true,
    failedState.receptor + ' / ' + failedState.ligand);
  check('prepare failure: flash message and button re-enabled', failedState.message.includes('预处理失败') && failedState.buttonDisabled === false, failedState.message.slice(0, 60));
  check('prepare failure: no console errors', errors2.length === 0, errors2.slice(0, 3).join(' | '));

  // ---- alignment not found adds the extra hint line ----------------------------------
  mock.setFailPrepare(false);
  mock.setAlignmentFound(false);
  const errors3 = [];
  const page3 = await browser.newPage();
  await page3.setViewport({ width: 1440, height: 900 });
  watchErrors(page3, errors3);
  await page3.goto(mock.url, { waitUntil: 'load' });
  await page3.waitForFunction('window.__asm && window.__asm.ready === true', { timeout: 120000 });
  await chooseFiles(page3);
  await typeNames(page3, 'NoCopyRec', 'NoCopyLig');
  await page3.click('#b-server-prepare');
  await page3.waitForFunction(() => document.getElementById('server-status').textContent.includes('已载入'), { timeout: 120000 });
  const noCopy = await page3.evaluate(() => ({
    status: document.getElementById('server-status').textContent,
    receptor: window.__asm.META.receptor.name,
  }));
  check('alignment not found: extra hint line in the status',
    noCopy.status.includes('没有找到配体拷贝') && noCopy.status.includes('配体位姿') && noCopy.receptor === 'NoCopyRec',
    noCopy.status.slice(-40));
  check('alignment not found: no console errors', errors3.length === 0, errors3.slice(0, 3).join(' | '));
} catch (err) {
  failed++;
  console.log('FAIL  test run aborted: ' + (err && err.stack ? err.stack : err));
} finally {
  if (browser) await browser.close();
  if (mock) await mock.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? failed + ' check(s) failed' : 'all checks passed');
process.exit(failed ? 1 : 0);

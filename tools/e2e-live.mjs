// Live end-to-end check: the real asmfit server and the real viewer, driven through the upload form.
//
//   node tools/e2e-live.mjs [path/to/assembly-viewer.html]
//
// Starts `python3 -m asmfit serve`, uploads receptor and ligand meshes extracted from
// tests/fixtures/6w63-x77.blob, waits for the model to load and checks what the viewer shows.
// Needs python3 with numpy and scipy; takes about a minute (the receptor distance field is the slow part).
import puppeteer from 'puppeteer-core';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = path.resolve(process.argv[2] || path.join(root, 'assembly-viewer.html'));
const port = 8700 + Math.floor(Math.random() * 200);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asm-live-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : '')); };

const extract = `
import sys
import numpy as np
from asmfit.bundle import read_bundle
from asmfit import meshlib as ml
b = read_bundle(open(sys.argv[1], 'rb').read())
for part, out in ((b.meta['receptor'], sys.argv[2]), (b.meta['ligand'], sys.argv[3])):
    lo, hi = np.array(part['bbox'], dtype='float64')
    V = lo + b.sections[part['pos']].astype('float64') * (hi - lo) / 65535.0
    ml.write_stl(out, V, b.sections[part['idx']].astype('int64'))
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
try {
  for (let t = 0; t < 200 && !out.includes('listening'); t++) await sleep(100);
  if (!out.includes('listening')) throw new Error('server did not start: ' + out);
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
  await page.waitForFunction('window.__asm && window.__asm.ready === true', { timeout: 120000 });
  const ui = await page.evaluate(() => ({ form: !document.getElementById('server-import-block').hidden, blob: getComputedStyle(document.getElementById('blob-import')).display }));
  check('server mode shows the upload form and hides the .blob button', ui.form && ui.blob === 'none', JSON.stringify(ui));
  await page.evaluate(() => {
    document.getElementById('in-rec-name').value = '6W63';
    document.getElementById('in-lig-name').value = 'X77';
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
    return { names: [a.META.receptor.name, a.META.ligand.name], found: a.META.alignment.found, verts: [a.REC.n, a.LIG.n],
      minClear: a.stats.minClear, title: document.title, hint: document.body.innerText.includes('没有找到配体拷贝'), status: document.getElementById('server-status').textContent };
  });
  check('names typed into the form reach the model', m.names[0] === '6W63' && m.names[1] === 'X77' && m.title.includes('6W63') && m.title.includes('X77'), m.names.join('/') + ' | ' + m.title);
  check('meshes are the uploaded ones', m.verts[0] === 74153 && m.verts[1] === 2453, m.verts.join('/'));
  check('no ligand copy in the receptor file: ligand kept at file coordinates, viewer says so', m.found === false && m.hint && m.status.includes('没有找到配体拷贝'), 'found=' + m.found);
  check('fit numbers match the embedded model', Math.abs(m.minClear + 0.6793) < 0.01, m.minClear.toFixed(4));
  check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (err) {
  failed++;
  console.log('FAIL  run aborted: ' + (err && err.stack ? err.stack : err));
} finally {
  await browser.close();
  srv.kill('SIGINT');
  await sleep(500);
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? failed + ' check(s) failed' : 'all checks passed');
process.exit(failed ? 1 : 0);
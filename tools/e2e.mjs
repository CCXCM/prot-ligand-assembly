// End-to-end regression test for the model-free single-file viewer (Round-2 UI / window.__asm API).
//
//   node tools/e2e.mjs [path/to/dist/assembly-viewer.html] [MULTI_BLOB]
//
// Drives the model-free viewer in headless Chromium: boots to the welcome/empty state, imports
// tests/fixtures/6w63-x77.blob through the UI file input, checks the numerical regressions, the new
// fragment panel/overlay, gizmo controls (mode/shortcuts/drag/Esc), output table filtering and
// project round-trips, and fails on any console error. With a second argument (a multi-ligand blob,
// e.g. tests/fixtures/multiligand.blob) a second page loads it through the UI and checks the
// multi-ligand behaviour. CHROMIUM=/path/to/chrome overrides the browser binary.
import puppeteer from 'puppeteer-core';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const multiAt = args.indexOf('--multi');
let multiArg = null;
if (multiAt >= 0) { multiArg = args[multiAt + 1] || 'tests/fixtures/multiligand.blob'; args.splice(multiAt, 2); }
else if (args[1]) multiArg = args[1];
const html = path.resolve(args[0] || path.join(root, 'dist', 'assembly-viewer.html'));
const multiBlob = multiArg ? path.resolve(multiArg) : null;
const singleBlob = path.join(root, 'tests/fixtures', '6w63-x77.blob');
const dl = fs.mkdtempSync(path.join(os.tmpdir(), 'asm-e2e-'));
const archive = fs.mkdtempSync(path.join(os.tmpdir(), 'asm-e2e-keep-'));
let archiveSeq = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b, tol) => Math.abs(a - b) <= tol;
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (detail ? '  [' + detail + ']' : '')); };

const browser = await puppeteer.launch({
  executablePath: process.env.CHROMIUM || '/usr/bin/chromium', headless: 'new',
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--allow-file-access-from-files'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const errors = [];
const watch = (pg, sink) => {
  pg.on('pageerror', (e) => sink.push('pageerror: ' + e.message));
  pg.on('console', (m) => { if (m.type() === 'error') sink.push('console: ' + m.text()); });
};
watch(page, errors);
const cdp = await browser.target().createCDPSession();
await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });

const setRange = (id, v, pg = page) => pg.evaluate((id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, id, v);
const setSelect = (id, v, pg = page) => pg.evaluate((id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }, id, v);
const click = (id, pg = page) => pg.evaluate((id) => document.getElementById(id).click(), id);
const clickSel = (sel, pg = page) => pg.evaluate((sel) => document.querySelector(sel).click(), sel);
const setChk = (id, v, pg = page) => pg.evaluate((id, v) => { const el = document.getElementById(id); if (el.checked !== v) el.click(); }, id, v);
const text = (id, pg = page) => pg.evaluate((id) => document.getElementById(id).textContent, id);
const tab = async (name, pg = page) => {
  await pg.evaluate((name) => { const b = document.querySelector('#tabs [data-tab="' + name + '"]'); if (b) b.click(); }, name);
};
const waitBoot = (pg = page) => pg.waitForFunction(() => window.__asm && window.__asm.scene && document.getElementById('welcome'), { timeout: 120000 });
const waitReady = (pg = page) => pg.waitForFunction('window.__asm && window.__asm.ready === true', { timeout: 120000 });
const uploadFixture = async (file, pg = page) => {
  await (await pg.$('#f-blob')).uploadFile(file);
  await waitReady(pg);
};
// centre and size of ligand k from its current geometry
const ligGeo = (k, pg = page) => pg.evaluate((k) => {
  const L = window.__asm.runtime.ligands[k], p = L.geo.attributes.position.array, n = L.n;
  let cx = 0, cy = 0, cz = 0, r2 = 0;
  for (let i = 0; i < n; i++) { cx += p[3 * i]; cy += p[3 * i + 1]; cz += p[3 * i + 2]; }
  cx /= n; cy /= n; cz /= n;
  for (let i = 0; i < n; i++) r2 += (p[3 * i] - cx) ** 2 + (p[3 * i + 1] - cy) ** 2 + (p[3 * i + 2] - cz) ** 2;
  return { centroid: [cx, cy, cz], rms: Math.sqrt(r2 / n) };
}, k);
const snap = (pg = page) => pg.evaluate(() => {
  const a = window.__asm, S = a.state, rt = a.runtime, fit = S.project.fit, st = fit.ligands[0], L = rt.ligands[0];
  const p = L.geo.attributes.position.array, n = L.n, dfit = a.derived.fit;
  let cx = 0, cy = 0, cz = 0, r2 = 0;
  for (let i = 0; i < n; i++) { cx += p[3 * i]; cy += p[3 * i + 1]; cz += p[3 * i + 2]; }
  cx /= n; cy /= n; cz /= n;
  for (let i = 0; i < n; i++) r2 += (p[3 * i] - cx) ** 2 + (p[3 * i + 1] - cy) ** 2 + (p[3 * i + 2] - cz) ** 2;
  return {
    pose: st.pose.t.concat(st.pose.r), centroid: [cx, cy, cz], rms: Math.sqrt(r2 / n),
    minClear: dfit.minClear, contact: dfit.contact, buried: dfit.buried,
    pocket: fit.pocketOffset, ligOff: st.offset, splitOn: S.project.split.enabled,
    holes: S.project.connectors.magnet.holesEnabled, faceDown: S.project.manufacturing.faceDown,
    holeDepth: S.project.connectors.magnet.holeDepth, holeGap: S.project.connectors.magnet.holeGap,
    magnets: S.project.connectors.magnets.length,
    names: [a.model.receptor.name, a.model.ligands[0].name],
    nVerts: [rt.receptor.n, rt.ligands[0].n], nLig: a.model.ligands.length,
  };
});
const outputTable = (pg = page) => pg.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('#dims-body tr[data-id]')).map((tr) => {
    const volText = tr.children[2].textContent || '';
    const m = volText.match(/([0-9.]+)\s*cm/);
    const off = tr.classList.contains('off');
    return { id: tr.dataset.id, off, volume: m ? parseFloat(m[1]) : 0, fit: tr.children[3] ? tr.children[3].textContent.trim() : '' };
  });
  const totalText = document.querySelector('#dims-body tr.total td:nth-child(3)').textContent;
  const tm = totalText.match(/([0-9.]+)\s*cm/);
  const v = document.querySelector('#v-out .v').textContent;
  return {
    rows, ids: rows.map((r) => r.id).join(','),
    total: tm ? parseFloat(tm[1]) : NaN,
    verdictState: document.getElementById('v-out').dataset.s,
    verdictText: v,
    placeholder: document.querySelector('#dims-body .empty') ? document.querySelector('#dims-body .empty').textContent : '',
  };
});
const metaVsExport = (ids, pg = page) => pg.evaluate((ids) => {
  const a = window.__asm;
  const out = {};
  for (const id of ids) {
    const meta = a.derived.outputs.find((o) => o.id === id);
    const tris = a.exportData(id).triangles;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    let vol = 0;
    for (let i = 0; i < tris.length; i += 9) {
      const ax = tris[i], ay = tris[i + 1], az = tris[i + 2], bx = tris[i + 3], by = tris[i + 4], bz = tris[i + 5], cx = tris[i + 6], cy = tris[i + 7], cz = tris[i + 8];
      vol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
      for (const v of [ax, bx, cx]) { if (v < lo[0]) lo[0] = v; if (v > hi[0]) hi[0] = v; }
      for (const v of [ay, by, cy]) { if (v < lo[1]) lo[1] = v; if (v > hi[1]) hi[1] = v; }
      for (const v of [az, bz, cz]) { if (v < lo[2]) lo[2] = v; if (v > hi[2]) hi[2] = v; }
    }
    out[id] = { dims: meta.dims.slice(), expDims: hi.map((h, k) => h - lo[k]), volume: meta.volume, expVol: Math.abs(vol) };
  }
  return out;
}, ids);
const metaDimsOk = (m, tol = 1e-6) => Object.values(m).every((x) => x.dims.every((v, k) => near(v, x.expDims[k], tol)));
const metaVolOk = (m, id, rel) => near(m[id].volume, m[id].expVol, rel * Math.max(1, m[id].expVol));
const waitFragPanel = (predicate, pg = page) => pg.waitForFunction((src) => {
  const panel = document.getElementById('frag-panel');
  if (!panel) return false;
  const sides = panel.querySelectorAll('.frag-side');
  if (sides.length !== 2) return false;
  if (/正在检查碎块/.test(panel.textContent)) return false;
  return Function('panel', 'return (' + src + ')(panel);')(panel);
}, { timeout: 30000 }, predicate);
async function waitFiles(re, count) {
  for (let t = 0; t < 300; t++) {
    const f = fs.readdirSync(dl).filter((x) => re.test(x) && !x.endsWith('.crdownload'));
    if (f.length >= count) { await sleep(250); return f; }
    await sleep(100);
  }
  throw new Error('download timed out: ' + re);
}
// Clear the download dir, run the exporting action, wait for the files and move them to a safe archive.
async function grab(re, count, action) {
  for (const f of fs.readdirSync(dl)) fs.rmSync(path.join(dl, f), { recursive: true, force: true });
  await action();
  const files = await waitFiles(re, count);
  return files.map((f) => {
    const dest = path.join(archive, String(archiveSeq++) + '-' + f);
    fs.renameSync(path.join(dl, f), dest);
    return dest;
  });
}
function readSTL(file) {
  const raw = fs.readFileSync(file), n = raw.readUInt32LE(80), tris = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) { const o = 84 + i * 50 + 12; for (let k = 0; k < 9; k++) tris[i * 9 + k] = raw.readFloatLE(o + k * 4); }
  return tris;
}
// Pairs of non-adjacent triangles that intersect: a normal-offset shell folds over itself in tight
// concavities and slicers report those faces as reversed. A height-field underside cannot produce them.
function selfHits(t) {
  const nT = t.length / 9;
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const key = (i) => Math.round(t[i] * 1e4) + ',' + Math.round(t[i + 1] * 1e4) + ',' + Math.round(t[i + 2] * 1e4);
  const V = [], K = [];
  for (let i = 0; i < nT; i++) {
    const o = 9 * i;
    V.push([[t[o], t[o + 1], t[o + 2]], [t[o + 3], t[o + 4], t[o + 5]], [t[o + 6], t[o + 7], t[o + 8]]]);
    K.push([key(o), key(o + 3), key(o + 6)]);
  }
  const segTri = (P, Q, A, B, C) => {
    const d = sub(Q, P), e1 = sub(B, A), e2 = sub(C, A), h = cross(d, e2), det = dot(e1, h);
    if (Math.abs(det) < 1e-12) return false;
    const f = 1 / det, s = sub(P, A), u = f * dot(s, h);
    if (u < -1e-9 || u > 1 + 1e-9) return false;
    const q = cross(s, e1), v = f * dot(d, q);
    if (v < -1e-9 || u + v > 1 + 1e-9) return false;
    const tt = f * dot(e2, q);
    return tt > 1e-9 && tt < 1 - 1e-9;
  };
  const touch = (A, B) => { for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) if (A[i] === B[j]) return true; return false; };
  const hit = (A, B) => {
    for (let i = 0; i < 3; i++) { const k = (i + 1) % 3; if (segTri(A[i], A[k], B[0], B[1], B[2])) return true; }
    for (let i = 0; i < 3; i++) { const k = (i + 1) % 3; if (segTri(B[i], B[k], A[0], A[1], A[2])) return true; }
    return false;
  };
  const CELL = 2, hash = new Map();
  V.forEach((P, i) => {
    const lo = [0, 1, 2].map((k) => Math.floor(Math.min(...P.map((p) => p[k])) / CELL));
    const hi = [0, 1, 2].map((k) => Math.floor(Math.max(...P.map((p) => p[k])) / CELL));
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
      const k = x + ',' + y + ',' + z, l = hash.get(k);
      if (l) l.push(i); else hash.set(k, [i]);
    }
  });
  const seen = new Set();
  let hits = 0;
  for (const list of hash.values()) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const A = list[i], B = list[j];
    if (A > B) continue;
    const pk = A + ':' + B;
    if (seen.has(pk)) continue;
    seen.add(pk);
    if (touch(K[A], K[B])) continue;
    if (hit(V[A], V[B])) hits++;
  }
  return hits;
}
function analyse(t) {
  const nT = t.length / 9, key = (i) => Math.round(t[i] * 1e4) + ',' + Math.round(t[i + 1] * 1e4) + ',' + Math.round(t[i + 2] * 1e4);
  const edges = new Map();
  let vol = 0, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, inward = 0;
  for (let i = 0; i < t.length; i += 9) {
    const ax = t[i], ay = t[i + 1], az = t[i + 2], bx = t[i + 3], by = t[i + 4], bz = t[i + 5], cx = t[i + 6], cy = t[i + 7], cz = t[i + 8];
    vol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
    x0 = Math.min(x0, ax, bx, cx); x1 = Math.max(x1, ax, bx, cx); y0 = Math.min(y0, ay, by, cy); y1 = Math.max(y1, ay, by, cy); z0 = Math.min(z0, az, bz, cz);
    const k = [key(i), key(i + 3), key(i + 6)];
    for (let e = 0; e < 3; e++) { const p = k[e], q = k[(e + 1) % 3], u = p < q ? p + '>' + q : q + '>' + p; edges.set(u, (edges.get(u) || 0) + 1); }
    if (az < 1e-3 && bz < 1e-3 && cz < 1e-3) {
      const nz = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      if (nz > 0) inward += nz / 2;
    }
  }
  let open = 0;
  for (const c of edges.values()) if (c % 2) open++;
  return { nT, vol, open, z0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, inward };
}
const components = (t) => {
  const nT = t.length / 9, key = (i) => Math.round(t[i] * 1e4) + ',' + Math.round(t[i + 1] * 1e4) + ',' + Math.round(t[i + 2] * 1e4);
  const parent = new Int32Array(nT);
  for (let i = 0; i < nT; i++) parent[i] = i;
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const first = new Map(), vol = new Map();
  for (let i = 0; i < nT; i++) {
    const k = [key(9 * i), key(9 * i + 3), key(9 * i + 6)];
    for (let e = 0; e < 3; e++) {
      const p = k[e], q = k[(e + 1) % 3], u = p < q ? p + '>' + q : q + '>' + p, f = first.get(u);
      if (f === undefined) first.set(u, i); else { const a = find(i), b = find(f); if (a !== b) parent[a] = b; }
    }
  }
  for (let i = 0; i < nT; i++) {
    const o = 9 * i, v = (t[o] * (t[o + 4] * t[o + 8] - t[o + 5] * t[o + 7]) + t[o + 1] * (t[o + 5] * t[o + 6] - t[o + 3] * t[o + 8]) + t[o + 2] * (t[o + 3] * t[o + 7] - t[o + 4] * t[o + 6])) / 6;
    const r = find(i);
    vol.set(r, (vol.get(r) || 0) + v);
  }
  return [...vol.values()].filter((v) => v >= 1e-3).sort((a, b) => b - a);
};
function makeTriStlBytes() {
  const buf = Buffer.alloc(84 + 50);
  buf.writeUInt32LE(1, 80);
  const vals = [0, 0, 0, 2, 0, 0, 0, 2, 0];
  for (let i = 0; i < 9; i++) buf.writeFloatLE(vals[i], 84 + 12 + i * 4);
  return buf;
}
const findPlanePoint = (pg = page) => pg.evaluate(() => {
  const a = window.__asm, rt = a.runtime, plane = a.splitPlane();
  const n = plane.normal, d = plane.d, c = rt.ligands[0].c;
  const l = Math.hypot(n.x, n.y), t1 = { x: n.y / l, y: -n.x / l, z: 0 };
  const t2 = { x: n.y * t1.z - n.z * t1.y, y: n.z * t1.x - n.x * t1.z, z: n.x * t1.y - n.y * t1.x };
  const k = d - (c.x * n.x + c.y * n.y + c.z * n.z), base = { x: c.x + n.x * k, y: c.y + n.y * k, z: c.z + n.z * k };
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 20000; i++) {
    const u = (rnd() - 0.5) * 80, v = (rnd() - 0.5) * 80;
    const p = { x: base.x + t1.x * u + t2.x * v, y: base.y + t1.y * u + t2.y * v, z: base.z + t1.z * u + t2.z * v };
    if (rt.receptor.sdf.at(p.x, p.y, p.z) < -7 && Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z) > 12) return [p.x, p.y, p.z];
  }
  return null;
});

// Gizmo drag helpers: find the screen positions of the handle start and an offset target using the
// scene debug helpers exposed on window.__asm.scene (gizmo.handleWorldPoint / screenPoint / pickHandle).
const gizmoTranslatePoints = (handle, deltaAngstrom, pg = page) => pg.evaluate((handle, deltaAngstrom) => {
  const a = window.__asm, sc = a.scene, gz = sc.gizmo;
  gz.updateScale(sc.ctx.camera, sc.ctx.renderer.domElement);
  const axis = gz.axisVector(handle);
  const startWorld = gz.handleWorldPoint(handle, 'translate');
  const endWorld = startWorld.clone().addScaledVector(axis, deltaAngstrom);
  const start = gz.screenPoint(startWorld), end = gz.screenPoint(endWorld);
  const ray = sc.pickRay(start.x, start.y);
  return { start, end, pick: gz.pickHandle(ray.origin, ray.direction), pivot: gz.pivotWorld.toArray() };
}, handle, deltaAngstrom);
const gizmoRotatePoints = (handle, angleDeg, pg = page) => pg.evaluate((handle, angleDeg) => {
  const a = window.__asm, sc = a.scene, gz = sc.gizmo;
  gz.updateScale(sc.ctx.camera, sc.ctx.renderer.domElement);
  const axis = gz.axisVector(handle);
  const pivot = gz.pivotWorld.clone();
  const startWorld = gz.handleWorldPoint(handle, 'rotate');
  const endWorld = startWorld.clone().sub(pivot).applyAxisAngle(axis, angleDeg * Math.PI / 180).add(pivot);
  const start = gz.screenPoint(startWorld), end = gz.screenPoint(endWorld);
  const ray = sc.pickRay(start.x, start.y);
  return { start, end, pick: gz.pickHandle(ray.origin, ray.direction), pivot: pivot.toArray() };
}, handle, angleDeg);
const dragPoints = async (start, end, { shift = false, cancel = false, pg = page } = {}) => {
  if (shift) await pg.keyboard.down('Shift');
  await pg.mouse.move(start.x, start.y);
  await pg.mouse.down();
  await pg.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, { steps: 4 });
  await pg.mouse.move(end.x, end.y, { steps: 6 });
  await sleep(80);
  if (cancel) {
    await pg.keyboard.press('Escape');
    await sleep(80);
  }
  await pg.mouse.up();
  if (shift) await pg.keyboard.up('Shift');
  await sleep(80);
};

try {
  await page.goto('file://' + html, { waitUntil: 'load' });
  await waitBoot();

  // ---- model-free boot: welcome overlay, empty state, moved project buttons ----------------
  const boot = await page.evaluate(() => {
    const a = window.__asm;
    const w = document.getElementById('welcome');
    const topbar = document.querySelector('.topbar');
    const left = document.querySelector('.panel.left');
    const importTab = document.querySelector('.tab[data-tab="import"]');
    const outTab = document.querySelector('.tab[data-tab="output"]');
    const extGroup = Array.from(importTab.querySelectorAll('.group')).find((g) => (g.querySelector('h3') || {}).textContent && g.querySelector('h3').textContent.includes('外部部件'));
    return {
      ready: a.ready, hasModel: !!a.model, hasScene: !!a.scene, hasEnsure: typeof a.ensureFragments === 'function',
      welcomeExists: !!w, welcomeHidden: w ? w.hidden : null, welcomeDisplay: w ? getComputedStyle(w).display : '',
      welcomeBtn: document.getElementById('b-welcome-import') ? document.getElementById('b-welcome-import').textContent.trim() : '',
      welcomeText: document.querySelector('.welcome-text') ? document.querySelector('.welcome-text').textContent.trim() : '',
      serverHintHidden: document.getElementById('welcome-server-hint') ? document.getElementById('welcome-server-hint').hidden : null,
      fatalHidden: document.getElementById('fatal').hidden,
      gizmoHidden: document.getElementById('gizmo-bar').hidden,
      asmData: document.getElementById('asm-data'),
      tabs: Array.from(document.querySelectorAll('#tabs button')).map((b) => b.dataset.tab).join(','),
      activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '',
      activeTabBtn: document.querySelector('#tabs button.on') ? document.querySelector('#tabs button.on').dataset.tab : '',
      panel: a.state.session.panel,
      topbarConfig: [!document.querySelector('.topbar #b-config'), !document.querySelector('.topbar #b-config-in'), !document.querySelector('.topbar #f-config')].join(),
      importConfig: !!(importTab && importTab.querySelector('#b-config') && importTab.querySelector('#b-config-in') && importTab.querySelector('#f-config')),
      importBlob: !!(importTab && importTab.querySelector('#b-blob') && importTab.querySelector('#f-blob')),
      importExt: !!(importTab && importTab.querySelector('#b-import') && importTab.querySelector('#f-import') && importTab.querySelector('#import-list')),
      importDrop: importTab && importTab.querySelector('.import-drop') ? importTab.querySelector('.import-drop').textContent : '',
      importGroups: Array.from(importTab.querySelectorAll('.group h3')).map((h) => h.textContent).join('|'),
      leftGroups: Array.from(left.querySelectorAll('.group h3')).map((h) => h.textContent).join('|'),
      leftImportIds: !!(left.querySelector('#b-blob') || left.querySelector('#f-blob') || left.querySelector('#b-config') || left.querySelector('#b-import') || left.querySelector('#f-import')),
      removedIds: ['c-color', 'c-wire', 'h-frag'].filter((id) => document.getElementById(id)),
      extHeading: extGroup ? extGroup.querySelector('h3').textContent : '',
      extDesc: extGroup && extGroup.querySelector('.desc') ? extGroup.querySelector('.desc').textContent : '',
      modelInfo: document.getElementById('import-model-info') ? document.getElementById('import-model-info').textContent : '',
      outText: outTab ? outTab.textContent : '',
      magBtnLabel: document.getElementById('b-mag-export').textContent.trim(),
      hasFragPanel: !!document.getElementById('frag-panel'),
      hasFragColor: !!document.getElementById('c-fragcolor'),
      hasOldFragHint: !!document.getElementById('h-frag'),
      hasGizmoBar: !!document.getElementById('gizmo-bar'),
      hasGizmoControls: ['b-gizmo-move', 'b-gizmo-rotate', 'gizmo-step', 'gizmo-target', 'c-gizmo'].every((id) => !!document.getElementById(id)),
      hudHelp: document.getElementById('hud-help').textContent,
      stRecDisabled: document.getElementById('b-stl-rec').disabled,
      stAllDisabled: ['b-stl-a', 'b-stl-b', 'b-stand', 'b-post-base', 'b-mag-export'].every((id) => document.getElementById(id).disabled),
      ligButtons: document.querySelectorAll('#lig-export button').length,
      dimsPlaceholder: document.querySelector('#dims-body .empty') ? document.querySelector('#dims-body .empty').textContent : '',
      verdictStates: Array.from(document.querySelectorAll('.verdict')).map((v) => v.dataset.s).join(','),
      outVerdict: document.querySelector('#v-out .v').textContent,
    };
  });
  check('model-free viewer boots with window.__asm but no model', boot.ready === false && boot.hasModel === false && boot.hasScene && boot.hasEnsure, JSON.stringify({ ready: boot.ready, model: boot.hasModel }));
  check('welcome overlay is visible with the blob import action before a model is loaded', boot.welcomeExists && boot.welcomeHidden === false && boot.welcomeDisplay !== 'none' && boot.welcomeBtn.includes('导入模型数据') && boot.serverHintHidden === true, boot.welcomeBtn + ' display=' + boot.welcomeDisplay);
  check('viewer has no embedded model data script and no fatal error', boot.asmData === null && boot.fatalHidden === true, 'asm-data=' + (boot.asmData === null ? 'absent' : 'present'));
  check('gizmo bar is hidden and HUD lists W/E/Shift/Esc shortcuts', boot.gizmoHidden === true && boot.hasGizmoBar && boot.hasGizmoControls && /W/.test(boot.hudHelp) && /E/.test(boot.hudHelp) && /Shift/.test(boot.hudHelp) && /Esc/.test(boot.hudHelp), boot.hudHelp.replace(/\s+/g, ' ').trim());
  check('imports moved to the right 导入 tab; left panel keeps only part tree and display groups', boot.tabs === 'import,fit,split,connectors,stand,output' && boot.activeTab === 'import' && boot.activeTabBtn === 'import' && boot.panel === 'import' && boot.topbarConfig === 'true,true,true' && boot.importConfig && boot.importBlob && boot.importExt && !boot.leftImportIds && boot.leftGroups === '部件树|显示', JSON.stringify({ tabs: boot.tabs, active: boot.activeTab, left: boot.leftGroups, panel: boot.panel }));
  check('import tab groups model/project/external with drag hint and concise copy; old view ids removed', /模型/.test(boot.importGroups) && /工程/.test(boot.importGroups) && /外部部件/.test(boot.importGroups) && /\.blob/.test(boot.importDrop) && /\.json/.test(boot.importDrop) && /STL/.test(boot.importDrop) && boot.extHeading.includes('外部部件') && boot.extHeading.includes('仅预览') && boot.welcomeText.length < 40 && boot.modelInfo === '' && boot.removedIds.length === 0, boot.importGroups + ' | ' + boot.importDrop + ' | removed=' + boot.removedIds.join(','));
  check('new UI elements exist (fragment panel/color, gizmo, output subgroups)', boot.hasFragPanel && boot.hasFragColor && !boot.hasOldFragHint && /受体与拆分半件/.test(boot.outText) && /配体/.test(boot.outText) && /支架与底座/.test(boot.outText) && /数据清单/.test(boot.outText) && boot.magBtnLabel.includes('磁铁位点'), boot.magBtnLabel);
  check('empty state disables export buttons and shows output placeholder', boot.stRecDisabled && boot.stAllDisabled && boot.ligButtons === 0 && boot.dimsPlaceholder.includes('载入模型后显示输出部件') && boot.verdictStates === 'idle,idle,idle' && boot.outVerdict === '—', boot.dimsPlaceholder + ' | ' + boot.outVerdict);
  await click('b-config');
  await sleep(120);
  const emptyMsg = await text('st-msg');
  check('exporting the project before loading a model flashes a Chinese hint', emptyMsg.includes('还没有载入模型'), emptyMsg);

  // ---- import the single-ligand fixture through the file input ----------------------------
  await uploadFixture(singleBlob);
  const afterLoad = await page.evaluate(() => {
    const a = window.__asm, w = document.getElementById('welcome');
    return {
      ready: a.ready, names: [a.model.receptor.name, a.model.ligands[0].name],
      welcomeHidden: w.hidden, welcomeDisplay: getComputedStyle(w).display,
      fatalHidden: document.getElementById('fatal').hidden,
      gizmoHidden: document.getElementById('gizmo-bar').hidden,
      gizmoTarget: document.getElementById('gizmo-target').textContent,
      title: document.title,
      partRec: document.getElementById('part-rec').textContent,
      panel: a.state.session.panel,
      activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '',
      activeTabBtn: document.querySelector('#tabs button.on') ? document.querySelector('#tabs button.on').dataset.tab : '',
      modelInfo: document.getElementById('import-model-info').textContent,
      fitTitle: document.getElementById('h-fit-title').textContent,
    };
  });
  check('importing a .blob hides the welcome overlay and shows the loaded model', afterLoad.ready && afterLoad.welcomeHidden === true && afterLoad.welcomeDisplay === 'none' && afterLoad.fatalHidden && afterLoad.names.join('/') === '6W63/X77', JSON.stringify({ welcomeHidden: afterLoad.welcomeHidden, display: afterLoad.welcomeDisplay }));
  check('model identity, part label and gizmo bar appear after loading', afterLoad.title.includes('6W63') && afterLoad.title.includes('X77') && afterLoad.partRec.includes('6W63') && afterLoad.gizmoHidden === false && afterLoad.gizmoTarget.includes('X77'), afterLoad.gizmoTarget + ' | ' + afterLoad.title);
  check('loading switches to the fit tab and renders model info in the import tab', afterLoad.panel === 'fit' && afterLoad.activeTab === 'fit' && afterLoad.activeTabBtn === 'fit' && afterLoad.fitTitle.includes('X77') && afterLoad.modelInfo.includes('ASM1') && afterLoad.modelInfo.includes('6W63') && afterLoad.modelInfo.includes('74153 顶点') && afterLoad.modelInfo.includes('148316 三角') && afterLoad.modelInfo.includes('X77') && afterLoad.modelInfo.includes('2453 顶点') && afterLoad.modelInfo.includes('4902 三角'), JSON.stringify({ panel: afterLoad.panel, active: afterLoad.activeTab, info: afterLoad.modelInfo }).slice(0, 300));

  // ---- fit, as exported by the data pipeline ----------------------------------------------
  await click('b-fit-reset');
  const s0 = await snap();
  check('receptor and ligand come from the bundle', s0.names[0] === '6W63' && s0.names[1] === 'X77' && s0.nVerts[0] === 74153 && s0.nVerts[1] === 2453 && s0.nLig === 1, s0.names.join('/') + ' ' + s0.nVerts.join('/'));
  check('raw fit: minimum clearance -0.68 mm', near(s0.minClear, -0.6793, 0.005), s0.minClear.toFixed(4));
  check('raw fit: contact / buried fractions', near(s0.contact, 0.621, 0.01) && near(s0.buried, 0.878, 0.01), s0.contact.toFixed(3) + ' / ' + s0.buried.toFixed(3));
  check('ligand sits at the crystallographic position', near(s0.centroid[0], 3.042, 0.01) && near(s0.centroid[1], 2.219, 0.01) && near(s0.centroid[2], 18.928, 0.01), s0.centroid.map((v) => v.toFixed(3)).join(', '));
  check('A/B export buttons are disabled while the split is off', await page.evaluate(() => document.getElementById('b-stl-a').disabled && document.getElementById('b-stl-b').disabled));
  const gone = await page.evaluate(() => ['v-path', 'st-path-cell', 'm-path', 'm-bound', 'b-play', 'r-trav', 'h-lig', 'c-skel', 'r-stick', 'f-licorice'].filter((id) => document.getElementById(id)).concat(document.querySelector('#split-presets [data-p="auto"]') ? ['auto preset'] : []));
  check('insertion path check, playback and stick model are gone', gone.length === 0, gone.join(', '));
  await clickSel('#views [data-view="halfA"]');
  const halfOff = await page.evaluate(() => ({ split: window.__asm.state.project.split.enabled, mode: window.__asm.state.view.viewMode, msg: document.getElementById('st-msg').textContent }));
  check('halfA view before split is enabled flashes a hint and leaves the project alone', halfOff.split === false && halfOff.mode === 'assembly' && halfOff.msg.includes('拆分'), JSON.stringify(halfOff));

  // ---- output table default (split off, no stand/dowel): active parts only ----------------
  await tab('output');
  const outDefault = await outputTable();
  check('output table default lists receptor + ligand only (no ligands_all, halves or disabled attachments)', outDefault.ids === 'receptor,ligand:0' && outDefault.verdictState === 'ok' && outDefault.verdictText === '2 件适配', outDefault.ids + ' | ' + outDefault.verdictText);
  check('output total sums only the active rows', near(outDefault.total, outDefault.rows.reduce((s, r) => s + r.volume, 0), 0.15), outDefault.total + ' vs ' + outDefault.rows.reduce((s, r) => s + r.volume, 0));
  // dowel enabled without split: dowelBase is an active but unavailable row -> warn '1 件需调整', excluded from total
  await tab('connectors');
  await setChk('c-dowel', true);
  await tab('output');
  const outWarn = await outputTable();
  const dowelOffRow = outWarn.rows.find((x) => x.id === 'dowelBase');
  check('dowel enabled without split: warn verdict for the unavailable active row and total excludes it', outWarn.ids === 'receptor,ligand:0,dowelBase' && outWarn.verdictState === 'warn' && outWarn.verdictText === '1 件需调整' && dowelOffRow && dowelOffRow.off === true && dowelOffRow.volume === 0 && near(outWarn.total, outDefault.total, 0.15), JSON.stringify({ ids: outWarn.ids, v: outWarn.verdictText, row: dowelOffRow, total: outWarn.total }));
  await tab('connectors');
  await setChk('c-dowel', false);
  await tab('fit');

  // ---- manual pose ----------------------------------------------------------------------
  await setRange('r-px', 1);
  const s1 = await snap();
  check('pose: +1 mm in X moves the ligand by 1 mm', near(s1.centroid[0] - s0.centroid[0], 1, 0.005) && s1.minClear !== s0.minClear, (s1.centroid[0] - s0.centroid[0]).toFixed(4));
  await setRange('r-prz', 30);
  const s2 = await snap();
  check('pose: rotation keeps centre and size', near(s2.centroid[0], s1.centroid[0], 0.005) && near(s2.rms, s0.rms, 0.005) && s2.minClear !== s1.minClear, 'rms ' + s2.rms.toFixed(3));
  check('pose read-out', (await text('m-shift')) === '1.00 mm', await text('m-shift'));
  await click('b-pose-reset');
  const s3 = await snap();
  check('pose reset restores the original fit', near(s3.minClear, s0.minClear, 1e-6) && near(s3.centroid[0], s0.centroid[0], 1e-6), s3.minClear.toFixed(4));

  // ---- local trim UI: live stats, geometry/export change, share/fillet sliders, reset ---------
  await tab('fit');
  const trimBase = await page.evaluate(() => {
    const a = window.__asm;
    window.__receptorTrisBase = Array.from(a.exportData('receptor').triangles);
    window.__ligandTrisBase = Array.from(a.exportData('ligand:0').triangles);
    return {
      trim: JSON.parse(JSON.stringify(a.state.project.fit.ligands[0].trim)), noGlobalTrim: !('trim' in a.state.project.fit),
      active: a.derived.fit.trim.active, minClear: a.derived.fit.minClear,
      checked: document.getElementById('c-trim').checked, share: document.getElementById('r-trim-share').value, fillet: document.getElementById('r-trim-fillet').value,
      info: document.getElementById('trim-info').textContent, infoState: document.getElementById('trim-info').dataset.s,
      title: document.getElementById('h-trim-title').textContent,
    };
  });
  check('trim controls start disabled with per-ligand defaults and idle info', trimBase.noGlobalTrim && trimBase.checked === false && trimBase.active === false && trimBase.trim.enabled === false && trimBase.share === '50' && trimBase.fillet === '1.5' && trimBase.info === '' && trimBase.infoState === 'idle' && trimBase.title.includes('X77') && near(trimBase.minClear, s0.minClear, 1e-6), JSON.stringify(trimBase));
  await setChk('c-trim', true);
  await sleep(60);
  const trimOn = await page.evaluate(() => {
    const a = window.__asm;
    const curR = a.exportData('receptor').triangles, baseR = window.__receptorTrisBase;
    const curL = a.exportData('ligand:0').triangles, baseL = window.__ligandTrisBase;
    let maxDiffR = 0, maxDiffL = 0;
    for (let i = 0; i < curR.length; i++) maxDiffR = Math.max(maxDiffR, Math.abs(curR[i] - baseR[i]));
    for (let i = 0; i < curL.length; i++) maxDiffL = Math.max(maxDiffL, Math.abs(curL[i] - baseL[i]));
    const t = a.derived.fit.trim, tl = t.ligands[0];
    return {
      active: t.active, recV: tl.receptorVertices, ligV: tl.ligandVertices, maxR: tl.maxReceptorMm, maxL: tl.maxLigandMm,
      share: tl.receptorShare, fillet: tl.fillet, ligands: t.ligands.length, topRecV: t.receptorVertices, topLigV: t.ligandVertices,
      minClear: a.derived.fit.minClear, tight: a.derived.fit.tight, contact: a.derived.fit.contact, buried: a.derived.fit.buried,
      stateEnabled: a.state.project.fit.ligands[0].trim.enabled, maxDiffR, maxDiffL,
      title: document.getElementById('h-trim-title').textContent,
      info: document.getElementById('trim-info').textContent, infoState: document.getElementById('trim-info').dataset.s,
      infoRows: Object.fromEntries(Array.from(document.querySelectorAll('#trim-info .stat-table > div')).map((r) => [r.querySelector('dt').textContent, r.querySelector('dd').textContent])),
      infoTable: !!document.querySelector('#trim-info .stat-table'),
      vFitText: document.querySelector('#v-fit .v').textContent, vFitState: document.getElementById('v-fit').dataset.s,
      mClear: document.getElementById('m-clear').textContent,
    };
  });
  check('enabling selected-ligand trim caps the fit at target and shows ok / 可装配', trimOn.active && trimOn.stateEnabled && trimOn.ligands === 1 && trimOn.share === 0.5 && trimOn.fillet === 1.5 && trimOn.recV === 1820 && trimOn.ligV === 1687 && trimOn.topRecV === 1820 && trimOn.topLigV === 1687 && near(trimOn.maxR, 0.56195, 1e-4) && near(trimOn.maxL, 0.53915, 1e-4) && near(trimOn.minClear, 0.2, 1e-6) && trimOn.tight === 0 && near(trimOn.contact, 0.8414186710150836, 1e-6) && near(trimOn.buried, 0.8801467590705259, 1e-6) && trimOn.maxDiffR > 0.05 && trimOn.maxDiffL > 0.05 && trimOn.infoTable && trimOn.infoRows['受体削除'] === '1820 点' && trimOn.infoRows['配体削除'] === '1687 点' && trimOn.infoRows['最大削除'] === '0.56 mm' && trimOn.infoState === 'ok' && trimOn.vFitText === '可装配' && trimOn.vFitState === 'ok' && trimOn.mClear.includes('0.20') && trimOn.title.includes('X77'), JSON.stringify(trimOn).slice(0, 360));
  await setRange('r-trim-share', 0);
  const trimShare0 = await page.evaluate(() => { const a = window.__asm; return { share: a.state.project.fit.ligands[0].trim.receptorShare, t: a.derived.fit.trim, lsum: a.derived.fit.trim.ligands[0], minClear: a.derived.fit.minClear, info: document.getElementById('trim-info').textContent, infoRows: Object.fromEntries(Array.from(document.querySelectorAll('#trim-info .stat-table > div')).map((r) => [r.querySelector('dt').textContent, r.querySelector('dd').textContent])) }; });
  await setRange('r-trim-share', 100);
  const trimShare1 = await page.evaluate(() => { const a = window.__asm; return { share: a.state.project.fit.ligands[0].trim.receptorShare, t: a.derived.fit.trim, lsum: a.derived.fit.trim.ligands[0], minClear: a.derived.fit.minClear, tight: a.derived.fit.tight, info: document.getElementById('trim-info').textContent, infoRows: Object.fromEntries(Array.from(document.querySelectorAll('#trim-info .stat-table > div')).map((r) => [r.querySelector('dt').textContent, r.querySelector('dd').textContent])) }; });
  await setRange('r-trim-share', 50);
  check('trim share slider 0/100 trims only ligand / only receptor, caps share-0 stats and keeps share-1 conservative', trimShare0.share === 0 && trimShare0.lsum.receptorShare === 0 && trimShare0.lsum.receptorVertices === 0 && trimShare0.lsum.ligandVertices === 1731 && trimShare0.t.receptorVertices === 0 && trimShare0.t.ligandVertices === 1731 && near(trimShare0.minClear, 0.2, 1e-6) && trimShare0.infoRows['受体削除'] === '0 点' && trimShare1.share === 1 && trimShare1.lsum.receptorShare === 1 && trimShare1.lsum.ligandVertices === 0 && trimShare1.lsum.receptorVertices === 1886 && trimShare1.t.ligandVertices === 0 && trimShare1.t.receptorVertices === 1886 && near(trimShare1.minClear, 0.15919698439827876, 1e-5) && trimShare1.tight > 0 && trimShare1.infoRows['配体削除'] === '0 点', JSON.stringify({ s0: trimShare0.lsum, s0min: trimShare0.minClear, s1: trimShare1.lsum, s1min: trimShare1.minClear, s1tight: trimShare1.tight }));
  await setRange('r-trim-fillet', 0);
  const trimFil0 = await page.evaluate(() => ({ ...window.__asm.derived.fit.trim, stateFillet: window.__asm.state.project.fit.ligands[0].trim.fillet }));
  await setRange('r-trim-fillet', 1.5);
  const trimFil15 = await page.evaluate(() => ({ ...window.__asm.derived.fit.trim, stateFillet: window.__asm.state.project.fit.ligands[0].trim.fillet }));
  check('trim fillet slider changes smoothing reach while keeping raw maxima', trimFil0.stateFillet === 0 && trimFil0.ligands[0].fillet === 0 && trimFil0.receptorVertices === 540 && trimFil0.ligandVertices === 631 && trimFil15.stateFillet === 1.5 && trimFil15.ligands[0].fillet === 1.5 && trimFil15.receptorVertices === 1820 && trimFil15.ligandVertices === 1687 && near(trimFil0.maxReceptorMm, trimFil15.maxReceptorMm, 1e-6) && trimFil15.receptorVertices > trimFil0.receptorVertices, JSON.stringify({ f0: trimFil0, f15: trimFil15 }));
  await click('b-fit-reset');
  await sleep(60);
  const trimReset = await page.evaluate(() => {
    const a = window.__asm;
    const curR = a.exportData('receptor').triangles, baseR = window.__receptorTrisBase;
    const curL = a.exportData('ligand:0').triangles, baseL = window.__ligandTrisBase;
    let maxDiffR = 0, maxDiffL = 0;
    for (let i = 0; i < curR.length; i++) maxDiffR = Math.max(maxDiffR, Math.abs(curR[i] - baseR[i]));
    for (let i = 0; i < curL.length; i++) maxDiffL = Math.max(maxDiffL, Math.abs(curL[i] - baseL[i]));
    return {
      trim: JSON.parse(JSON.stringify(a.state.project.fit.ligands[0].trim)), noGlobalTrim: !('trim' in a.state.project.fit),
      active: a.derived.fit.trim.active, ligands: a.derived.fit.trim.ligands.length,
      minClear: a.derived.fit.minClear, checked: document.getElementById('c-trim').checked,
      share: document.getElementById('r-trim-share').value, fillet: document.getElementById('r-trim-fillet').value,
      info: document.getElementById('trim-info').textContent, infoState: document.getElementById('trim-info').dataset.s, maxDiffR, maxDiffL,
    };
  });
  check('fit reset clears trim, restores baseline clearance/export and idle info', trimReset.noGlobalTrim && trimReset.trim.enabled === false && trimReset.active === false && trimReset.ligands === 1 && trimReset.checked === false && trimReset.share === '50' && trimReset.fillet === '1.5' && near(trimReset.minClear, s0.minClear, 1e-6) && trimReset.info === '' && trimReset.infoState === 'idle' && trimReset.maxDiffR < 1e-9 && trimReset.maxDiffL < 1e-9, JSON.stringify(trimReset));

  // ---- 3D gizmo: bar, modes, shortcuts, granularity, drags and Esc cancel -----------------
  const gizmoInit = await page.evaluate(() => {
    const a = window.__asm;
    return {
      visible: a.scene.gizmo.visible, mode: a.scene.gizmo.mode, barHidden: document.getElementById('gizmo-bar').hidden,
      step: document.getElementById('gizmo-step').textContent,
      moveOn: document.getElementById('b-gizmo-move').classList.contains('on'),
      rotateOn: document.getElementById('b-gizmo-rotate').classList.contains('on'),
      checked: document.getElementById('c-gizmo').checked,
      target: document.getElementById('gizmo-target').textContent,
    };
  });
  check('gizmo bar shows target, mode buttons, granularity hint and toggle', gizmoInit.visible && gizmoInit.mode === 'translate' && !gizmoInit.barHidden && /0\.1/.test(gizmoInit.step) && /1°/.test(gizmoInit.step) && /Shift/.test(gizmoInit.step) && gizmoInit.moveOn && !gizmoInit.rotateOn && gizmoInit.checked && gizmoInit.target.includes('X77'), JSON.stringify(gizmoInit));
  await click('b-gizmo-rotate');
  await sleep(60);
  const modeBtn = await page.evaluate(() => ({ mode: window.__asm.state.session.gizmoMode, gz: window.__asm.scene.gizmo.mode, rotateOn: document.getElementById('b-gizmo-rotate').classList.contains('on'), moveOn: document.getElementById('b-gizmo-move').classList.contains('on') }));
  check('mode button switches to rotate and syncs the 3D gizmo', modeBtn.mode === 'rotate' && modeBtn.gz === 'rotate' && modeBtn.rotateOn && !modeBtn.moveOn, JSON.stringify(modeBtn));
  await page.keyboard.press('w');
  await sleep(60);
  const keyW = await page.evaluate(() => ({ mode: window.__asm.state.session.gizmoMode, on: document.getElementById('b-gizmo-move').classList.contains('on') }));
  await page.keyboard.press('e');
  await sleep(60);
  const keyE = await page.evaluate(() => ({ mode: window.__asm.state.session.gizmoMode, on: document.getElementById('b-gizmo-rotate').classList.contains('on') }));
  check('keyboard W/E switch gizmo modes', keyW.mode === 'translate' && keyW.on && keyE.mode === 'rotate' && keyE.on, JSON.stringify(keyW) + ' / ' + JSON.stringify(keyE));
  // shortcuts are ignored while typing in an input
  await page.evaluate(() => document.getElementById('r-scale').focus());
  await page.keyboard.press('w');
  await sleep(60);
  const typed = await page.evaluate(() => ({ mode: window.__asm.state.session.gizmoMode, active: document.activeElement && document.activeElement.id }));
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  check('W/E shortcuts are ignored while an input is focused', typed.mode === 'rotate' && typed.active === 'r-scale', JSON.stringify(typed));
  await page.keyboard.press('w');
  await sleep(60);
  check('W switches back to translate after blur', (await page.evaluate(() => window.__asm.state.session.gizmoMode)) === 'translate');
  // textarea / contenteditable / select targets and Ctrl/Meta/Alt modifiers are ignored too
  const guards = await page.evaluate(() => {
    const a = window.__asm, out = { before: a.state.session.gizmoMode };
    const fire = (target, key, mods = {}) => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods }));
    const ta = document.createElement('textarea'); document.body.appendChild(ta); ta.focus();
    fire(ta, 'e'); out.afterTextarea = a.state.session.gizmoMode; ta.remove();
    const ce = document.createElement('div'); ce.contentEditable = 'true'; ce.textContent = 'x'; document.body.appendChild(ce); ce.focus();
    fire(ce, 'e'); out.afterContentEditable = a.state.session.gizmoMode; ce.remove();
    const sel = document.getElementById('s-nozzle'); sel.focus();
    fire(sel, 'e'); out.afterSelect = a.state.session.gizmoMode; sel.blur();
    fire(window, 'e', { ctrlKey: true }); out.afterCtrl = a.state.session.gizmoMode;
    fire(window, 'e', { metaKey: true }); out.afterMeta = a.state.session.gizmoMode;
    fire(window, 'e', { altKey: true }); out.afterAlt = a.state.session.gizmoMode;
    return out;
  });
  check('W/E shortcuts ignore textarea/contenteditable/select and Ctrl/Meta/Alt modifiers', guards.before === 'translate' && guards.afterTextarea === 'translate' && guards.afterContentEditable === 'translate' && guards.afterSelect === 'translate' && guards.afterCtrl === 'translate' && guards.afterMeta === 'translate' && guards.afterAlt === 'translate', JSON.stringify(guards));

  // translate drag (fine 0.1 mm): +0.6 A along world X -> snapped 0.6 mm
  const trFine = await gizmoTranslatePoints('x', 0.6);
  check('translate X handle is pickable from its projected screen point', trFine.pick === 'x', JSON.stringify({ pick: trFine.pick, start: trFine.start }));
  await dragPoints(trFine.start, trFine.end);
  const poseFine = await page.evaluate(() => window.__asm.state.project.fit.ligands[0].pose);
  check('dragging the X arrow moves the ligand by the fine snapped step (0.6 mm)', near(poseFine.t[0], 0.6, 0.06) && near(poseFine.t[1], 0, 1e-6) && near(poseFine.t[2], 0, 1e-6), JSON.stringify(poseFine.t));
  await click('b-pose-reset');
  await sleep(80);
  // translate drag with Shift (coarse 1 mm): +0.6 A -> snapped 1.0 mm
  const trCoarse = await gizmoTranslatePoints('x', 0.6);
  await dragPoints(trCoarse.start, trCoarse.end, { shift: true });
  const poseCoarse = await page.evaluate(() => window.__asm.state.project.fit.ligands[0].pose);
  check('Shift+dragging the X arrow snaps to the coarse 1 mm step', near(poseCoarse.t[0], 1.0, 0.06), JSON.stringify(poseCoarse.t));
  await click('b-pose-reset');
  await sleep(80);
  // rotate drag (fine 1 deg): +20 deg about Y -> 20 deg
  await click('b-gizmo-rotate');
  await sleep(80);
  const rotFine = await gizmoRotatePoints('y', 20);
  check('rotate Y ring is pickable from its projected screen point', rotFine.pick === 'y', JSON.stringify({ pick: rotFine.pick }));
  await dragPoints(rotFine.start, rotFine.end);
  const rotPose = await page.evaluate(() => window.__asm.state.project.fit.ligands[0].pose);
  check('dragging the Y ring rotates the ligand by the fine snapped step (20 deg)', near(rotPose.r[1], 20, 1.2) && near(rotPose.r[0], 0, 0.5) && near(rotPose.r[2], 0, 0.5), JSON.stringify(rotPose.r));
  await click('b-pose-reset');
  await sleep(80);
  // rotate drag with Shift (coarse 15 deg): +20 deg -> snapped 15 deg
  const rotCoarse = await gizmoRotatePoints('y', 20);
  await dragPoints(rotCoarse.start, rotCoarse.end, { shift: true });
  const rotPoseCoarse = await page.evaluate(() => window.__asm.state.project.fit.ligands[0].pose);
  check('Shift+dragging the Y ring snaps to the coarse 15 deg step', near(rotPoseCoarse.r[1], 15, 1.2), JSON.stringify(rotPoseCoarse.r));
  await click('b-pose-reset');
  await sleep(80);
  // translation is clamped to ±5 mm even for a much larger drag
  await click('b-gizmo-move');
  await sleep(60);
  const trBig = await gizmoTranslatePoints('x', 7);
  await dragPoints(trBig.start, trBig.end);
  const poseBig = await page.evaluate(() => window.__asm.state.project.fit.ligands[0].pose);
  check('gizmo translation clamps to ±5 mm', near(poseBig.t[0], 5, 1e-6) && near(poseBig.t[1], 0, 1e-6) && near(poseBig.t[2], 0, 1e-6), JSON.stringify(poseBig.t));
  await click('b-pose-reset');
  await sleep(60);
  // a large rotation drag keeps all Euler angles within ±180 degrees
  await click('b-gizmo-rotate');
  await sleep(80);
  const rotBig = await gizmoRotatePoints('y', 180);
  await dragPoints(rotBig.start, rotBig.end);
  const rotPoseBig = await page.evaluate(() => window.__asm.state.project.fit.ligands[0].pose);
  check('gizmo rotation stays within ±180 degrees', rotPoseBig.r.every((v) => v >= -180 && v <= 180) && rotPoseBig.r.some((v) => Math.abs(v) > 90), JSON.stringify(rotPoseBig.r));
  await click('b-pose-reset');
  await sleep(60);
  // Esc cancels an active drag and restores the snapshot
  await click('b-gizmo-move');
  await sleep(60);
  const beforeCancel = await page.evaluate(() => JSON.parse(JSON.stringify(window.__asm.state.project.fit.ligands[0].pose)));
  const trCancel = await gizmoTranslatePoints('x', 0.8);
  await dragPoints(trCancel.start, trCancel.end, { cancel: true });
  const afterCancel = await page.evaluate(() => JSON.parse(JSON.stringify(window.__asm.state.project.fit.ligands[0].pose)));
  check('Esc during a gizmo drag restores the pose snapshot', near(afterCancel.t[0], beforeCancel.t[0], 1e-9) && near(afterCancel.r[2], beforeCancel.r[2], 1e-9), JSON.stringify({ before: beforeCancel.t, after: afterCancel.t }));
  // #c-gizmo toggles the 3D gizmo; pick mode hides the bar/gizmo
  await setChk('c-gizmo', false);
  const offToggle = await page.evaluate(() => ({ show: window.__asm.state.session.showGizmo, visible: window.__asm.scene.gizmo.visible }));
  await setChk('c-gizmo', true);
  const onToggle = await page.evaluate(() => ({ show: window.__asm.state.session.showGizmo, visible: window.__asm.scene.gizmo.visible }));
  check('gizmo toggle hides and shows the 3D gizmo', offToggle.show === false && offToggle.visible === false && onToggle.show === true && onToggle.visible === true, JSON.stringify({ off: offToggle, on: onToggle }));
  // hide current ligand hides the gizmo; restore
  await page.evaluate(() => {
    const a = window.__asm;
    a.store.update(['view'], (s) => { s.view.showLig[0] = false; });
  });
  const hiddenLig = await page.evaluate(() => window.__asm.scene.gizmo.visible);
  await page.evaluate(() => {
    const a = window.__asm;
    a.store.update(['view'], (s) => { s.view.showLig[0] = true; });
  });
  check('hiding the selected ligand hides the 3D gizmo', hiddenLig === false);
  const s3b = await snap();
  check('gizmo tests leave the baseline pose after reset', near(s3b.pose[0], 0, 1e-9) && near(s3b.minClear, s0.minClear, 1e-6), JSON.stringify(s3b.pose));

  // ---- display controls: receptor styles, opacity, colour mode, projection, autoRotate ----
  const disp0 = await page.evaluate(() => {
    const a = window.__asm;
    const left = document.querySelector('.panel.left');
    const styleBtn = document.querySelector('#rec-styles button.on');
    const opRec = document.getElementById('r-rec-op'), opLig = document.getElementById('r-lig-op');
    const dispGroup = left.querySelector('.group[aria-label="显示"]');
    return {
      leftGroups: Array.from(left.querySelectorAll('.group h3')).map((h) => h.textContent).join('|'),
      leftHiddenIds: ['b-blob', 'b-config', 'b-import', 'f-import'].filter((id) => left.querySelector('#' + id)),
      styleOn: styleBtn ? styleBtn.dataset.recStyle : '',
      slidersInLeft: !!(opRec && opRec.closest('.panel.left') && opLig && opLig.closest('.panel.left')),
      opacityInDisplay: !!(dispGroup && dispGroup.querySelector('#r-rec-op') && dispGroup.querySelector('#r-lig-op')),
      partTreeOpacity: !!document.querySelector('.part-tree #r-rec-op, .part-tree #r-lig-op, .part-tree input[type="range"]'),
      partTreeChecks: Array.from(document.querySelectorAll('.part-tree input[type="checkbox"]')).map((el) => el.id).filter(Boolean).join(','),
      recOpacity: a.state.view.recOpacity, ligOpacity: a.state.view.ligOpacity, wire: a.state.view.wire,
      colorMode: a.state.view.colorMode, projection: a.state.view.projection, autoRotate: a.state.view.autoRotate,
      showColorAbsent: !('showColor' in a.state.view),
      sceneProjection: a.scene.ctx.projection,
      cameraType: a.scene.ctx.camera.type,
      colorControls: ['s-color-mode', 's-projection', 'c-autorotate'].every((id) => !!document.getElementById(id)),
    };
  });
  check('left display exposes style presets, moved opacity sliders, colour mode, projection and auto-rotate', disp0.leftGroups === '部件树|显示' && disp0.leftHiddenIds.length === 0 && disp0.styleOn === 'translucent' && disp0.slidersInLeft && disp0.opacityInDisplay && disp0.partTreeOpacity === false && disp0.partTreeChecks === 'c-rec,c-cav,c-mag' && disp0.recOpacity === 0.38 && disp0.ligOpacity === 1 && disp0.wire === false && disp0.colorMode === 'clearance' && disp0.projection === 'perspective' && disp0.autoRotate === false && disp0.showColorAbsent && disp0.sceneProjection === 'perspective' && disp0.cameraType === 'PerspectiveCamera' && disp0.colorControls, JSON.stringify(disp0));
  await clickSel('#rec-styles button[data-rec-style="solid"]');
  const styleSolid = await page.evaluate(() => ({ ...window.__asm.state.view, on: document.querySelector('#rec-styles button.on').dataset.recStyle }));
  await clickSel('#rec-styles button[data-rec-style="wire"]');
  const styleWire = await page.evaluate(() => ({ ...window.__asm.state.view, on: document.querySelector('#rec-styles button.on').dataset.recStyle }));
  const wireCap = await page.evaluate(() => {
    const mats = [];
    window.__asm.scene.ctx.scene.traverse((o) => { if (o.isMesh && o.material && o.material.map && o.material.stencilWrite) mats.push({ wire: !!o.material.wireframe, opacity: o.material.opacity }); });
    return mats;
  });
  await clickSel('#rec-styles button[data-rec-style="ghost"]');
  const styleGhost = await page.evaluate(() => ({ ...window.__asm.state.view, on: document.querySelector('#rec-styles button.on').dataset.recStyle }));
  await clickSel('#rec-styles button[data-rec-style="translucent"]');
  const styleBack = await page.evaluate(() => ({ ...window.__asm.state.view, on: document.querySelector('#rec-styles button.on').dataset.recStyle }));
  const wireCapBack = await page.evaluate(() => {
    const mats = [];
    window.__asm.scene.ctx.scene.traverse((o) => { if (o.isMesh && o.material && o.material.map && o.material.stencilWrite) mats.push({ wire: !!o.material.wireframe }); });
    return mats;
  });
  check('receptor style presets update recOpacity/wire and the active button', styleSolid.recOpacity === 1 && styleSolid.wire === false && styleSolid.on === 'solid' && styleWire.recOpacity === 0.8 && styleWire.wire === true && styleWire.on === 'wire' && styleGhost.recOpacity === 0.14 && styleGhost.wire === false && styleGhost.on === 'ghost' && styleBack.recOpacity === 0.38 && styleBack.wire === false && styleBack.on === 'translucent', JSON.stringify({ solid: styleSolid.recOpacity, wire: styleWire.wire, ghost: styleGhost.recOpacity, back: styleBack.recOpacity }));
  check('wireframe style also applies to the receptor cut-face cap material', wireCap.length > 0 && wireCap.every((m) => m.wire === true) && wireCapBack.length > 0 && wireCapBack.every((m) => m.wire === false), JSON.stringify({ wire: wireCap, back: wireCapBack }));
  await setRange('r-rec-op', 0.6);
  await setRange('r-lig-op', 0.5);
  const opMoved = await page.evaluate(() => ({ rec: window.__asm.state.view.recOpacity, lig: window.__asm.state.view.ligOpacity, recOut: document.getElementById('o-rec-op').textContent, ligOut: document.getElementById('o-lig-op').textContent, on: document.querySelector('#rec-styles button.on') ? document.querySelector('#rec-styles button.on').dataset.recStyle : '' }));
  await setRange('r-rec-op', 0.38);
  await setRange('r-lig-op', 1);
  check('moved opacity sliders update view and read-outs', near(opMoved.rec, 0.6, 0.001) && near(opMoved.lig, 0.5, 0.001) && opMoved.recOut.includes('60') && opMoved.ligOut.includes('50') && opMoved.on === '', JSON.stringify(opMoved));

  // colour modes: clearance heat-map, part (neutral receptor + tinted ligand), mono (both sculpt grey)
  const colorRead = () => page.evaluate(() => {
    const a = window.__asm, rec = a.runtime.receptor, L = a.runtime.ligands[0];
    const rc = rec.colors, lc = L.colors;
    let rec0 = [rc[0], rc[1], rc[2]], lig0 = [lc[0], lc[1], lc[2]];
    let recConst = true, ligConst = true;
    for (let i = 1; i < rec.n; i++) if (Math.abs(rc[3 * i] - rec0[0]) > 1e-4 || Math.abs(rc[3 * i + 1] - rec0[1]) > 1e-4 || Math.abs(rc[3 * i + 2] - rec0[2]) > 1e-4) { recConst = false; break; }
    for (let i = 1; i < L.n; i++) if (Math.abs(lc[3 * i] - lig0[0]) > 1e-4 || Math.abs(lc[3 * i + 1] - lig0[1]) > 1e-4 || Math.abs(lc[3 * i + 2] - lig0[2]) > 1e-4) { ligConst = false; break; }
    return { rec0, lig0, recConst, ligConst, mode: a.state.view.colorMode, minClear: a.derived.fit.minClear };
  });
  const cmClear = await colorRead();
  await setSelect('s-color-mode', 'part');
  await sleep(30);
  const cmPart = await colorRead();
  await setSelect('s-color-mode', 'mono');
  await sleep(30);
  const cmMono = await colorRead();
  await setSelect('s-color-mode', 'clearance');
  await sleep(30);
  const cmBack = await colorRead();
  check('colour mode select drives clearance/part/mono vertex colours', cmClear.mode === 'clearance' && !cmClear.recConst && !cmClear.ligConst && cmPart.mode === 'part' && cmPart.recConst && cmPart.ligConst && near(cmPart.rec0[0], 0.8148, 1e-3) && near(cmPart.rec0[1], 0.7682, 1e-3) && near(cmPart.lig0[0], 0.0273, 1e-3) && near(cmPart.lig0[1], 0.6376, 1e-3) && cmMono.mode === 'mono' && cmMono.recConst && cmMono.ligConst && near(cmMono.rec0[0], 0.4793, 1e-3) && near(cmMono.rec0[1], 0.4452, 1e-3) && near(cmMono.lig0[0], 0.4793, 1e-3) && near(cmMono.lig0[1], 0.4452, 1e-3) && cmBack.mode === 'clearance' && !cmBack.recConst && near(cmBack.minClear, s0.minClear, 1e-6), JSON.stringify({ clear: cmClear.recConst, part: cmPart.rec0, mono: cmMono.rec0, back: cmBack.mode }).slice(0, 300));

  // orthographic projection: switch, ray picking, drag, resize, stand/dowel bottom views
  await setSelect('s-projection', 'orthographic');
  await sleep(80);
  const ortho0 = await page.evaluate(() => {
    const a = window.__asm, sc = a.scene, ctx = sc.ctx;
    const cam = ctx.camera, el = ctx.renderer.domElement;
    const rect = el.getBoundingClientRect();
    const ray = sc.pickRay(rect.left + rect.width * 0.5, rect.top + rect.height * 0.5);
    const gz = sc.gizmo;
    gz.updateScale(cam, el);
    const w = gz.handleWorldPoint('x', 'translate');
    const sp = gz.screenPoint(w);
    const hray = sc.pickRay(sp.x, sp.y);
    return {
      projection: ctx.projection, stateProj: a.state.view.projection,
      isOrtho: cam.isOrthographicCamera === true, type: cam.type,
      rayOriginFinite: ray.origin.toArray().every(Number.isFinite), rayDirFinite: ray.direction.toArray().every(Number.isFinite),
      rayDirLen: Math.hypot(ray.direction.x, ray.direction.y, ray.direction.z),
      pick: gz.pickHandle(hray.origin, hray.direction),
      left: cam.left, right: cam.right, top: cam.top, bottom: cam.bottom,
      width: el.width, height: el.height,
    };
  });
  check('projection select switches to an orthographic camera and ray picking works', ortho0.projection === 'orthographic' && ortho0.stateProj === 'orthographic' && ortho0.isOrtho && ortho0.type === 'OrthographicCamera' && ortho0.rayOriginFinite && ortho0.rayDirFinite && near(ortho0.rayDirLen, 1, 1e-6) && ortho0.pick === 'x' && near((ortho0.right - ortho0.left) / (ortho0.top - ortho0.bottom), ortho0.width / ortho0.height, 0.01), JSON.stringify(ortho0));
  const otr = await gizmoTranslatePoints('x', 0.6);
  await dragPoints(otr.start, otr.end);
  const orthoDrag = await page.evaluate(() => ({ pose: window.__asm.state.project.fit.ligands[0].pose.t.slice() }));
  await click('b-pose-reset');
  check('orthographic gizmo drag uses ray picking to move the ligand 0.6 mm', near(orthoDrag.pose[0], 0.6, 0.01), JSON.stringify(orthoDrag.pose));
  await page.setViewport({ width: 1200, height: 800 });
  await sleep(180);
  const orthoResize = await page.evaluate(() => {
    const ctx = window.__asm.scene.ctx, cam = ctx.camera, el = ctx.renderer.domElement;
    const rect = el.getBoundingClientRect();
    const ratio = (cam.right - cam.left) / (cam.top - cam.bottom);
    const canvasRatio = rect.width / rect.height;
    const sizes = { w: el.width, h: el.height, cw: el.clientWidth, ch: el.clientHeight };
    const ray = window.__asm.scene.pickRay(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return { projection: ctx.projection, isOrtho: cam.isOrthographicCamera === true, ratio, canvasRatio, sizes, rayOk: Number.isFinite(ray.origin.x) && Math.abs(ray.direction.length() - 1) <= 1e-6 };
  });
  check('orthographic camera and canvas resize together and keep picking valid', orthoResize.projection === 'orthographic' && orthoResize.isOrtho && near(orthoResize.ratio, orthoResize.canvasRatio, 0.02) && orthoResize.sizes.cw > 0 && orthoResize.sizes.ch > 0 && orthoResize.rayOk, JSON.stringify(orthoResize));
  await page.setViewport({ width: 1440, height: 900 });
  await sleep(180);
  await setSelect('s-projection', 'perspective');
  await sleep(60);
  const perspBack = await page.evaluate(() => {
    const a = window.__asm, ctx = a.scene.ctx, cam = ctx.camera, el = ctx.renderer.domElement;
    const rect = el.getBoundingClientRect();
    return { projection: ctx.projection, stateProj: a.state.view.projection, isPersp: cam.isPerspectiveCamera === true, aspect: cam.aspect, canvasRatio: rect.width / rect.height };
  });
  check('switching back restores the perspective camera and aspect', perspBack.projection === 'perspective' && perspBack.stateProj === 'perspective' && perspBack.isPersp && near(perspBack.aspect, perspBack.canvasRatio, 0.02), JSON.stringify(perspBack));

  // auto-rotate checkbox toggles the orbit control and advances the camera
  const autoBefore = await page.evaluate(() => ({ p: window.__asm.scene.ctx.camera.position.toArray(), on: window.__asm.state.view.autoRotate }));
  await setChk('c-autorotate', true);
  await sleep(450);
  const autoOn = await page.evaluate(() => ({ onState: window.__asm.state.view.autoRotate, onCtl: window.__asm.scene.ctx.controls.autoRotate, p: window.__asm.scene.ctx.camera.position.toArray(), checked: document.getElementById('c-autorotate').checked }));
  await setChk('c-autorotate', false);
  const autoOff = await page.evaluate(() => ({ onState: window.__asm.state.view.autoRotate, onCtl: window.__asm.scene.ctx.controls.autoRotate, checked: document.getElementById('c-autorotate').checked }));
  const moved = Math.hypot(autoOn.p[0] - autoBefore.p[0], autoOn.p[1] - autoBefore.p[1], autoOn.p[2] - autoBefore.p[2]);
  check('auto-rotate checkbox toggles orbit autoRotate and moves the camera', autoBefore.on === false && autoOn.onState === true && autoOn.onCtl === true && autoOn.checked === true && moved > 1e-3 && autoOff.onState === false && autoOff.onCtl === false && autoOff.checked === false, JSON.stringify({ moved, autoOn }));


  // ---- split tab: fragment panel, 3D fragment highlight, fragment-vs-export check ----------
  await tab('split');
  const coldStart = await page.evaluate(() => {
    const a = window.__asm;
    document.querySelector('#split-presets [data-p="0"]').click();
    const before = { a: !!(a.derived.fragments && a.derived.fragments.A), b: !!(a.derived.fragments && a.derived.fragments.B) };
    const cb = document.getElementById('c-fragcolor');
    if (!cb.checked) cb.click();
    return { before, highlight: a.state.view.highlightFragments, afterA: !!(a.derived.fragments && a.derived.fragments.A), afterB: !!(a.derived.fragments && a.derived.fragments.B), overlay: a.scene.fragmentOverlay() };
  });
  await waitFragPanel("(panel) => !panel.textContent.includes('启用拆分后')");
  const fragPanel0 = await page.evaluate(() => {
    const panel = document.getElementById('frag-panel');
    const sides = Array.from(panel.querySelectorAll('.frag-side'));
    return {
      panelState: panel.dataset.s,
      sides: sides.map((s) => ({
        state: s.dataset.s,
        pill: s.querySelector('.frag-pill') ? s.querySelector('.frag-pill').textContent : '',
        meta: s.querySelector('.frag-meta') ? s.querySelector('.frag-meta').textContent : '',
        rows: Array.from(s.querySelectorAll('.frag-row')).map((r) => ({
          name: r.querySelector('.frag-name') ? r.querySelector('.frag-name').textContent : '',
          vol: r.querySelector('.frag-vol') ? r.querySelector('.frag-vol').textContent : '',
          pct: r.querySelector('.frag-pct') ? r.querySelector('.frag-pct').textContent : '',
          bar: r.querySelector('.frag-bar i') ? r.querySelector('.frag-bar i').style.width : '',
        })),
      })),
      hasHfrag: !!document.getElementById('h-frag'),
    };
  });
  check('split fragment panel renders structured A/B halves with fragment rows', fragPanel0.sides.length === 2 && fragPanel0.sides.every((s) => s.pill === '1 处碎块') && fragPanel0.sides.every((s) => s.rows.length === 1) && fragPanel0.sides.every((s) => s.rows[0].name === '碎块 #1' && s.rows[0].pct.endsWith('%') && s.rows[0].vol.includes('cm³') && near(parseFloat(s.rows[0].bar), 100, 1e-6)) && fragPanel0.panelState === 'warn' && !fragPanel0.hasHfrag, JSON.stringify(fragPanel0.sides.map((s) => ({ pill: s.pill, rows: s.rows }))));
  const derivedFrags = await page.evaluate(() => {
    const f = window.__asm.derived.fragments;
    return { a: !!(f && f.A), b: !!(f && f.B), aComps: f && f.A ? f.A.components.length : 0, aLoose: f && f.A ? f.A.looseComponents.length : 0, aTris: f && f.A ? f.A.looseTriangles.length : 0 };
  });
  check('ensureFragments populated derived.fragments with component data', derivedFrags.a && derivedFrags.b && derivedFrags.aComps === 2 && derivedFrags.aLoose === 1 && derivedFrags.aTris === 1278 * 9, JSON.stringify(derivedFrags));
  check('#c-fragcolor toggled before fragments exist triggers computation and the overlay', coldStart.before.a === false && coldStart.before.b === false && coldStart.highlight === true && coldStart.afterA === true && coldStart.afterB === true && coldStart.overlay.A === true && coldStart.overlay.B === true, JSON.stringify(coldStart));

  // #c-fragcolor -> view.highlightFragments -> scene.fragmentOverlay() follows visibility
  await setChk('c-fragcolor', true);
  await sleep(120);
  const overlayOn = await page.evaluate(() => ({ highlight: window.__asm.state.view.highlightFragments, overlay: window.__asm.scene.fragmentOverlay() }));
  await clickSel('#views [data-view="halfA"]');
  await sleep(100);
  const overlayHalfA = await page.evaluate(() => window.__asm.scene.fragmentOverlay());
  await clickSel('#views [data-view="halfB"]');
  await sleep(100);
  const overlayHalfB = await page.evaluate(() => window.__asm.scene.fragmentOverlay());
  await clickSel('#views [data-view="assembly"]');
  await sleep(100);
  await setChk('c-fragcolor', false);
  await sleep(100);
  const overlayOff = await page.evaluate(() => ({ highlight: window.__asm.state.view.highlightFragments, overlay: window.__asm.scene.fragmentOverlay() }));
  check('fragment color toggle highlights A/B overlay and honours viewMode', overlayOn.highlight === true && overlayOn.overlay.A === true && overlayOn.overlay.B === true && overlayHalfA.A === true && overlayHalfA.B === false && overlayHalfB.A === false && overlayHalfB.B === true && overlayOff.highlight === false && overlayOff.overlay.A === false && overlayOff.overlay.B === false, JSON.stringify({ on: overlayOn, halfA: overlayHalfA, halfB: overlayHalfB, off: overlayOff }));

  const fragPlanes = [{ p: '0' }, { p: '1' }, { az: Math.atan2(-0.345, -0.045) * 180 / Math.PI, el: Math.asin(-0.938) * 180 / Math.PI }];
  for (const [i, pl] of fragPlanes.entries()) {
    await page.evaluate((pl) => {
      const a = window.__asm;
      if (pl.p) document.querySelector('#split-presets [data-p="' + pl.p + '"]').click();
      else {
        a.store.update(['split'], (s) => {
          s.project.split.enabled = true; s.project.split.az = pl.az; s.project.split.el = pl.el;
          s.project.split.offset = 0; s.project.split.anchor = null;
        });
      }
      a.store.update(['connectors.magnet', 'manufacturing'], (s) => {
        s.project.connectors.magnet.holesEnabled = false;
        s.project.manufacturing.faceDown = false;
      });
      a.refresh();
    }, pl);
    if (i === 1) {
      await waitFragPanel("(panel) => panel.textContent.includes('碎块 3') && panel.textContent.includes('碎屑 1')");
      const panel1 = await page.evaluate(() => {
        const sides = Array.from(document.querySelectorAll('#frag-panel .frag-side'));
        return sides.map((s) => ({
          pill: s.querySelector('.frag-pill').textContent,
          rows: Array.from(s.querySelectorAll('.frag-row')).map((r) => ({
            name: r.querySelector('.frag-name') ? r.querySelector('.frag-name').textContent : '',
            vol: r.querySelector('.frag-vol') ? r.querySelector('.frag-vol').textContent : '',
            tag: r.querySelector('.frag-tag') ? r.querySelector('.frag-tag').textContent : '',
          })),
        }));
      });
      check('fragment panel lists 3 fragments and an aggregate speck row on preset 2 half A', panel1[0].pill === '碎块 3 · 碎屑 1' && panel1[0].rows.length === 4 && panel1[0].rows.slice(0, 3).every((r, k) => r.name === '碎块 #' + (k + 1)) && panel1[0].rows[3].name === '碎屑 × 1' && panel1[0].rows[3].tag === '碎屑' && panel1[0].rows[3].vol.includes('mm³') && panel1[1].pill === '完整' && panel1[1].rows.length === 0, JSON.stringify(panel1));
    }
    const rep = await page.evaluate(() => ({ A: window.__asm.halfFragments('A'), B: window.__asm.halfFragments('B') }));
    await tab('output');
    const files = await grab(/^receptor_6w63_half[AB]_fit_.*\.stl$/, 2, async () => { await click('b-stl-a'); await click('b-stl-b'); });
    const bySide = {};
    for (const f of files) bySide[path.basename(f).match(/half([AB])/)[1]] = f;
    for (const h of ['A', 'B']) {
      const tr = components(readSTL(bySide[h]));
      const ok = rep[h].pieces === tr.length && rep[h].loose.length === tr.length - 1 && rep[h].loose.every((v, k) => Math.abs(v - tr[k + 1]) <= 0.02 + 2e-3 * tr[k + 1]);
      check('fragments, plane ' + i + ' half ' + h + ': matches the exported solid', ok, 'viewer ' + rep[h].pieces + ' pieces [' + rep[h].loose.slice(0, 4).map((v) => v.toFixed(1)).join(' ') + '] vs STL ' + tr.length + ' [' + tr.slice(1, 5).map((v) => v.toFixed(1)).join(' ') + ']');
    }
    if (i === 1) check('fragments, preset 2: three fragments and one speck in half A', rep.A.pieces === 5 && rep.A.frags === 3 && rep.A.specks === 1, JSON.stringify({ pieces: rep.A.pieces, frags: rep.A.frags, specks: rep.A.specks }));
    await tab('split');
  }
  await clickSel('#split-presets [data-p="0"]');
  await tab('connectors');
  await setChk('c-holes', true);
  await tab('output');
  await setChk('c-facedown', true);
  await tab('split');

  // ---- fragment panel invalidation: trim and pose changes clear cached halves and rerender ----
  await page.waitForFunction(() => {
    const a = window.__asm, f = a.derived.fragments, p = document.getElementById('frag-panel');
    return f && f.A && f.B && p && !p.textContent.includes('正在检查');
  }, { timeout: 30000 });
  const fragInv0 = await page.evaluate(() => {
    const a = window.__asm;
    return { hasA: !!(a.derived.fragments && a.derived.fragments.A), hasB: !!(a.derived.fragments && a.derived.fragments.B), panel: document.getElementById('frag-panel').textContent, trim: a.derived.fit.trim.active };
  });
  check('fragment panel has computed A/B halves before invalidation checks', fragInv0.hasA && fragInv0.hasB && fragInv0.trim === false && !fragInv0.panel.includes('正在检查'), JSON.stringify({ hasA: fragInv0.hasA, hasB: fragInv0.hasB }));
  await setChk('c-trim', true);
  const fragTrimNow = await page.evaluate(() => {
    const a = window.__asm, f = a.derived.fragments;
    return { nullA: !f || f.A === null, nullB: !f || f.B === null, panel: document.getElementById('frag-panel').textContent, trim: a.derived.fit.trim.active };
  });
  check('enabling trim invalidates cached fragments and shows loading in split panel', fragTrimNow.trim === true && fragTrimNow.nullA && fragTrimNow.nullB && fragTrimNow.panel.includes('正在检查'), JSON.stringify({ nullA: fragTrimNow.nullA, nullB: fragTrimNow.nullB, panel: fragTrimNow.panel.slice(0, 60) }));
  await sleep(400);
  const fragTrimDone = await page.evaluate(() => {
    const a = window.__asm, f = a.derived.fragments;
    return { a: !!(f && f.A), b: !!(f && f.B), panel: document.getElementById('frag-panel').textContent, loading: document.getElementById('frag-panel').textContent.includes('正在检查'), trim: a.derived.fit.trim.active };
  });
  check('split panel recomputes fragments after trim change', fragTrimDone.trim && fragTrimDone.a && fragTrimDone.b && !fragTrimDone.loading && !fragTrimDone.panel.includes('正在检查'), JSON.stringify({ loading: fragTrimDone.loading }).slice(0, 120));
  await click('b-fit-reset');
  await sleep(400);
  const fragTrimReset = await page.evaluate(() => { const a = window.__asm, f = a.derived.fragments; return { trim: a.derived.fit.trim.active, a: !!(f && f.A), b: !!(f && f.B), loading: document.getElementById('frag-panel').textContent.includes('正在检查') }; });
  check('fit reset clears trim and recomputes fragments in the split panel', fragTrimReset.trim === false && fragTrimReset.a && fragTrimReset.b && !fragTrimReset.loading, JSON.stringify(fragTrimReset));
  await setRange('r-px', 0.5);
  const fragPoseNow = await page.evaluate(() => {
    const a = window.__asm, f = a.derived.fragments;
    return { nullA: !f || f.A === null, nullB: !f || f.B === null, panel: document.getElementById('frag-panel').textContent, pose: a.state.project.fit.ligands[0].pose.t[0] };
  });
  check('pose change invalidates cached fragments and shows loading in split panel', near(fragPoseNow.pose, 0.5, 1e-9) && fragPoseNow.nullA && fragPoseNow.nullB && fragPoseNow.panel.includes('正在检查'), JSON.stringify({ nullA: fragPoseNow.nullA, pose: fragPoseNow.pose }));
  await sleep(400);
  const fragPoseDone = await page.evaluate(() => { const a = window.__asm, f = a.derived.fragments; return { a: !!(f && f.A), b: !!(f && f.B), loading: document.getElementById('frag-panel').textContent.includes('正在检查') }; });
  check('split panel recomputes fragments after pose change', fragPoseDone.a && fragPoseDone.b && !fragPoseDone.loading, JSON.stringify(fragPoseDone));
  await click('b-pose-reset');
  await sleep(400);
  const fragPoseReset = await page.evaluate(() => { const a = window.__asm, f = a.derived.fragments; return { pose: a.state.project.fit.ligands[0].pose.t[0], a: !!(f && f.A), b: !!(f && f.B), loading: document.getElementById('frag-panel').textContent.includes('正在检查') }; });
  check('pose reset recomputes fragments back to the baseline', fragPoseReset.pose === 0 && fragPoseReset.a && fragPoseReset.b && !fragPoseReset.loading, JSON.stringify(fragPoseReset));

  // ---- automatic split ------------------------------------------------------------------
  await click('b-auto-half');
  if (!(await snap()).splitOn) await click('c-split');
  await tab('fit');
  const s4 = await snap();
  check('auto split: both halves share the load', s4.splitOn && near(s4.pocket, 0.4449, 0.01) && near(s4.ligOff, 0.4449, 0.01), 'pocket ' + s4.pocket.toFixed(4) + ' ligand ' + s4.ligOff.toFixed(4));
  check('auto split: clearance target reached', near(s4.minClear, 0.2, 0.02), 'clear ' + s4.minClear.toFixed(4));
  await clickSel('#views [data-view="halfA"]');
  const vA = await page.evaluate(() => ({ mode: window.__asm.state.view.viewMode, split: window.__asm.state.project.split.enabled }));
  await clickSel('#views [data-view="assembly"]');
  const vBack = await page.evaluate(() => window.__asm.state.view.viewMode);
  check('halfA view updates viewMode and keeps the split enabled', vA.mode === 'halfA' && vA.split === true && vBack === 'assembly', JSON.stringify(vA) + ' -> ' + vBack);

  // ---- output table with split enabled: half rows replace the whole receptor row -----------
  await tab('output');
  const outSplit = await outputTable();
  check('output table with split enabled shows halfA/halfB + ligand only (no receptor, no ligands_all)', outSplit.ids === 'halfA,halfB,ligand:0' && outSplit.verdictState === 'ok' && outSplit.verdictText === '3 件适配', outSplit.ids + ' | ' + outSplit.verdictText);
  check('output total with split equals the active half/ligand volumes', near(outSplit.total, outSplit.rows.reduce((s, r) => s + r.volume, 0), 0.25), outSplit.total + ' vs ' + outSplit.rows.reduce((s, r) => s + r.volume, 0));
  const splitMeta = await metaVsExport(['halfA', 'halfB']);
  check('split output metadata dims/volumes match the exported STL geometry', metaDimsOk(splitMeta) && metaVolOk(splitMeta, 'halfA', 1e-6) && metaVolOk(splitMeta, 'halfB', 1e-6), JSON.stringify(splitMeta).slice(0, 300));

  // ---- magnets and pockets --------------------------------------------------------------
  await tab('connectors');
  await click('b-pick-plane');
  const pickOn = await page.evaluate(() => ({ mode: window.__asm.state.session.pickMode, hidden: document.getElementById('pick-tag').hidden, tag: document.getElementById('pick-tag').textContent, barHidden: document.getElementById('gizmo-bar').hidden, gzVisible: window.__asm.scene.gizmo.visible }));
  await page.keyboard.press('Escape');
  await sleep(80);
  const pickOff = await page.evaluate(() => ({ mode: window.__asm.state.session.pickMode, hidden: document.getElementById('pick-tag').hidden, barHidden: document.getElementById('gizmo-bar').hidden, gzVisible: window.__asm.scene.gizmo.visible }));
  check('pick-plane button toggles pick mode, hides the gizmo bar, and Esc cancels it', pickOn.mode === 'plane' && !pickOn.hidden && pickOn.tag.includes('切面') && pickOn.barHidden === true && pickOn.gzVisible === false && pickOff.mode === null && pickOff.hidden && pickOff.barHidden === false && pickOff.gzVisible === true, JSON.stringify(pickOn) + ' / ' + JSON.stringify(pickOff));
  const pt = await findPlanePoint();
  await page.evaluate((p) => {
    const a = window.__asm;
    a.actions.addPlanePair(p);
    a.refresh();
  }, pt);
  const s5 = await snap();
  const ui = await page.evaluate(() => ({
    hd: document.getElementById('r-hd').value, hg: document.getElementById('r-hg').value,
    holes: document.getElementById('c-holes').checked, fd: document.getElementById('c-facedown').checked,
    hint: document.getElementById('hole-hint').textContent,
    magCount: document.getElementById('mag-count').textContent,
    derivedMags: window.__asm.derived.magnets.length,
  }));
  check('plane pair adds one magnet per half', s5.magnets === 2 && ui.derivedMags === 2, String(s5.magnets) + '/' + ui.derivedMags);
  check('pocket controls default to depth 2.0 mm, gap 0.15 mm, holes and face-down on', ui.hd === '2' && ui.hg === '0.15' && ui.holes && ui.fd && ui.hint.includes('5.30 mm'), ui.hint.slice(0, 40));

  // ---- magnet panel stays seated while explode moves B; scene/overlay/picking follow e*n -----
  await tab('connectors');
  const magPanel0 = await page.evaluate(() => ({
    pos: Array.from(document.querySelectorAll('#mag-list .mag-pos')).map((e) => e.textContent),
    title: Array.from(document.querySelectorAll('#mag-list .mag-pos')).map((e) => e.title).join('|'),
  }));
  const expectedSeated = await page.evaluate(() => {
    const a = window.__asm, scale = a.state.project.fit.scale;
    return a.derived.magnets.filter((m) => m.host === 'A').map((m) => m.seatedPos.map((v) => (Math.round(v * scale * 10) / 10).toFixed(1)).join(', '));
  });
  await tab('split');
  await setRange('r-exp', 10);
  await tab('connectors');
  const magPanel10 = await page.evaluate(() => ({
    pos: Array.from(document.querySelectorAll('#mag-list .mag-pos')).map((e) => e.textContent),
    title: Array.from(document.querySelectorAll('#mag-list .mag-pos')).map((e) => e.title).join('|'),
  }));
  check('magnet panel shows the seated assembly centre independent of view.explode', JSON.stringify(magPanel0.pos) === JSON.stringify(magPanel10.pos) && magPanel0.pos.length === 1 && magPanel0.pos[0].includes('中心 (' + expectedSeated[0] + ')') && magPanel0.title.includes('装配位置') && magPanel10.title.includes('装配位置'), magPanel0.pos.join('|') + ' expected ' + expectedSeated.join(';'));
  await page.evaluate(() => { window.__asm.ensureFragments(); });
  await sleep(150);
  const expInfo = await page.evaluate(() => {
    const a = window.__asm, sc = a.scene, d = a.derived.split, n = d.normal, scale = a.state.project.fit.scale;
    const meshA = sc.fragments.meshPosition('A'), meshB = sc.fragments.meshPosition('B');
    const rec = a.runtime.receptor, c = rec.center, rad = rec.radius;
    const mk = (explode) => {
      a.store.update(['view'], (s) => { s.view.explode = explode; });
      const o = { x: c.x + n[0] * (rad + 20), y: c.y + n[1] * (rad + 20), z: c.z + n[2] * (rad + 20) };
      const dir = { x: -n[0], y: -n[1], z: -n[2] };
      const h = a.app.march(o, dir, 'rec');
      return h ? { t: h.t, p: h.p.toArray(), nrm: h.n.toArray() } : null;
    };
    const h10 = mk(10);
    const h0 = mk(0);
    a.store.update(['view'], (s) => { s.view.explode = 10; });
    return { meshA, meshB, n, scale, h10, h0 };
  });
  const eV = 10 / expInfo.scale;
  const expB = expInfo.n.map((v) => v * eV);
  const dMesh = Math.hypot(...expInfo.meshB.map((v, i) => v - expB[i]));
  const dHitP = expInfo.h10 && expInfo.h0 ? Math.hypot(...expInfo.h10.p.map((v, i) => (v - expInfo.h0.p[i]) - expB[i])) : Infinity;
  const dHitT = expInfo.h10 && expInfo.h0 ? Math.abs((expInfo.h10.t - expInfo.h0.t) + eV) : Infinity;
  const dotN = expInfo.h10 && expInfo.h0 ? expInfo.h10.nrm.reduce((s, v, i) => s + v * expInfo.h0.nrm[i], 0) : 0;
  check('exploded B fragment overlay and picking shift by e*n (A stays put)', expInfo.meshA.every((v) => Math.abs(v) < 1e-9) && dMesh < 1e-6 && dHitP < 0.02 && dHitT < 0.02 && dotN > 0.9999, JSON.stringify({ meshB: expInfo.meshB, expB, dHitP, dHitT, dotN }));
  await tab('output');
  const magJsonPath = (await grab(/^magnets_6w63\.json$/, 1, () => click('b-mag-export')))[0];
  const magDoc = JSON.parse(fs.readFileSync(magJsonPath, 'utf8'));
  const magCheck = await page.evaluate((doc) => {
    const a = window.__asm, scale = a.state.project.fit.scale;
    const dm = a.derived.magnets, byId = new Map(dm.map((m) => [m.id, m]));
    const rnd = (v, nd) => Math.round(v * Math.pow(10, nd)) / Math.pow(10, nd);
    let seatedMatch = true, displayDiffB = 0;
    for (const m of doc.magnets) {
      const d = byId.get(m.id);
      if (!d) { seatedMatch = false; continue; }
      const exp = d.seatedPos.map((v) => rnd(v * scale, 3));
      if (exp.some((v, i) => Math.abs(v - m.center_mm[i]) > 1e-6)) seatedMatch = false;
      if (m.host === 'B') {
        displayDiffB = Math.hypot(...d.worldPos.map((v, i) => rnd(v * scale, 3) - m.center_mm[i]));
      }
    }
    return { seatedMatch, displayDiffB, explode: a.state.view.explode, worldDeltaB: dm.filter((m) => m.host === 'B').map((m) => Math.hypot(...m.worldPos.map((v, i) => v - m.seatedPos[i])))[0] };
  }, magDoc);
  check('magnet list export uses seated coordinates and omits the explode offset', magDoc.format === 'asm-magnets' && magDoc.version === 1 && magDoc.units === 'mm' &&
    magDoc.model.receptor === '6W63' && magDoc.magnets.length === 2 &&
    magDoc.magnets.every((m) => m.diameter_mm === 5 && m.thickness_mm === 2 && m.pole === 1 && m.center_mm.length === 3 && m.axis.length === 3 && m.status === 'ok') &&
    magDoc.magnets[0].pair_id === magDoc.magnets[1].id && magDoc.magnets[1].pair_id === magDoc.magnets[0].id &&
    magDoc.summary.count === 2 && magDoc.summary.bad === 0 && magDoc.summary.warn === 0 &&
    magCheck.seatedMatch && magCheck.explode === 10 && near(magCheck.worldDeltaB, 10, 1e-4) && near(magCheck.displayDiffB, 10, 0.01),
    JSON.stringify({ summary: magDoc.summary, magCheck }));
  await tab('split');
  await setRange('r-exp', 0);
  await tab('output');
  const exportBoth = async () => { await click('b-stl-a'); await click('b-stl-b'); };
  const wholePath = (await grab(/^receptor_6w63_fit_.*\.stl$/, 1, () => click('b-stl-rec')))[0];
  const ligPath = (await grab(/^ligand_x77_fit_.*\.stl$/, 1, () => clickSel('#lig-export [data-k="0"]')))[0];
  check('ligand STL export', analyse(readSTL(ligPath)).nT === 4902, path.basename(ligPath));
  await setChk('c-holes', false);
  const plainFiles = await grab(/^receptor_6w63_half[AB]_facedown_.*\.stl$/, 2, exportBoth);
  await setChk('c-holes', true);
  const holeFiles = await grab(/^receptor_6w63_half[AB]_holes_facedown_.*\.stl$/, 2, exportBoth);
  const plainBy = {}, holeBy = {};
  for (const f of plainFiles) plainBy[path.basename(f).match(/half([AB])/)[1]] = f;
  for (const f of holeFiles) holeBy[path.basename(f).match(/half([AB])/)[1]] = f;
  const whole = analyse(readSTL(wholePath));
  const prism = 16 * 2.65 * 2.65 * Math.sin(Math.PI / 16) * 2.0;
  let sum = 0;
  for (const h of ['A', 'B']) {
    const p = analyse(readSTL(plainBy[h])), q = analyse(readSTL(holeBy[h]));
    sum += p.vol;
    check('half ' + h + ': closed solid, cut face on the bed and centred', p.open === 0 && q.open === 0 && near(q.z0, 0, 1e-3) && near(q.cx, 0, 1e-3) && near(q.cy, 0, 1e-3), 'open ' + p.open + '/' + q.open + ' z0 ' + q.z0.toFixed(4) + ' centre ' + q.cx.toFixed(3) + ',' + q.cy.toFixed(3));
    check('half ' + h + ': pocket removes exactly one magnet volume', near(p.vol - q.vol, prism, 0.05 * prism), (p.vol - q.vol).toFixed(3) + ' vs ' + prism.toFixed(3));
    check('half ' + h + ': cut face faces outwards', q.inward < 1.0, q.inward.toFixed(3) + ' mm^2 inward');
  }
  check('halves add up to the whole receptor', near(sum, whole.vol, 0.001 * whole.vol) && near(whole.vol, 34415.6, 5), sum.toFixed(1) + ' vs ' + whole.vol.toFixed(1));

  // ---- configuration round trip (project v2) --------------------------------------------
  const cfgPath = (await grab(/^asm-project\.json$/, 1, () => click('b-config')))[0];
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  check('project v2 carries fit, pose, split, magnets, holes and manufacturing',
    cfg.format === 'asm-project' && cfg.version === 2 &&
    cfg.model && cfg.model.receptor === '6W63' && cfg.model.ligands.join() === 'X77' &&
    cfg.fit && cfg.fit.ligands.length === 1 && cfg.fit.ligands[0].name === 'X77' &&
    !('trim' in cfg.fit) && cfg.fit.ligands[0].trim && cfg.fit.ligands[0].trim.enabled === false && cfg.fit.ligands[0].trim.receptor_share === 0.5 && cfg.fit.ligands[0].trim.fillet_mm === 1.5 &&
    cfg.connectors && cfg.connectors.magnets.length === 2 &&
    cfg.connectors.dowel && cfg.connectors.dowel.enabled === false && cfg.connectors.dowel.az_deg === 0 && cfg.connectors.dowel.el_deg === 90 && cfg.connectors.dowel.axis === 'com' && cfg.connectors.dowel.offset_u_mm === 0 && cfg.connectors.dowel.offset_v_mm === 0 &&
    cfg.connectors.magnet.hole_depth_mm === 2 && cfg.connectors.magnet.hole_gap_mm === 0.15 && cfg.connectors.magnet.holes_enabled === true &&
    cfg.manufacturing && cfg.manufacturing.face_down === true &&
    cfg.split && cfg.split.enabled === true && typeof cfg.split.d_mm === 'number' && cfg.split.explode_mm === 0 &&
    cfg.connectors.magnets.every((m) => m.diameter_mm === 5 && m.thickness_mm === 2 && m.center_mm.length === 3 && m.axis.length === 3 && Array.isArray(m.uv_mm)) &&
    Math.abs(cfg.connectors.magnets[0].center_mm[0] - cfg.connectors.magnets[1].center_mm[0]) < 1e-9,
    JSON.stringify(cfg.connectors && cfg.connectors.magnet));
  await tab('fit');
  await setRange('r-px', 1);
  await tab('connectors');
  await setChk('c-holes', false);
  await setRange('r-hd', 4);
  await (await page.$('#f-config')).uploadFile(cfgPath);
  await page.waitForFunction(() => window.__asm.state.project.fit.ligands[0].pose.t[0] === 0 && window.__asm.state.project.connectors.magnet.holeDepth === 2 && window.__asm.state.project.connectors.magnet.holesEnabled === true, { timeout: 15000 });
  const s6 = await snap();
  const ui2 = await page.evaluate(() => ({ hd: document.getElementById('r-hd').value, holes: document.getElementById('c-holes').checked }));
  check('importing the project restores pose, fit, pockets and magnets', s6.pose[0] === 0 && s6.holes && near(s6.pocket, s4.pocket, 1e-9) && s6.magnets === 2 && ui2.hd === '2' && ui2.holes, JSON.stringify(s6.pose) + ' pocket ' + s6.pocket.toFixed(4));

  // ---- shape-matched display stand (a separate printed part) -----------------------------
  await tab('stand');
  await setChk('c-stand', true);
  const st = await page.evaluate(() => {
    const p = window.__asm.standPlan();
    return p ? { lift: p.effLift, stem: p.stemLen, top: p.topMax, size: p.size, vol: p.volume, axis: p.axis, platform: p.platform, pit: p.pit, low: p.lowInside } : null;
  });
  check('stand: the film plan is built', !!st && st.lift > 0 && st.stem >= 1 && st.top >= st.lift - 0.01 && st.size > 0 && st.vol > 0, JSON.stringify(st));
  const standInfo = await page.evaluate(() => {
    const el = document.getElementById('stand-info');
    return {
      rows: Object.fromEntries(Array.from(el.querySelectorAll('.stat-table > div')).map((r) => [r.querySelector('dt').textContent, r.querySelector('dd').textContent])),
      notes: Array.from(el.querySelectorAll('.stat-note')).map((n) => n.textContent),
      state: el.dataset.s, table: !!el.querySelector('.stat-table'),
    };
  });
  check('stand info is a stats table with size/volume/base/stem/support/lift', standInfo.table && Object.keys(standInfo.rows).join(',') === '尺寸,体积,底座,立柱,支撑面,实际抬升' && standInfo.state === (standInfo.notes.length ? 'warn' : 'ok') && / mm$/.test(standInfo.rows['尺寸']) && / cm³$/.test(standInfo.rows['体积']) && / mm$/.test(standInfo.rows['实际抬升']), JSON.stringify(standInfo).slice(0, 300));
  await tab('output');
  const standPath = (await grab(/^stand_fit_.*\.stl$/, 1, () => click('b-stand')))[0];
  const standTris = readSTL(standPath);
  const standA = analyse(standTris);
  check('stand: closed solid with the bed at z=0', standA.open === 0 && near(standA.z0, 0, 1e-3) && standA.vol > 0, 'open ' + standA.open + ' z0 ' + standA.z0.toFixed(4));
  check('stand: exported volume matches the plan', near(standA.vol, st.vol, 0.01 * st.vol), standA.vol.toFixed(0) + ' vs ' + st.vol.toFixed(0) + ' mm3');
  check('stand: the flat bed faces down', standA.inward < 1, standA.inward.toFixed(3));
  const st2 = await page.evaluate(() => {
    const p = window.__asm.standPlan();
    return { rings: p.rings, segs: p.segs, cell: p.cell, slopeCap: p.slopeCap, bottom: p.bottom, baseH: p.baseH, stem: p.stemLen, tri: p.tris.length / 9 };
  });
  check('stand: contact surface uses the fine raster', st2.rings >= 60 && st2.segs >= 160 && st2.cell <= 0.5 + 1e-9 && st2.tri > 25000, JSON.stringify({ rings: st2.rings, segs: st2.segs, cell: st2.cell, tri: st2.tri }));
  check('stand: the underside clears the base and the stem', st2.bottom >= st2.baseH + 1 - 1e-6 && st2.stem >= 1 - 1e-6, 'bottom ' + st2.bottom.toFixed(2) + ' base ' + st2.baseH + ' stem ' + st2.stem.toFixed(2));
  const hits = selfHits(standTris);
  check('stand: no self-intersecting faces (no reversed faces in the slicer)', hits === 0, hits + ' intersecting pairs');
  const cfgStandPath = (await grab(/^asm-project\.json$/, 1, () => click('b-config')))[0];
  const cfgStand = JSON.parse(fs.readFileSync(cfgStandPath, 'utf8'));
  check('stand: settings round-trip through the project document', cfgStand.stand && cfgStand.stand.enabled === true && cfgStand.stand.support_radius_mm === 30 && cfgStand.stand.stem_diameter_mm === 14 && cfgStand.stand.axis === 'com' && cfgStand.stand.platform_frac === 0.5, JSON.stringify(cfgStand.stand));
  const outStand = await outputTable();
  check('output table adds the stand row only after enabling the stand', outStand.ids === 'halfA,halfB,ligand:0,stand' && outStand.verdictText === '4 件适配', outStand.ids + ' | ' + outStand.verdictText);

  // ---- detachable dowel + base connector (independent from the display stand) -------------
  await tab('connectors');
  await setChk('c-dowel', true);
  const post = await page.evaluate(() => {
    const a = window.__asm, i = a.dowelInfo(), p = a.dowelPlan();
    return p && i ? { auto: i.auto, baseR: i.baseR, spread: i.spread, rim: i.rim, top: i.top, bottom: i.bottom, lenA: i.lenA, lenB: i.lenB, dims: i.dims, vol: i.volume } : null;
  });
  check('dowel: the plan is built', !!post && post.auto && post.baseR > 0 && post.rim > 0 && post.lenA > 0 && post.lenB > 0 && post.dims[0] > 0 && post.vol > 0, JSON.stringify(post));
  // dowel orientation/centre controls, preview matrix, bottom view, warnings and invalid state
  const dowelUi0 = await page.evaluate(() => {
    const a = window.__asm, d = a.derived.dowel, i = a.dowelInfo();
    const m = a.scene.ctx.scene.children.find((o) => o.isMesh && o.matrixAutoUpdate === false && o.geometry && o.geometry.attributes.position && o.geometry.attributes.position.count < 5000);
    const mat = a.dowelMatrix();
    return {
      az: document.getElementById('r-d-az').value, el: document.getElementById('r-d-el').value,
      axis: document.getElementById('s-d-axis').value, ou: document.getElementById('r-d-ou').value, ov: document.getElementById('r-d-ov').value,
      ouMin: document.getElementById('r-d-ou').min, ouMax: document.getElementById('r-d-ou').max,
      info: document.getElementById('dowel-info').textContent, infoState: document.getElementById('dowel-info').dataset.s,
      infoRows: Object.fromEntries(Array.from(document.querySelectorAll('#dowel-info .stat-table > div')).map((r) => [r.querySelector('dt').textContent, r.querySelector('dd').textContent])),
      infoTable: !!document.querySelector('#dowel-info .stat-table'),
      warnings: d.warnings, orientation: d.orientation, planAxis: d.axis, offU: d.offU, offV: d.offV,
      hasPreview: !!m,
      matrixOk: !!(m && mat && Array.from(m.matrix.elements).every((v, k) => Math.abs(v - mat.elements[k]) < 1e-9)),
    };
  });
  check('dowel controls show orientation/centre and info/preview match the default plan', dowelUi0.az === '0' && dowelUi0.el === '90' && dowelUi0.axis === 'com' && dowelUi0.ou === '0' && dowelUi0.ov === '0' && dowelUi0.ouMin === '-60' && dowelUi0.ouMax === '60' && dowelUi0.orientation && dowelUi0.orientation.az === 0 && dowelUi0.orientation.el === 90 && dowelUi0.planAxis === 'com' && dowelUi0.offU === 0 && dowelUi0.offV === 0 && dowelUi0.infoTable && Object.keys(dowelUi0.infoRows).join(',') === '底板,立柱,朝向,中心,柱距,体积' && dowelUi0.infoRows['底板'] === '⌀44.0 × 3.0 mm' && dowelUi0.infoRows['立柱'] === '⌀6.0 × 深 3.0 mm' && dowelUi0.infoRows['朝向'] === '0° / 90°' && dowelUi0.infoRows['中心'] === '重心 (0.0, 0.0) mm' && dowelUi0.infoState === (dowelUi0.warnings.length ? 'warn' : 'ok') && dowelUi0.hasPreview && dowelUi0.matrixOk, JSON.stringify(dowelUi0).slice(0, 360));
  await setRange('r-d-az', 90);
  await setRange('r-d-el', 30);
  await setSelect('s-d-axis', 'mid');
  await setRange('r-d-ou', 2);
  await setRange('r-d-ov', -1);
  await sleep(50);
  const dowelUi1 = await page.evaluate(() => {
    const a = window.__asm, d = a.derived.dowel, st = a.state.project.connectors.dowel;
    const m = a.scene.ctx.scene.children.find((o) => o.isMesh && o.matrixAutoUpdate === false && o.geometry && o.geometry.attributes.position && o.geometry.attributes.position.count < 5000);
    const mat = a.dowelMatrix();
    return {
      state: { az: st.az, el: st.el, axis: st.axis, offU: st.offU, offV: st.offV },
      valid: d.valid, orientation: d.orientation, axis: d.axis, offU: d.offU, offV: d.offV,
      info: document.getElementById('dowel-info').textContent, infoState: document.getElementById('dowel-info').dataset.s,
      infoRows: Object.fromEntries(Array.from(document.querySelectorAll('#dowel-info .stat-table > div')).map((r) => [r.querySelector('dt').textContent, r.querySelector('dd').textContent])),
      infoTable: !!document.querySelector('#dowel-info .stat-table'),
      hasPreview: !!m, matrixOk: !!(m && mat && Array.from(m.matrix.elements).every((v, k) => Math.abs(v - mat.elements[k]) < 1e-9)),
      warnLen: (d.warnings || []).length,
    };
  });
  check('dowel orientation/centre sliders rotate the plan and update preview, info and matrix', dowelUi1.valid === true && dowelUi1.state.az === 90 && dowelUi1.state.el === 30 && dowelUi1.state.axis === 'mid' && dowelUi1.state.offU === 2 && dowelUi1.state.offV === -1 && dowelUi1.orientation.az === 90 && dowelUi1.orientation.el === 30 && dowelUi1.axis === 'mid' && dowelUi1.offU === 2 && dowelUi1.offV === -1 && dowelUi1.infoTable && dowelUi1.infoRows['朝向'] === '90° / 30°' && dowelUi1.infoRows['中心'] === '投影中心 (2.0, -1.0) mm' && dowelUi1.infoState === (dowelUi1.warnLen ? 'warn' : 'ok') && dowelUi1.hasPreview && dowelUi1.matrixOk, JSON.stringify(dowelUi1).slice(0, 360));
  const rotMeta = await metaVsExport(['halfA', 'halfB', 'dowelBase']);
  check('rotated dowel metadata dims match the exported geometry', metaDimsOk(rotMeta) && rotMeta.dowelBase.volume > 0 && rotMeta.halfA.volume > 0 && rotMeta.halfB.volume > 0, JSON.stringify(rotMeta).slice(0, 300));

  // bottom views stay on the active orthographic camera
  await setSelect('s-projection', 'orthographic');
  await sleep(80);
  const cam0 = await page.evaluate(() => window.__asm.scene.ctx.camera.position.toArray());
  await click('b-stand-view');
  await sleep(80);
  const standView = await page.evaluate(() => {
    const a = window.__asm, ctx = a.scene.ctx, cam = ctx.camera;
    const t = ctx.controls.target, d = cam.position.clone().sub(t).normalize();
    const st = a.state.project.stand, azr = st.az * Math.PI / 180, elr = st.el * Math.PI / 180;
    const stateUp = [Math.cos(elr) * Math.cos(azr), Math.cos(elr) * Math.sin(azr), Math.sin(elr)];
    return { projection: ctx.projection, isOrtho: cam.isOrthographicCamera === true, up: cam.up.toArray(), dir: d.toArray(), pos: cam.position.toArray(), stateUp };
  });
  check('stand bottom view works under orthographic projection', standView.projection === 'orthographic' && standView.isOrtho && near(standView.up[2], standView.stateUp[2], 1e-6) && Math.abs(standView.up[0]) < 1e-6 && Math.abs(standView.up[1]) < 1e-6 && Math.hypot(...standView.pos.map((v, k) => v - cam0[k])) > 1e-3, JSON.stringify({ up: standView.up, stateUp: standView.stateUp }).slice(0, 200));
  await click('b-dowel-view');
  await sleep(80);
  const dowelView = await page.evaluate(() => {
    const a = window.__asm, ctx = a.scene.ctx, cam = ctx.camera, f = a.dowelInfo().frame, t = ctx.controls.target;
    const d = cam.position.clone().sub(t).normalize();
    const W = f.W, V = f.V;
    return {
      projection: ctx.projection, isOrtho: cam.isOrthographicCamera === true,
      up: cam.up.toArray(), dir: d.toArray(), W, V,
      dotW: d.x * W[0] + d.y * W[1] + d.z * W[2],
      dotUpV: cam.up.x * V[0] + cam.up.y * V[1] + cam.up.z * V[2],
      pos: cam.position.toArray(),
    };
  });
  check('dowel bottom view faces -W with up=V and stays orthographic', dowelView.projection === 'orthographic' && dowelView.isOrtho && near(dowelView.dotW, -1, 1e-6) && near(dowelView.dotUpV, 1, 0.01) && Math.hypot(...dowelView.pos.map((v, k) => v - standView.pos[k])) > 1e-3, JSON.stringify({ dotW: dowelView.dotW, dotUpV: dowelView.dotUpV, up: dowelView.up }).slice(0, 220));
  await clickSel('#views [data-view="reset"]');
  await setSelect('s-projection', 'perspective');
  await sleep(80);

  // restore defaults, then test warning propagation and an invalid base setting
  await setRange('r-d-az', 0);
  await setRange('r-d-el', 90);
  await setSelect('s-d-axis', 'com');
  await setRange('r-d-ou', 0);
  await setRange('r-d-ov', 0);
  await sleep(30);
  const dowelRestored = await page.evaluate(() => { const d = window.__asm.derived.dowel; return { valid: d.valid, orientation: d.orientation, axis: d.axis }; });
  check('dowel controls restore the default orientation and centre', dowelRestored.valid && dowelRestored.orientation.az === 0 && dowelRestored.orientation.el === 90 && dowelRestored.axis === 'com', JSON.stringify(dowelRestored));
  await setRange('r-d-ou', 5);
  await setRange('r-d-ov', -2);
  await sleep(30);
  await tab('output');
  const dowelWarnUi = await page.evaluate(() => {
    const a = window.__asm, d = a.derived.dowel, meta = a.derived.outputs.find((o) => o.id === 'dowelBase');
    const row = document.querySelector('#dims-body tr[data-id="dowelBase"]');
    return {
      valid: d.valid, warnings: d.warnings || [], info: document.getElementById('dowel-info').textContent,
      infoState: document.getElementById('dowel-info').dataset.s, infoNotes: Array.from(document.querySelectorAll('#dowel-info .stat-note[data-s=warn]')).map((n) => n.textContent), metaWarnings: meta.warnings || [],
      rowWarn: row && row.querySelector('td') ? row.querySelector('td').dataset.s : '', title: row ? row.title : '',
      verdict: document.querySelector('#v-out .v').textContent, verdictState: document.querySelector('#v-out').dataset.s,
    };
  });
  check('dowel warnings appear in info, output row and metadata', dowelWarnUi.valid === true && dowelWarnUi.warnings.length > 0 && dowelWarnUi.infoState === 'warn' && dowelWarnUi.infoNotes.length === dowelWarnUi.warnings.length && dowelWarnUi.warnings.every((w) => dowelWarnUi.infoNotes.some((t) => t.includes(w))) && JSON.stringify(dowelWarnUi.metaWarnings) === JSON.stringify(dowelWarnUi.warnings) && dowelWarnUi.rowWarn === 'warn' && dowelWarnUi.warnings.every((w) => dowelWarnUi.title.includes(w)), JSON.stringify(dowelWarnUi).slice(0, 360));
  await tab('connectors');
  await setRange('r-d-ou', 0);
  await setRange('r-d-ov', 0);
  await setRange('r-bdia', 20);
  await sleep(30);
  const dowelInvUi = await page.evaluate(() => {
    const a = window.__asm, d = a.derived.dowel, i = a.dowelInfo(), meta = a.derived.outputs.find((o) => o.id === 'dowelBase');
    const m = a.scene.ctx.scene.children.find((o) => o.isMesh && o.matrixAutoUpdate === false && o.geometry && o.geometry.attributes.position && o.geometry.attributes.position.count < 5000);
    return {
      valid: d.valid, reason: d.reason, info: i && i.valid === false ? i.reason : '', infoText: document.getElementById('dowel-info').textContent,
      infoState: document.getElementById('dowel-info').dataset.s, metaAvailable: meta.available, metaReason: meta.reason,
      hasPreview: !!m, matrix: a.dowelMatrix(), halfWarnings: a.exportData('halfA').warnings,
      vConnText: document.getElementById('v-conn').textContent, vConnState: document.getElementById('v-conn').dataset.s,
    };
  });
  await tab('output');
  const outInv = await outputTable();
  const invRow = outInv.rows.find((r) => r.id === 'dowelBase');
  await tab('connectors');
  await click('b-dowel-view');
  await sleep(30);
  const invFlash = await text('st-msg');
  check('invalid dowel base is flagged in info, preview, output row/verdict, half export and bottom-view flash', dowelInvUi.valid === false && /底板/.test(dowelInvUi.reason) && dowelInvUi.infoText.startsWith('无法生成立柱底座：') && dowelInvUi.infoState === 'bad' && dowelInvUi.metaAvailable === false && dowelInvUi.metaReason === dowelInvUi.reason && !dowelInvUi.hasPreview && dowelInvUi.matrix === null && dowelInvUi.halfWarnings.length > 0 && dowelInvUi.halfWarnings[0].includes('立柱底座不可用') && invRow && invRow.off === true && outInv.verdictState === 'warn' && outInv.verdictText === '1 件需调整' && invFlash.includes(dowelInvUi.reason), JSON.stringify({ reason: dowelInvUi.reason, info: dowelInvUi.infoState, row: invRow, verdict: outInv.verdictText, flash: invFlash }).slice(0, 360));
  check('invalid dowel plan sets #v-conn to bad with the reason instead of ready', dowelInvUi.vConnState === 'bad' && dowelInvUi.vConnText.includes('立柱不可用：' + dowelInvUi.reason) && !dowelInvUi.vConnText.includes('立柱就绪'), JSON.stringify({ state: dowelInvUi.vConnState, text: dowelInvUi.vConnText }).slice(0, 200));
  await setRange('r-bdia', 44);
  await sleep(30);
  const dowelBack = await page.evaluate(() => { const a = window.__asm, d = a.derived.dowel; return { valid: d.valid, preview: !!a.scene.ctx.scene.children.find((o) => o.isMesh && o.matrixAutoUpdate === false && o.geometry && o.geometry.attributes.position && o.geometry.attributes.position.count < 5000), infoState: document.getElementById('dowel-info').dataset.s, vConnText: document.getElementById('v-conn').textContent, vConnState: document.getElementById('v-conn').dataset.s }; });
  check('dowel recovers after restoring the base diameter', dowelBack.valid === true && dowelBack.preview === true && dowelBack.infoState === (await page.evaluate(() => (window.__asm.derived.dowel.warnings || []).length ? 'warn' : 'ok')), JSON.stringify(dowelBack));
  check('#v-conn returns to ready after the dowel plan becomes valid again', dowelBack.vConnState === 'ok' && dowelBack.vConnText.includes('立柱就绪') && !dowelBack.vConnText.includes('立柱不可用'), JSON.stringify({ state: dowelBack.vConnState, text: dowelBack.vConnText }).slice(0, 200));

  await tab('output');
  const outDowel = await outputTable();
  check('output table adds the dowel base row and counts 5 active parts', outDowel.ids === 'halfA,halfB,ligand:0,stand,dowelBase' && outDowel.verdictState === 'ok' && outDowel.verdictText === '5 件适配', outDowel.ids + ' | ' + outDowel.verdictText);
  check('output total with stand+dowel equals the rendered active rows', near(outDowel.total, outDowel.rows.reduce((s, r) => s + r.volume, 0), 0.3), outDowel.total + ' vs ' + outDowel.rows.reduce((s, r) => s + r.volume, 0));
  await page.evaluate(() => {
    const a = window.__asm;
    a.store.update(['manufacturing'], (s) => { s.project.manufacturing.bed = [10, 10, 10]; });
  });
  const outBadBed = await outputTable();
  check('output verdict reports over-bed active parts on a tiny bed', outBadBed.verdictState === 'bad' && outBadBed.verdictText.includes('件超床') && outBadBed.rows.every((r) => r.fit === '✗'), outBadBed.verdictText);
  await page.evaluate(() => {
    const a = window.__asm;
    a.store.update(['manufacturing'], (s) => { s.project.manufacturing.bed = [180, 180, 180]; });
  });
  await tab('connectors');
  await setChk('c-dowel', false);
  await tab('output');
  const halfPlainPath = (await grab(/^receptor_6w63_halfA_holes_facedown_fit_.*\.stl$/, 1, () => click('b-stl-a')))[0];
  const halfPlain = analyse(readSTL(halfPlainPath));
  await tab('connectors');
  await setChk('c-dowel', true);
  await tab('output');
  const halfPostPath = (await grab(/^receptor_6w63_halfA_holes_post_fit_.*\.stl$/, 1, () => click('b-stl-a')))[0];
  const halfPost = analyse(readSTL(halfPostPath));
  check('dowel: the SDF-marched half stays closed with the bore removed', halfPost.open === 0 && halfPost.vol > 0 && Math.abs(halfPost.vol - halfPlain.vol) < 0.06 * halfPlain.vol, halfPost.open + ' open, half ' + halfPost.vol.toFixed(0) + ' vs ' + halfPlain.vol.toFixed(0) + ' mm3');
  const basePath = (await grab(/^post_base_.*\.stl$/, 1, () => click('b-post-base')))[0];
  const baseA = analyse(readSTL(basePath));
  check('dowel: the base is a closed solid on the bed', baseA.open === 0 && near(baseA.z0, 0, 1e-3) && baseA.vol > 0, 'open ' + baseA.open + ' z0 ' + baseA.z0.toFixed(4));
  check('dowel: base volume matches the plan', near(baseA.vol, post.vol * 1000, 0.02 * post.vol * 1000), baseA.vol.toFixed(0) + ' vs ' + (post.vol * 1000).toFixed(0) + ' mm3');
  const cfgPostPath = (await grab(/^asm-project\.json$/, 1, () => click('b-config')))[0];
  const cfgPost = JSON.parse(fs.readFileSync(cfgPostPath, 'utf8'));
  check('dowel: settings round-trip through the project document independently from the stand',
    cfgPost.connectors && cfgPost.connectors.dowel && cfgPost.connectors.dowel.enabled === true &&
    cfgPost.connectors.dowel.diameter_mm === 6 && cfgPost.connectors.dowel.depth_mm === 3 && cfgPost.connectors.dowel.base_diameter_mm === 44 &&
    cfgPost.connectors.dowel.az_deg === 0 && cfgPost.connectors.dowel.el_deg === 90 && cfgPost.connectors.dowel.axis === 'com' &&
    cfgPost.connectors.dowel.offset_u_mm === 0 && cfgPost.connectors.dowel.offset_v_mm === 0 &&
    cfgPost.fit && !('trim' in cfgPost.fit) && cfgPost.fit.ligands[0].trim && cfgPost.fit.ligands[0].trim.enabled === false && cfgPost.fit.ligands[0].trim.receptor_share === 0.5 && cfgPost.fit.ligands[0].trim.fillet_mm === 1.5 &&
    cfgPost.stand && cfgPost.stand.enabled === true,
    JSON.stringify(cfgPost.connectors && cfgPost.connectors.dowel));

  // ---- trim + dowel: SDF half changes, stays closed, metadata matches exported geometry ----------
  await tab('fit');
  const trimDowelBase = await page.evaluate(() => {
    const a = window.__asm, e = a.exportData('halfB');
    window.__trimDowelHalfB = Array.from(e.triangles);
    return { nT: e.info.triangles, open: e.info.open, trim: a.derived.fit.trim.active, correction: a.runtime.trimCorrection === null };
  });
  await setChk('c-trim', true);
  await sleep(60);
  const trimDowelChange = await page.evaluate(() => {
    const a = window.__asm, e = a.exportData('halfB'), base = window.__trimDowelHalfB;
    let maxDiff = 0;
    const n = Math.min(base.length, e.triangles.length);
    for (let i = 0; i < n; i++) maxDiff = Math.max(maxDiff, Math.abs(base[i] - e.triangles[i]));
    return { trim: a.derived.fit.trim.active, correction: a.runtime.trimCorrection !== null, countChanged: e.info.triangles !== base.length / 9, maxDiff, open: e.info.open, nT: e.info.triangles };
  });
  check('trim + dowel: SDF half geometry changes while staying closed and valid', trimDowelBase.trim === false && trimDowelBase.correction === true && trimDowelChange.trim === true && trimDowelChange.correction === true && (trimDowelChange.countChanged || trimDowelChange.maxDiff > 0.01) && trimDowelChange.open === 0 && trimDowelChange.nT > 0, JSON.stringify({ base: trimDowelBase, change: trimDowelChange }).slice(0, 300));
  const trimMeta = await metaVsExport(['halfA', 'halfB', 'dowelBase']);
  check('trim + dowel: metadata dims match the trimmed exported geometry', metaDimsOk(trimMeta) && trimMeta.halfA.volume > 0 && trimMeta.halfB.volume > 0 && trimMeta.dowelBase.volume > 0, JSON.stringify(trimMeta).slice(0, 300));
  await tab('output');
  const trimHalfPath = (await grab(/^receptor_6w63_halfA_holes_post_fit_.*\.stl$/, 1, () => click('b-stl-a')))[0];
  const trimHalf = analyse(readSTL(trimHalfPath));
  check('trim + dowel: exported SDF half stays closed and valid', trimHalf.open === 0 && trimHalf.vol > 0 && trimHalf.nT > 0, JSON.stringify({ trimN: trimHalf.nT, baseN: halfPost.nT, trimVol: trimHalf.vol.toFixed(1), baseVol: halfPost.vol.toFixed(1) }).slice(0, 240));
  const trimBasePath = (await grab(/^post_base_.*\.stl$/, 1, () => click('b-post-base')))[0];
  const trimDowelBaseTris = analyse(readSTL(trimBasePath));
  check('trim + dowel: exported base stays closed on the bed and matches metadata volume', trimDowelBaseTris.open === 0 && near(trimDowelBaseTris.z0, 0, 1e-3) && near(trimDowelBaseTris.vol, trimMeta.dowelBase.volume, 1e-6 * trimDowelBaseTris.vol), JSON.stringify({ open: trimDowelBaseTris.open, vol: trimDowelBaseTris.vol.toFixed(1), meta: trimMeta.dowelBase.volume.toFixed(1) }).slice(0, 200));
  await tab('fit');
  await setChk('c-trim', false);
  await sleep(60);
  const trimDowelOff = await page.evaluate(() => ({ trim: window.__asm.derived.fit.trim.active, correction: window.__asm.runtime.trimCorrection === null }));
  check('disabling trim clears the correction before continuing', trimDowelOff.trim === false && trimDowelOff.correction === true, JSON.stringify(trimDowelOff));

  // ---- legacy asm-config-1 migration through the import dialog ---------------------------
  const v1Path = path.join(archive, 'legacy-asm-config-1.json');
  fs.writeFileSync(v1Path, JSON.stringify({
    format: 'asm-config-1', scale_mm_per_angstrom: 1.1, target_clearance_mm: 0.25,
    fit: { ligand_scale: 0.9, ligand_offset_mm: 0.2, pocket_offset_mm: 0.35 },
    pose: { translate_mm: [1, 0, 0], rotate_deg: [0, 0, 15] },
    ligands: [{ name: 'X77', scale: 0.9, offset: 0.2, pose: { translate_mm: [1, 0, 0], rotate_deg: [0, 0, 15] } }],
    selected: 0,
    stand: {
      enabled: true, type: 'shape', az_deg: 20, el_deg: 85, axis: 'mid',
      post: { dia_mm: 7, depth_mm: 4, gap_mm: 0.2, base_dia_mm: 46, base_thk_mm: 4 },
      offset_x_mm: 1, offset_y_mm: 2, platform_frac: 0.5, smooth_mm: 1.5, lift_mm: 18,
      base_height_mm: 4, base_radius_mm: 36, stem_diameter_mm: 12, support_radius_mm: 28,
      support_thickness_mm: 4, clearance_mm: 0.3,
    },
    holes: { depth_mm: 3, gap_mm: 0.2, enabled: true, face_down: false },
    split: { enabled: true, normal: [1, 0, 0], d_mm: 3.0418, explode_mm: 2 },
    magnets: [],
    printer: { model: 'Prusa MK4', bed_mm: [250, 210, 220], nozzle_mm: 0.6 },
  }));
  await (await page.$('#f-config')).uploadFile(v1Path);
  await page.waitForFunction(() => window.__asm.state.project.fit.scale === 1.1 && window.__asm.state.project.manufacturing.printer === 'mk4', { timeout: 15000 });
  const v1 = await page.evaluate(() => {
    const a = window.__asm, s = a.state, p = s.project;
    return {
      fit: p.fit, stand: p.stand, dowel: p.connectors.dowel, man: p.manufacturing, view: s.view,
      az: p.split.az, el: p.split.el, dMm: a.splitPlane().d * p.fit.scale,
      ui: { hd: document.getElementById('r-hd').value, holes: document.getElementById('c-holes').checked, fd: document.getElementById('c-facedown').checked },
      outputs: a.derived.outputs.find((o) => o.id === 'dowelBase').available,
    };
  });
  check('v1 migration: fit, pose, pocket and selection are restored',
    near(v1.fit.target, 0.25, 1e-9) && near(v1.fit.pocketOffset, 0.35, 1e-9) &&
    near(v1.fit.ligands[0].scale, 0.9, 1e-9) && near(v1.fit.ligands[0].offset, 0.2, 1e-9) &&
    v1.fit.ligands[0].pose.t[0] === 1 && v1.fit.ligands[0].pose.r[2] === 15 &&
    !('trim' in v1.fit) && v1.fit.ligands.every((lf) => lf.trim && lf.trim.enabled === false && lf.trim.receptorShare === 0.5 && lf.trim.fillet === 1.5),
    JSON.stringify({ pocket: v1.fit.pocketOffset, pose: v1.fit.ligands[0].pose, trims: v1.fit.ligands.map((lf) => lf.trim) }));
  check('v1 migration: shape stand, holes, printer and split plane are restored',
    v1.stand.enabled === true && v1.stand.axis === 'mid' && near(v1.stand.az, 20, 1e-9) && v1.dowel.enabled === false &&
    v1.dowel.az === 0 && v1.dowel.el === 90 && v1.dowel.axis === 'com' && v1.dowel.offU === 0 && v1.dowel.offV === 0 &&
    !('showColor' in v1.view) && v1.view.colorMode === 'clearance' && v1.view.projection === 'perspective' && v1.view.autoRotate === false &&
    v1.man.printer === 'mk4' && v1.man.bed.join() === '250,210,220' && v1.man.nozzle === 0.6 && v1.man.faceDown === false &&
    near(v1.az, 0, 1e-9) && near(v1.el, 0, 1e-9) && near(v1.dMm, 3.0418, 0.01) && near(v1.view.explode, 2, 1e-9) &&
    v1.ui.hd === '3' && v1.ui.holes === true && v1.ui.fd === false && v1.outputs === false,
    JSON.stringify({ man: v1.man, ui: v1.ui, dMm: v1.dMm }));

  // ---- imported stand offsets ±50 mm expand the ±40 sliders dynamically -------------------
  const offsetDoc = await page.evaluate(() => {
    const a = window.__asm;
    const doc = a.actions.buildProjectDocument();
    doc.stand.enabled = true;
    doc.stand.offset_u_mm = 50;
    doc.stand.offset_v_mm = -50;
    doc.split.enabled = true;
    return doc;
  });
  const offsetPath = path.join(archive, 'stand-offsets.json');
  fs.writeFileSync(offsetPath, JSON.stringify(offsetDoc));
  await (await page.$('#f-config')).uploadFile(offsetPath);
  await page.waitForFunction(() => window.__asm.state.project.stand.offU === 50 && window.__asm.state.project.stand.offV === -50, { timeout: 15000 });
  await tab('stand');
  const sliders = await page.evaluate(() => {
    const get = (id) => { const el = document.getElementById(id); return { min: parseFloat(el.min), max: parseFloat(el.max), value: parseFloat(el.value), text: document.getElementById('o-' + id.slice(2)).textContent }; };
    return { ou: get('r-s-ou'), ov: get('r-s-ov'), state: { offU: window.__asm.state.project.stand.offU, offV: window.__asm.state.project.stand.offV } };
  });
  check('imported stand offsets ±50 mm expand the ±40 sliders dynamically without clamping state', sliders.state.offU === 50 && sliders.state.offV === -50 && sliders.ou.value === 50 && sliders.ov.value === -50 && sliders.ou.min === -40 && sliders.ou.max === 55 && sliders.ov.min === -55 && sliders.ov.max === 40 && sliders.ou.text.includes('50.0') && sliders.ov.text.includes('-50.0'), JSON.stringify(sliders));

  // ---- resizable / collapsible side panels -----------------------------------------------
  const lay = () => page.evaluate(() => {
    const L = document.querySelector('.panel.left'), R = document.querySelector('.panel.right'), st = document.getElementById('stage');
    return { left: L.offsetWidth, right: R.offsetWidth, stage: st.clientWidth,
             lHidden: getComputedStyle(L).visibility === 'hidden', rHidden: getComputedStyle(R).visibility === 'hidden' };
  });
  const grip = (id) => page.$eval('#' + id, (el) => { const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + 140 }; });
  const lay0 = await lay();
  await page.click('#rz-left'); await sleep(200);
  const lay1 = await lay();
  check('layout: collapsing the left sidebar gives its space to the view', lay1.lHidden && lay1.stage >= lay0.stage + 200, 'stage ' + lay0.stage + ' -> ' + lay1.stage);
  await page.click('#rz-left'); await sleep(200);
  const lay2 = await lay();
  check('layout: clicking again expands the sidebar', !lay2.lHidden && near(lay2.stage, lay0.stage, 2), 'stage ' + lay2.stage);
  let g = await grip('rz-left');
  await page.mouse.move(g.x, g.y); await page.mouse.down(); await page.mouse.move(g.x + 90, g.y, { steps: 8 }); await page.mouse.up(); await sleep(200);
  const lay3 = await lay();
  check('layout: dragging the divider widens the left sidebar', Math.abs(lay3.left - (lay2.left + 90)) <= 3 && lay3.stage < lay2.stage, 'left ' + lay2.left + ' -> ' + lay3.left);
  g = await grip('rz-right');
  await page.mouse.move(g.x, g.y); await page.mouse.down(); await page.mouse.move(g.x - 70, g.y, { steps: 8 }); await page.mouse.up(); await sleep(200);
  const lay4 = await lay();
  check('layout: the right divider works the same way', Math.abs(lay4.right - (lay3.right + 70)) <= 3, 'right ' + lay3.right + ' -> ' + lay4.right);
  await page.click('#rz-right'); await sleep(200);
  const lay5 = await lay();
  check('layout: the right sidebar collapses as well', lay5.rHidden && lay5.stage >= lay4.stage + 200, 'stage ' + lay4.stage + ' -> ' + lay5.stage);
  await page.click('#rz-right'); await sleep(200);
  await page.reload({ waitUntil: 'load' });
  await waitBoot();
  await sleep(400);
  const lay6 = await lay();
  check('layout: both widths come back after a reload', Math.abs(lay6.left - lay4.left) <= 2 && Math.abs(lay6.right - lay4.right) <= 2, JSON.stringify({ left: [lay4.left, lay6.left], right: [lay4.right, lay6.right] }));
  // reloading the model-free page returns to the welcome/empty state
  const boot2 = await page.evaluate(() => {
    const w = document.getElementById('welcome');
    return { ready: window.__asm.ready, welcomeHidden: w.hidden, welcomeDisplay: getComputedStyle(w).display, gizmoHidden: document.getElementById('gizmo-bar').hidden, title: document.title, panel: window.__asm.state.session.panel, activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '' };
  });
  check('reload resets the model-free session back to the welcome state and default import tab', boot2.ready === false && boot2.welcomeHidden === false && boot2.welcomeDisplay !== 'none' && boot2.gizmoHidden === true && boot2.title.includes('装配检具') && boot2.panel === 'import' && boot2.activeTab === 'import', JSON.stringify(boot2));

  // ---- drag-and-drop routing: .blob -> model, .json -> project, .stl -> external parts -----
  const fixtureB64 = fs.readFileSync(singleBlob).toString('base64');
  await page.evaluate(({ b64, name }) => {
    const bin = atob(b64), arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    const dt = new DataTransfer();
    dt.items.add(new File([arr], name, { type: 'application/octet-stream' }));
    document.getElementById('stage').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, { b64: fixtureB64, name: '6w63-x77.blob' });
  await waitReady();
  const dropBlob = await page.evaluate(() => ({ names: [window.__asm.model.receptor.name, window.__asm.model.ligands[0].name], welcomeHidden: document.getElementById('welcome').hidden, msg: document.getElementById('st-msg').textContent, panel: window.__asm.state.session.panel, activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '', modelInfo: document.getElementById('import-model-info').textContent }));
  check('drag-and-drop .blob routes to model loading, switches to fit and hides the welcome overlay', dropBlob.names.join('/') === '6W63/X77' && dropBlob.welcomeHidden === true && dropBlob.panel === 'fit' && dropBlob.activeTab === 'fit' && dropBlob.modelInfo.includes('6W63') && dropBlob.modelInfo.includes('ASM1'), JSON.stringify({ names: dropBlob.names, panel: dropBlob.panel, active: dropBlob.activeTab }).slice(0, 240));
  const projDropText = await page.evaluate(() => {
    const a = window.__asm;
    const doc = a.actions.buildProjectDocument();
    doc.fit.scale_mm_per_angstrom = 1.3;
    doc.fit.pocket_offset_mm = 0.15;
    return JSON.stringify(doc);
  });
  await page.evaluate((text) => {
    const dt = new DataTransfer();
    dt.items.add(new File([text], 'proj.json', { type: 'application/json' }));
    document.getElementById('stage').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, projDropText);
  await page.waitForFunction(() => window.__asm.state.project.fit.scale === 1.3 && window.__asm.state.project.fit.pocketOffset === 0.15, { timeout: 15000 });
  const dropJson = await page.evaluate(() => ({ scale: window.__asm.state.project.fit.scale, pocket: window.__asm.state.project.fit.pocketOffset, msg: document.getElementById('st-msg').textContent, welcomeHidden: document.getElementById('welcome').hidden, panel: window.__asm.state.session.panel, activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '' }));
  check('drag-and-drop .json routes to project import and keeps the active tab', dropJson.scale === 1.3 && near(dropJson.pocket, 0.15, 1e-9) && dropJson.msg.includes('已导入工程') && dropJson.welcomeHidden === true && dropJson.panel === 'fit' && dropJson.activeTab === 'fit', JSON.stringify(dropJson));
  const stlB64 = makeTriStlBytes().toString('base64');
  await page.evaluate((b64) => {
    const bin = atob(b64), arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    const dt = new DataTransfer();
    dt.items.add(new File([arr], 'part.stl', { type: 'model/stl' }));
    document.getElementById('stage').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, stlB64);
  await page.waitForFunction(() => window.__asm.state.session.imports.length === 1, { timeout: 15000 });
  await tab('import');
  const importInfo = await page.evaluate(() => ({ activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '', info: document.getElementById('import-model-info').textContent, row: document.querySelectorAll('#import-list .mag[data-imp-id]').length, left: document.querySelectorAll('.panel.left #import-list').length }));
  check('import tab displays model info and the external part row after drag-and-drop', importInfo.activeTab === 'import' && importInfo.info.includes('ASM1') && importInfo.info.includes('6W63') && importInfo.info.includes('74153 顶点') && importInfo.info.includes('X77') && importInfo.row === 1 && importInfo.left === 0, JSON.stringify(importInfo).slice(0, 260));
  const stlInitial = await page.evaluate(() => {
    const a = window.__asm, im = a.state.session.imports[0], row = document.querySelector('#import-list .mag[data-imp-id="1"]');
    const mats = [];
    im.obj.traverse((o) => { if (o.isMesh && o.material) mats.push(Array.isArray(o.material) ? o.material[0] : o.material); });
    const m = mats[0];
    return {
      name: im.name, list: document.getElementById('import-list').textContent, welcomeHidden: document.getElementById('welcome').hidden,
      panel: a.state.session.panel, activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '',
      color: { state: im.color, input: row ? row.querySelector('.imp-color').value : '', mat: m && m.color ? m.color.getHexString() : '' },
      opacity: { state: im.opacity, input: row ? parseFloat(row.querySelector('.imp-opacity').value) : null, mat: m ? m.opacity : null, transparent: m ? !!m.transparent : null, depthWrite: m ? m.depthWrite : null },
      wire: { state: !!im.wireframe, input: row && row.querySelector('.imp-wire input') ? row.querySelector('.imp-wire input').checked : null, mat: m ? !!m.wireframe : null },
      styleControls: !!(row && row.querySelector('.imp-color') && row.querySelector('.imp-opacity') && row.querySelector('.imp-wire input')),
      styleInLeft: !!document.querySelector('.panel.left .imp-style'),
    };
  });
  check('drag-and-drop .stl/.3mf/.obj routes to external parts with style controls matching the scene material', stlInitial.name === 'part.stl' && stlInitial.list.includes('part.stl') && stlInitial.welcomeHidden === true && stlInitial.panel === 'import' && stlInitial.activeTab === 'import' && stlInitial.color.state === '#2ed1c2' && stlInitial.color.input.toLowerCase() === '#2ed1c2' && stlInitial.color.mat === '2ed1c2' && near(stlInitial.opacity.state, 1, 1e-9) && stlInitial.opacity.mat === 1 && stlInitial.opacity.transparent === false && stlInitial.opacity.depthWrite === true && stlInitial.wire.state === false && stlInitial.wire.input === false && stlInitial.wire.mat === false && stlInitial.styleControls && !stlInitial.styleInLeft, JSON.stringify(stlInitial).slice(0, 360));
  await page.evaluate(() => {
    const set = (sel, value, ev) => { const el = document.querySelector(sel); el.value = value; el.dispatchEvent(new Event(ev, { bubbles: true })); };
    set('#import-list .mag[data-imp-id="1"] .imp-color', '#ff00aa', 'input');
    set('#import-list .mag[data-imp-id="1"] .imp-opacity', '0.45', 'input');
    const wire = document.querySelector('#import-list .mag[data-imp-id="1"] .imp-wire input');
    wire.click();
  });
  await sleep(60);
  const stlStyled = await page.evaluate(() => {
    const a = window.__asm, im = a.state.session.imports[0], row = document.querySelector('#import-list .mag[data-imp-id="1"]');
    const mats = [];
    im.obj.traverse((o) => { if (o.isMesh && o.material) mats.push(Array.isArray(o.material) ? o.material[0] : o.material); });
    const m = mats[0];
    return {
      state: { color: im.color, opacity: im.opacity, wireframe: im.wireframe },
      mat: { color: m.color.getHexString(), opacity: m.opacity, transparent: !!m.transparent, depthWrite: m.depthWrite, wireframe: !!m.wireframe },
      inputs: { color: row.querySelector('.imp-color').value.toLowerCase(), opacity: parseFloat(row.querySelector('.imp-opacity').value), wire: row.querySelector('.imp-wire input').checked },
    };
  });
  check('external style controls update state, scene material and row inputs', stlStyled.state.color === '#ff00aa' && near(stlStyled.state.opacity, 0.45, 1e-9) && stlStyled.state.wireframe === true && stlStyled.mat.color === 'ff00aa' && near(stlStyled.mat.opacity, 0.45, 1e-9) && stlStyled.mat.transparent === true && stlStyled.mat.depthWrite === false && stlStyled.mat.wireframe === true && stlStyled.inputs.color === '#ff00aa' && near(stlStyled.inputs.opacity, 0.45, 1e-9) && stlStyled.inputs.wire === true, JSON.stringify(stlStyled));
  await page.evaluate(() => { document.querySelector('#import-list .mag[data-imp-id="1"] button[data-act="vis"]').click(); });
  await sleep(40);
  const stlHidden = await page.evaluate(() => ({ visible: window.__asm.state.session.imports[0].visible, objVisible: window.__asm.state.session.imports[0].obj.visible, label: document.querySelector('#import-list .mag[data-imp-id="1"] button[data-act="vis"]').textContent }));
  await page.evaluate(() => { document.querySelector('#import-list .mag[data-imp-id="1"] button[data-act="vis"]').click(); });
  const stlShown = await page.evaluate(() => ({ visible: window.__asm.state.session.imports[0].visible, objVisible: window.__asm.state.session.imports[0].obj.visible, label: document.querySelector('#import-list .mag[data-imp-id="1"] button[data-act="vis"]').textContent }));
  check('external visibility button toggles the scene object and label', stlHidden.visible === false && stlHidden.objVisible === false && stlHidden.label === '显示' && stlShown.visible === true && stlShown.objVisible === true && stlShown.label === '隐藏', JSON.stringify({ hidden: stlHidden, shown: stlShown }));

  // ---- loading a model at run time through window.__asm.loadBundle -----------------------
  await page.evaluate(async (b64) => { await window.__asm.loadBundle(b64); }, fixtureB64);
  await waitReady();
  await sleep(120);
  const sReload = await snap();
  const apiReset = await page.evaluate(() => ({ welcomeHidden: document.getElementById('welcome').hidden, imports: window.__asm.state.session.imports.length, scale: window.__asm.state.project.fit.scale, panel: window.__asm.state.session.panel, activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '', modelInfo: document.getElementById('import-model-info').textContent }));
  check('loadBundle(base64) resets project/imports, switches to fit and hides the welcome overlay', apiReset.welcomeHidden === true && apiReset.imports === 0 && apiReset.scale === 1 && apiReset.panel === 'fit' && apiReset.activeTab === 'fit' && apiReset.modelInfo.includes('6W63') && near(sReload.minClear, s0.minClear, 1e-6) && sReload.names[0] === '6W63', JSON.stringify(apiReset).slice(0, 260) + ' clear ' + sReload.minClear.toFixed(4));
  // dirty the session, then reload the same bundle through the API: session resets
  await tab('fit');
  await setRange('r-px', 1);
  await clickSel('#split-presets [data-p="0"]');
  await click('b-auto-half');
  await page.evaluate(async (b64) => { await window.__asm.loadBundle(b64); }, fixtureB64);
  await waitReady();
  await sleep(120);
  const s7 = await snap();
  check('reloading the bundle resets the session', s7.magnets === 0 && !s7.splitOn && s7.pocket === 0 && s7.pose[0] === 0 && near(s7.minClear, s0.minClear, 1e-6) && s7.names[0] === '6W63', 'magnets ' + s7.magnets + ' clear ' + s7.minClear.toFixed(4));
  check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));

  // ---- model-load failure shows the fatal overlay (separate page with its own error sink) --
  {
    const badFile = path.join(archive, 'bad.blob');
    fs.writeFileSync(badFile, 'definitely not a model bundle');
    const pFatal = await browser.newPage(), errorsFatal = [];
    await pFatal.setViewport({ width: 1440, height: 900 });
    watch(pFatal, errorsFatal);
    await pFatal.goto('file://' + html, { waitUntil: 'load' });
    await waitBoot(pFatal);
    await (await pFatal.$('#f-blob')).uploadFile(badFile);
    await pFatal.waitForFunction(() => !document.getElementById('fatal').hidden && document.getElementById('fatal').textContent.includes('加载失败'), { timeout: 15000 });
    const fatal = await pFatal.evaluate(() => ({ hidden: document.getElementById('fatal').hidden, text: document.getElementById('fatal').textContent, ready: window.__asm.ready, welcomeHidden: document.getElementById('welcome').hidden, msg: document.getElementById('st-msg').textContent }));
    check('invalid model load shows the fatal overlay and keeps the viewer model-free', !fatal.hidden && fatal.text.includes('加载失败') && fatal.ready === false && fatal.welcomeHidden === false && fatal.msg.includes('模型数据导入失败'), JSON.stringify({ text: fatal.text.slice(0, 80), ready: fatal.ready, welcomeHidden: fatal.welcomeHidden, msg: fatal.msg }));
    await pFatal.close();
  }

  // ---- several ligands (second page, same model-free viewer loading the multi fixture) ----
  if (multiBlob) {
    const p2 = await browser.newPage(), errors2 = [];
    await p2.setViewport({ width: 1440, height: 900 });
    watch(p2, errors2);
    await p2.goto('file://' + html, { waitUntil: 'load' });
    await waitBoot(p2);
    const multiBoot = await p2.evaluate(() => ({ ready: window.__asm.ready, welcomeHidden: document.getElementById('welcome').hidden }));
    check('multi page also boots model-free with the welcome overlay', multiBoot.ready === false && multiBoot.welcomeHidden === false, JSON.stringify(multiBoot));
    await uploadFixture(multiBlob, p2);
    const mBoot = await p2.evaluate(() => ({ ready: window.__asm.ready, welcomeHidden: document.getElementById('welcome').hidden, title: document.title, panel: window.__asm.state.session.panel, activeTab: document.querySelector('.tab.on') ? document.querySelector('.tab.on').dataset.tab : '', info: document.getElementById('import-model-info').textContent }));
    check('multi fixture loads through the file input, switches to fit and hides the welcome overlay', mBoot.ready && mBoot.welcomeHidden === true && mBoot.title.includes('RECEPTOR') && mBoot.panel === 'fit' && mBoot.activeTab === 'fit' && mBoot.info.includes('ASM1') && mBoot.info.includes('RECEPTOR') && mBoot.info.includes('X77') && mBoot.info.includes('SPH') && mBoot.info.includes('162 顶点'), JSON.stringify({ ...mBoot, info: undefined }));
    const m0 = await p2.evaluate(() => {
      const a = window.__asm, rt = a.runtime;
      return {
        n: a.model.ligands.length,
        names: a.model.ligands.map((l) => l.name),
        roles: a.model.ligands.map((l) => l.role),
        verts: rt.ligands.map((L) => L.n),
        clear: a.derived.fit.ligands.map((o) => o.minClear),
        worst: a.derived.fit.minClear,
        sel: a.state.session.selectedLigand,
        rows: document.querySelectorAll('#lig-list .lig-row').length,
        chips: document.querySelectorAll('#lig-chips button').length,
        buttons: Array.from(document.querySelectorAll('#lig-export button')).map((b) => b.dataset.k).join(','),
        title: document.title,
        brandSub: document.getElementById('brand-sub').textContent,
        tableHidden: document.getElementById('lig-table').hidden,
        verdicts: document.querySelectorAll('.verdict').length,
        gizmoTarget: document.getElementById('gizmo-target').textContent,
      };
    });
    check('two ligands: names, roles and sizes', m0.n === 2 && m0.names.join() === 'X77,SPH' && m0.roles.join() === '配体,辅因子' && m0.verts.join() === '2453,162', m0.names.join('/') + ' ' + m0.roles.join('/') + ' ' + m0.verts.join('/'));
    check('two ligands: clearances are tracked per ligand and the worst is shown', near(m0.clear[0], -0.680, 0.005) && near(m0.clear[1], 1.465, 0.01) && near(m0.worst, m0.clear[0], 1e-9), m0.clear.map((v) => v.toFixed(3)).join(' / '));
    check('two ligands: list, chips, table and export buttons', m0.rows === 2 && m0.chips === 2 && m0.buttons === '0,1,all' && !m0.tableHidden && m0.title.includes('X77') && m0.title.includes('SPH') && m0.brandSub.includes('X77') && m0.verdicts === 3 && m0.gizmoTarget.includes('X77'), m0.buttons + ' | ' + m0.title + ' | ' + m0.gizmoTarget);

    // multi-ligand per-ligand trim: controls act on the selected ligand; switching preserves each ligand's trim
    const lig1PosBefore = await p2.evaluate(() => Array.from(window.__asm.runtime.ligands[1].positions));
    await p2.evaluate(() => {
      const a = window.__asm;
      window.__multiTrimBase = {
        rec: Array.from(a.exportData('receptor').triangles),
        l0: Array.from(a.exportData('ligand:0').triangles),
        l1: Array.from(a.exportData('ligand:1').triangles),
        l1pos: Array.from(a.runtime.ligands[1].positions),
      };
    });
    const mTrimBase = await p2.evaluate(() => {
      const a = window.__asm;
      return {
        selected: a.state.session.selectedLigand, noGlobalTrim: !('trim' in a.state.project.fit),
        ligand0: JSON.parse(JSON.stringify(a.state.project.fit.ligands[0].trim)),
        ligand1: JSON.parse(JSON.stringify(a.state.project.fit.ligands[1].trim)),
        checked: document.getElementById('c-trim').checked, share: document.getElementById('r-trim-share').value, fillet: document.getElementById('r-trim-fillet').value,
        info: document.getElementById('trim-info').textContent, infoState: document.getElementById('trim-info').dataset.s,
        title: document.getElementById('h-trim-title').textContent, active: a.derived.fit.trim.active,
      };
    });
    check('multi-ligand trim controls start disabled per ligand with selected title', mTrimBase.selected === 0 && mTrimBase.noGlobalTrim && mTrimBase.active === false && mTrimBase.ligand0.enabled === false && mTrimBase.ligand1.enabled === false && mTrimBase.checked === false && mTrimBase.share === '50' && mTrimBase.fillet === '1.5' && mTrimBase.info === '' && mTrimBase.infoState === 'idle' && mTrimBase.title.includes('X77'), JSON.stringify(mTrimBase).slice(0, 260));
    await setChk('c-trim', true, p2);
    await sleep(60);
    const mTrim = await p2.evaluate(() => {
      const a = window.__asm, base = window.__multiTrimBase;
      const diff = (cur, old) => { let d = 0; const n = Math.min(cur.length, old.length); for (let i = 0; i < n; i++) d = Math.max(d, Math.abs(cur[i] - old[i])); return d; };
      const pos1 = a.runtime.ligands[1].positions;
      return {
        active: a.derived.fit.trim.active, recV: a.derived.fit.trim.receptorVertices, ligV: a.derived.fit.trim.ligandVertices,
        maxR: a.derived.fit.trim.maxReceptorMm, maxL: a.derived.fit.trim.maxLigandMm,
        clear: a.derived.fit.ligands.map((l) => l.minClear), clear0: a.derived.fit.minClear,
        info: document.getElementById('trim-info').textContent, infoState: document.getElementById('trim-info').dataset.s,
        infoRows: Object.fromEntries(Array.from(document.querySelectorAll('#trim-info .stat-table > div')).map((r) => [r.querySelector('dt').textContent, r.querySelector('dd').textContent])),
        ligand0: JSON.parse(JSON.stringify(a.state.project.fit.ligands[0].trim)),
        ligand1: JSON.parse(JSON.stringify(a.state.project.fit.ligands[1].trim)),
        lsum: a.derived.fit.trim.ligands.map((l) => ({ active: l.active, receptorShare: l.receptorShare, fillet: l.fillet, recV: l.receptorVertices, ligV: l.ligandVertices })),
        lig1Same: pos1.every((v, i) => v === base.l1pos[i]),
        diffRec: diff(a.exportData('receptor').triangles, base.rec),
        diffL0: diff(a.exportData('ligand:0').triangles, base.l0),
        diffL1: diff(a.exportData('ligand:1').triangles, base.l1),
        title: document.getElementById('h-trim-title').textContent,
      };
    });
    check('multi-ligand trim deforms only the overlapping ligand and lists combined stats', mTrim.active && mTrim.recV === 1820 && mTrim.ligV === 1687 && near(mTrim.maxR, 0.56195, 1e-4) && near(mTrim.maxL, 0.53807, 1e-4) && near(mTrim.clear[0], 0.2, 1e-6) && near(mTrim.clear[1], m0.clear[1], 1e-6) && near(mTrim.clear0, mTrim.clear[0], 1e-9) && mTrim.infoRows['受体削除'] === '1820 点' && mTrim.infoRows['配体削除'] === '1687 点' && mTrim.infoState === 'ok' && mTrim.ligand0.enabled === true && mTrim.ligand0.receptorShare === 0.5 && mTrim.ligand0.fillet === 1.5 && mTrim.ligand1.enabled === false && mTrim.ligand1.receptorShare === 0.5 && mTrim.ligand1.fillet === 1.5 && mTrim.lsum[0].active === true && mTrim.lsum[1].active === false && mTrim.lsum[1].recV === 0 && mTrim.lig1Same && mTrim.diffRec > 0.05 && mTrim.diffL0 > 0.05 && mTrim.diffL1 < 1e-9 && mTrim.title.includes('X77'), JSON.stringify(mTrim).slice(0, 360));

    // switching to ligand 1 shows its own unchecked/default trim and empty info; title/controls follow the selection
    await p2.evaluate(() => { document.querySelector('#lig-chips button[data-k="1"]').click(); });
    await sleep(80);
    const mLig1 = await p2.evaluate(() => {
      const a = window.__asm;
      return {
        selected: a.state.session.selectedLigand, checked: document.getElementById('c-trim').checked,
        share: document.getElementById('r-trim-share').value, fillet: document.getElementById('r-trim-fillet').value,
        info: document.getElementById('trim-info').textContent, infoState: document.getElementById('trim-info').dataset.s,
        title: document.getElementById('h-trim-title').textContent,
        ligand0: JSON.parse(JSON.stringify(a.state.project.fit.ligands[0].trim)),
        ligand1: JSON.parse(JSON.stringify(a.state.project.fit.ligands[1].trim)),
        topActive: a.derived.fit.trim.active,
      };
    });
    check('switching to ligand 1 shows per-ligand controls, title and idle info while ligand 0 trim is retained', mLig1.selected === 1 && mLig1.checked === false && mLig1.share === '50' && mLig1.fillet === '1.5' && mLig1.info === '' && mLig1.infoState === 'idle' && mLig1.title.includes('SPH') && !mLig1.title.includes('X77') && mLig1.ligand0.enabled === true && mLig1.ligand0.receptorShare === 0.5 && mLig1.ligand0.fillet === 1.5 && mLig1.ligand1.enabled === false && mLig1.topActive === true, JSON.stringify(mLig1).slice(0, 280));

    // enable ligand 1 with different share/fillet; both ligand settings persist independently
    await setChk('c-trim', true, p2);
    await setRange('r-trim-share', 30, p2);
    await setRange('r-trim-fillet', 2, p2);
    await sleep(60);
    const mBoth = await p2.evaluate(() => {
      const a = window.__asm, base = window.__multiTrimBase;
      const diff = (cur, old) => { let d = 0; const n = Math.min(cur.length, old.length); for (let i = 0; i < n; i++) d = Math.max(d, Math.abs(cur[i] - old[i])); return d; };
      return {
        selected: a.state.session.selectedLigand,
        ligand0: JSON.parse(JSON.stringify(a.state.project.fit.ligands[0].trim)),
        ligand1: JSON.parse(JSON.stringify(a.state.project.fit.ligands[1].trim)),
        active: a.derived.fit.trim.active,
        lsum: a.derived.fit.trim.ligands.map((l) => ({ active: l.active, receptorShare: l.receptorShare, fillet: l.fillet, recV: l.receptorVertices, ligV: l.ligandVertices })),
        infoRows: Object.fromEntries(Array.from(document.querySelectorAll('#trim-info .stat-table > div')).map((r) => [r.querySelector('dt').textContent, r.querySelector('dd').textContent])),
        infoState: document.getElementById('trim-info').dataset.s,
        diffRec: diff(a.exportData('receptor').triangles, base.rec),
        diffL0: diff(a.exportData('ligand:0').triangles, base.l0),
        diffL1: diff(a.exportData('ligand:1').triangles, base.l1),
      };
    });
    check('enabling ligand 1 trim with different share/fillet keeps independent per-ligand settings', mBoth.selected === 1 && mBoth.ligand0.enabled === true && mBoth.ligand0.receptorShare === 0.5 && mBoth.ligand0.fillet === 1.5 && mBoth.ligand1.enabled === true && mBoth.ligand1.receptorShare === 0.3 && mBoth.ligand1.fillet === 2 && mBoth.active === true && mBoth.lsum[0].active === true && mBoth.lsum[0].receptorShare === 0.5 && mBoth.lsum[0].fillet === 1.5 && mBoth.lsum[1].active === true && mBoth.lsum[1].receptorShare === 0.3 && mBoth.lsum[1].fillet === 2 && mBoth.lsum[1].recV === 0 && mBoth.lsum[1].ligV === 0 && mBoth.infoRows['受体削除'] === '0 点' && mBoth.infoRows['配体削除'] === '0 点' && mBoth.infoRows['最大削除'] === '0.00 mm' && mBoth.infoState === 'ok' && mBoth.diffRec > 0.05 && mBoth.diffL0 > 0.05 && mBoth.diffL1 < 1e-9, JSON.stringify(mBoth).slice(0, 360));

    // switching back to ligand 0 retains its enabled 50%/1.5 controls and own info
    await p2.evaluate(() => { document.querySelector('#lig-chips button[data-k="0"]').click(); });
    await sleep(80);
    const mBack = await p2.evaluate(() => {
      const a = window.__asm;
      return {
        selected: a.state.session.selectedLigand, checked: document.getElementById('c-trim').checked,
        share: document.getElementById('r-trim-share').value, fillet: document.getElementById('r-trim-fillet').value,
        infoRows: Object.fromEntries(Array.from(document.querySelectorAll('#trim-info .stat-table > div')).map((r) => [r.querySelector('dt').textContent, r.querySelector('dd').textContent])),
        infoState: document.getElementById('trim-info').dataset.s,
        title: document.getElementById('h-trim-title').textContent,
        ligand1: JSON.parse(JSON.stringify(a.state.project.fit.ligands[1].trim)),
      };
    });
    check('switching back to ligand 0 restores its trim controls/info and keeps ligand 1 settings', mBack.selected === 0 && mBack.checked === true && mBack.share === '50' && mBack.fillet === '1.5' && mBack.infoRows['受体削除'] === '1820 点' && mBack.infoRows['配体削除'] === '1687 点' && mBack.infoRows['最大削除'] === '0.56 mm' && mBack.infoState === 'ok' && mBack.title.includes('X77') && mBack.ligand1.enabled === true && mBack.ligand1.receptorShare === 0.3 && mBack.ligand1.fillet === 2, JSON.stringify(mBack).slice(0, 280));

    await click('b-fit-reset', p2);
    await sleep(80);
    const mTrimReset = await p2.evaluate(() => {
      const a = window.__asm, base = window.__multiTrimBase;
      const diff = (cur, old) => { let d = 0; const n = Math.min(cur.length, old.length); for (let i = 0; i < n; i++) d = Math.max(d, Math.abs(cur[i] - old[i])); return d; };
      return {
        noGlobalTrim: !('trim' in a.state.project.fit), active: a.derived.fit.trim.active,
        clear: a.derived.fit.ligands.map((l) => l.minClear),
        trims: a.state.project.fit.ligands.map((l) => ({ ...l.trim })),
        info: document.getElementById('trim-info').textContent, infoState: document.getElementById('trim-info').dataset.s,
        checked: document.getElementById('c-trim').checked, share: document.getElementById('r-trim-share').value, fillet: document.getElementById('r-trim-fillet').value,
        title: document.getElementById('h-trim-title').textContent,
        diffRec: diff(a.exportData('receptor').triangles, base.rec),
        diffL0: diff(a.exportData('ligand:0').triangles, base.l0),
        diffL1: diff(a.exportData('ligand:1').triangles, base.l1),
      };
    });
    check('multi-ligand fit reset clears all ligand trims and restores both ligand clearances/exports', mTrimReset.noGlobalTrim && mTrimReset.active === false && mTrimReset.checked === false && mTrimReset.share === '50' && mTrimReset.fillet === '1.5' && mTrimReset.trims.every((t) => t.enabled === false && t.receptorShare === 0.5 && t.fillet === 1.5) && near(mTrimReset.clear[0], m0.clear[0], 1e-6) && near(mTrimReset.clear[1], m0.clear[1], 1e-6) && mTrimReset.info === '' && mTrimReset.infoState === 'idle' && mTrimReset.title.includes('X77') && mTrimReset.diffRec < 1e-9 && mTrimReset.diffL0 < 1e-9 && mTrimReset.diffL1 < 1e-9, JSON.stringify(mTrimReset).slice(0, 360));

    // multi output table default: receptor + both ligands, no ligands_all row
    await tab('output', p2);
    const mOut = await outputTable(p2);
    check('multi output table lists receptor + each ligand and no ligands_all row', mOut.ids === 'receptor,ligand:0,ligand:1' && mOut.verdictText === '3 件适配', mOut.ids + ' | ' + mOut.verdictText);
    await tab('fit', p2);

    // the sliders act on the selected ligand; switching must not move the plane or the magnets on it
    const g0 = await ligGeo(0, p2), g1 = await ligGeo(1, p2);
    await tab('split', p2);
    await clickSel('#split-presets [data-p="0"]', p2);
    await p2.evaluate(() => {
      const a = window.__asm, plane = a.splitPlane(), n = plane.normal, c = a.runtime.ligands[0].c, l = Math.hypot(n.x, n.y);
      const t1 = { x: n.y / l, y: -n.x / l, z: 0 };
      const t2 = { x: n.y * t1.z - n.z * t1.y, y: n.z * t1.x - n.x * t1.z, z: n.x * t1.y - n.y * t1.x };
      const k = plane.d - (c.x * n.x + c.y * n.y + c.z * n.z);
      a.actions.addPlanePair([c.x + n.x * k + t1.x * 6 + t2.x * 4, c.y + n.y * k + t1.y * 6 + t2.y * 4, c.z + n.z * k + t1.z * 6 + t2.z * 4]);
      a.refresh();
    });
    const fixed = () => p2.evaluate(() => { const a = window.__asm, p = a.splitPlane(); return { d: p.d, off: a.state.project.split.offset, mag: a.derived.magnets.map((m) => m.worldPos.slice()), n: a.derived.magnets.length }; });
    const f0 = await fixed();
    await clickSel('#lig-chips button[data-k="1"]', p2);
    await tab('fit', p2);
    await setRange('r-px', 1, p2);
    const g0b = await ligGeo(0, p2), g1b = await ligGeo(1, p2), f1 = await fixed();
    const sel = await p2.evaluate(() => ({ sel: window.__asm.state.session.selectedLigand, pose0: window.__asm.state.project.fit.ligands[0].pose.t[0], magnets: window.__asm.state.project.connectors.magnets.length, title: document.getElementById('h-fit-title').textContent, gizmoTarget: document.getElementById('gizmo-target').textContent }));
    check('selection: the pose slider moves only the selected ligand', near(g1b.centroid[0] - g1.centroid[0], 1, 0.005) && near(g0b.centroid[0], g0.centroid[0], 1e-6) && sel.sel === 1 && sel.pose0 === 0 && sel.title.includes('SPH') && sel.gizmoTarget.includes('SPH'), (g1b.centroid[0] - g1.centroid[0]).toFixed(4) + ' | ' + sel.title + ' | ' + sel.gizmoTarget);
    const moved = Math.max(Math.abs(f1.d - f0.d), ...f1.mag.flatMap((p, i) => p.map((v, j) => Math.abs(v - f0.mag[i][j]))));
    check('selection: the split plane and its magnets stay where they are', sel.magnets === 2 && f1.n === 2 && f1.off === f0.off && moved < 1e-9, 'largest movement ' + moved.toExponential(1) + ' A');
    await tab('split', p2);
    const fl = await p2.evaluate(() => {
      const a = window.__asm, d0 = a.splitPlane().d, f = a.derived.split.fracA;
      document.querySelector('#split-presets [data-p="flip"]').click();
      return { sum: a.splitPlane().d + d0, frac: a.derived.split.fracA + f };
    });
    check('flip: the same plane seen from the other side', near(fl.sum, 0, 1e-9) && near(fl.frac, 1, 1e-9), 'd + d(flipped) = ' + fl.sum.toExponential(1));
    await clickSel('#split-presets [data-p="0"]', p2);
    await tab('fit', p2);
    await setRange('r-px', 0, p2);
    await clickSel('#lig-chips button[data-k="0"]', p2);

    // split: volume share, structured fragment panel and table of ligand states
    await tab('split', p2);
    await clickSel('#split-presets [data-p="0"]', p2);
    await waitFragPanel("(panel) => !panel.textContent.includes('启用拆分后') && !panel.textContent.includes('正在检查')", p2);
    const sp = await p2.evaluate(() => ({ on: window.__asm.state.project.split.enabled, fraca: document.getElementById('m-fraca').textContent, rows: document.querySelectorAll('#lig-body tr').length, states: Array.from(document.querySelectorAll('#lig-body tr td:last-child')).map((x) => x.textContent), verdicts: document.querySelectorAll('.verdict').length, fragSides: document.querySelectorAll('#frag-panel .frag-side').length }));
    check('split: volume share shown, fragment panel rendered and table lists both ligands with their state', sp.on && /%$/.test(sp.fraca) && sp.rows === 2 && sp.states.join() === '有干涉,可装配' && sp.verdicts === 3 && sp.fragSides === 2, sp.fraca + ' ' + sp.states.join('/'));
    await clickSel('#split-presets [data-p="0"]', p2);

    // exports (always active: ligands + ligands_all)
    await tab('output', p2);
    const names = [/^ligand_x77_fit_.*\.stl$/, /^ligand_sph_fit_.*\.stl$/, /^ligands_all_fit_.*\.stl$/];
    const kButtons = ['0', '1', 'all'];
    const counts = [];
    for (let i = 0; i < 3; i++) {
      const file = (await grab(names[i], 1, () => clickSel('#lig-export [data-k="' + kButtons[i] + '"]', p2)))[0];
      counts.push(analyse(readSTL(file)).nT);
    }
    check('exports: one STL per ligand and all of them together', counts.join() === '4902,320,5222', counts.join(' / '));

    // project v2 round trip with two ligands and the plane magnets
    await tab('fit', p2);
    await clickSel('#lig-chips button[data-k="1"]', p2);
    await setRange('r-px', 1, p2);
    const cf = (await grab(/^asm-project\.json$/, 1, () => click('b-config', p2)))[0];
    const cfg2 = JSON.parse(fs.readFileSync(cf, 'utf8'));
    check('project: per-ligand fit, pose, selection and magnets', cfg2.format === 'asm-project' && cfg2.version === 2 &&
      cfg2.fit.ligands.length === 2 && cfg2.fit.ligands[1].name === 'SPH' &&
      cfg2.fit.ligands[1].pose.translate_mm[0] === 1 && cfg2.fit.ligands[0].pose.translate_mm[0] === 0 && cfg2.fit.selected === 1 &&
      cfg2.connectors.magnets.length === 2 && cfg2.connectors.magnets.every((m) => m.diameter_mm === 5 && m.thickness_mm === 2 && Array.isArray(m.uv_mm)),
      JSON.stringify(cfg2.fit.ligands.map((l) => l.pose.translate_mm)));
    await setRange('r-px', 0, p2);
    await clickSel('#lig-chips button[data-k="0"]', p2);
    await (await p2.$('#f-config')).uploadFile(cf);
    await p2.waitForFunction(() => window.__asm.state.session.selectedLigand === 1 && window.__asm.state.project.fit.ligands[1].pose.t[0] === 1, { timeout: 15000 });
    const back = await p2.evaluate(() => { const S = window.__asm.state; return { sel: S.session.selectedLigand, t0: S.project.fit.ligands[0].pose.t[0], t1: S.project.fit.ligands[1].pose.t[0], magnets: S.project.connectors.magnets.length }; });
    check('project: importing restores both poses, the selection and the magnets', back.sel === 1 && back.t1 === 1 && back.t0 === 0 && back.magnets === 2, JSON.stringify(back));
    check('two ligands: no console errors', errors2.length === 0, errors2.slice(0, 3).join(' | '));
  } else console.log('skip  multi-ligand checks (no multi-ligand blob given)');
} catch (err) {
  failed++;
  console.log('FAIL  test run aborted: ' + (err && err.stack ? err.stack : err));
} finally {
  await browser.close();
  fs.rmSync(dl, { recursive: true, force: true });
  fs.rmSync(archive, { recursive: true, force: true });
}
console.log(failed ? failed + ' check(s) failed' : 'all checks passed');
process.exit(failed ? 1 : 0);

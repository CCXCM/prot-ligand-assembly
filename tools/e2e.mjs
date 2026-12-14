// End-to-end regression test for the single-file viewer.
//
//   node tools/e2e.mjs [path/to/assembly-viewer.html] [path/to/viewer-with-several-ligands.html]
//
// Drives the viewer in headless Chromium, checks the numbers that matter (fit statistics, ligand pose,
// split, magnets, exported STL files) and fails on any console error. With a second argument (a viewer
// built from tests/fixtures/multiligand.blob) a second page checks the multi-ligand behaviour.
// CHROMIUM=/path/to/chrome overrides the browser binary.
import puppeteer from 'puppeteer-core';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const html = path.resolve(process.argv[2] || 'assembly-viewer.html');
const multiHtml = process.argv[3] ? path.resolve(process.argv[3]) : null;
const dl = fs.mkdtempSync(path.join(os.tmpdir(), 'asm-e2e-'));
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
const click = (id, pg = page) => pg.evaluate((id) => document.getElementById(id).click(), id);
const clickSel = (sel, pg = page) => pg.evaluate((sel) => document.querySelector(sel).click(), sel);
const setChk = (id, v, pg = page) => pg.evaluate((id, v) => { const el = document.getElementById(id); if (el.checked !== v) el.click(); }, id, v);
const text = (id, pg = page) => pg.evaluate((id) => document.getElementById(id).textContent, id);
// centre and size of ligand k from its current geometry
const ligGeo = (k, pg = page) => pg.evaluate((k) => {
  const L = window.__asm.LIGS[k], p = L.geo.attributes.position.array, n = L.n;
  let cx = 0, cy = 0, cz = 0, r2 = 0;
  for (let i = 0; i < n; i++) { cx += p[3 * i]; cy += p[3 * i + 1]; cz += p[3 * i + 2]; }
  cx /= n; cy /= n; cz /= n;
  for (let i = 0; i < n; i++) r2 += (p[3 * i] - cx) ** 2 + (p[3 * i + 1] - cy) ** 2 + (p[3 * i + 2] - cz) ** 2;
  return { centroid: [cx, cy, cz], rms: Math.sqrt(r2 / n) };
}, k);
const snap = (pg = page) => pg.evaluate(() => {
  const a = window.__asm, S = a.S, L = a.LIGS[0], st = S.ligands[0], p = L.geo.attributes.position.array, n = L.n;
  let cx = 0, cy = 0, cz = 0, r2 = 0;
  for (let i = 0; i < n; i++) { cx += p[3 * i]; cy += p[3 * i + 1]; cz += p[3 * i + 2]; }
  cx /= n; cy /= n; cz /= n;
  for (let i = 0; i < n; i++) r2 += (p[3 * i] - cx) ** 2 + (p[3 * i + 1] - cy) ** 2 + (p[3 * i + 2] - cz) ** 2;
  return {
    pose: st.pose.t.concat(st.pose.r), centroid: [cx, cy, cz], rms: Math.sqrt(r2 / n),
    minClear: a.stats.minClear, contact: a.stats.contact, buried: a.stats.buried,
    pocket: S.pocketOffset, ligOff: st.offset, splitOn: S.split.on, holes: S.holes, faceDown: S.faceDown,
    holeDepth: S.holeDepth, holeGap: S.holeGap, magnets: S.magnets.length,
    names: [a.META.receptor.name, L.meta.name], nVerts: [a.REC.n, L.n], nLig: a.LIGS.length,
  };
});
async function waitFiles(re, count) {
  for (let t = 0; t < 200; t++) {
    const f = fs.readdirSync(dl).filter((x) => re.test(x) && !x.endsWith('.crdownload'));
    if (f.length >= count) { await sleep(300); return f; }
    await sleep(100);
  }
  throw new Error('download timed out: ' + re);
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
    if (az < 1e-3 && bz < 1e-3 && cz < 1e-3) {            // triangles on the cut face (z = 0 when exported face-down)
      const nz = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      if (nz > 0) inward += nz / 2;
    }
  }
  let open = 0;
  for (const c of edges.values()) if (c % 2) open++;
  return { nT, vol, open, z0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, inward };
}
// connected pieces of a closed triangle soup (shared edges), largest first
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
  for (let i = 0; i < nT; i++) {          // volumes, once every union is known
    const o = 9 * i, v = (t[o] * (t[o + 4] * t[o + 8] - t[o + 5] * t[o + 7]) + t[o + 1] * (t[o + 5] * t[o + 6] - t[o + 3] * t[o + 8]) + t[o + 2] * (t[o + 3] * t[o + 7] - t[o + 4] * t[o + 6])) / 6;
    const r = find(i);
    vol.set(r, (vol.get(r) || 0) + v);
  }
  return [...vol.values()].filter((v) => v >= 1e-3).sort((a, b) => b - a);
};

try {
  await page.goto('file://' + html, { waitUntil: 'load' });
  await page.waitForFunction('window.__asm && window.__asm.ready === true', { timeout: 120000 });
  check('viewer boots without a fatal message', await page.evaluate(() => document.getElementById('fatal').hidden));
  check('title', (await page.title()).includes('装配检具'), await page.title());

  // ---- fit, as exported by the data pipeline ------------------------------------------
  await click('b-fit-reset');
  const s0 = await snap();
  check('receptor and ligand come from the bundle', s0.names[0] === '6W63' && s0.names[1] === 'X77' && s0.nVerts[0] === 74153 && s0.nVerts[1] === 2453 && s0.nLig === 1, s0.names.join('/') + ' ' + s0.nVerts.join('/'));
  check('raw fit: minimum clearance -0.68 mm', near(s0.minClear, -0.6793, 0.005), s0.minClear.toFixed(4));
  check('raw fit: contact / buried fractions', near(s0.contact, 0.621, 0.01) && near(s0.buried, 0.878, 0.01), s0.contact.toFixed(3) + ' / ' + s0.buried.toFixed(3));
  check('ligand sits at the crystallographic position', near(s0.centroid[0], 3.042, 0.01) && near(s0.centroid[1], 2.219, 0.01) && near(s0.centroid[2], 18.928, 0.01), s0.centroid.map((v) => v.toFixed(3)).join(', '));
  check('A/B export buttons are disabled while the split is off', await page.evaluate(() => document.getElementById('b-stl-a').disabled && document.getElementById('b-stl-b').disabled));
  const gone = await page.evaluate(() => ['v-path', 'st-path-cell', 'm-path', 'm-bound', 'b-play', 'r-trav', 'h-lig', 'c-skel', 'r-stick', 'f-licorice'].filter((id) => document.getElementById(id)).concat(document.querySelector('#split-presets [data-p="auto"]') ? ['auto preset'] : []));
  check('insertion path check, playback and stick model are gone', gone.length === 0, gone.join(', '));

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

  // ---- fragment detection must agree with the exported solid -------------------------------
  const fragPlanes = [{ p: '0' }, { p: '1' }, { az: Math.atan2(-0.345, -0.045) * 180 / Math.PI, el: Math.asin(-0.938) * 180 / Math.PI }];
  for (const [i, pl] of fragPlanes.entries()) {
    await page.evaluate((pl) => {
      const a = window.__asm, S = a.S;
      if (pl.p) document.querySelector('#split-presets [data-p="' + pl.p + '"]').click();
      else { S.split.az = pl.az; S.split.el = pl.el; S.split.off = 0; }
      S.split.on = true; S.holes = false; S.faceDown = false;
      a.refresh();
    }, pl);
    const rep = await page.evaluate(() => ({ A: window.__asm.halfFragments('A'), B: window.__asm.halfFragments('B') }));
    await click('b-stl-a'); await click('b-stl-b');
    const files = await waitFiles(/^receptor_6w63_half[AB]_fit_.*\.stl$/, 2);
    for (const x of files) fs.renameSync(path.join(dl, x), path.join(dl, 'frag' + i + x.match(/half([AB])/)[1] + '.stl'));
    for (const h of ['A', 'B']) {
      const tr = components(readSTL(path.join(dl, 'frag' + i + h + '.stl')));
      const ok = rep[h].pieces === tr.length && rep[h].loose.length === tr.length - 1 && rep[h].loose.every((v, k) => Math.abs(v - tr[k + 1]) <= 0.02 + 2e-3 * tr[k + 1]);
      check('fragments, plane ' + i + ' half ' + h + ': matches the exported solid', ok, 'viewer ' + rep[h].pieces + ' pieces [' + rep[h].loose.slice(0, 4).map((v) => v.toFixed(1)).join(' ') + '] vs STL ' + tr.length + ' [' + tr.slice(1, 5).map((v) => v.toFixed(1)).join(' ') + ']');
    }
    if (i === 1) check('fragments, preset 2: three fragments and one speck in half A', rep.A.pieces === 5 && rep.A.frags === 3 && rep.A.specks === 1, JSON.stringify({ pieces: rep.A.pieces, frags: rep.A.frags, specks: rep.A.specks }));
  }
  await page.evaluate(() => {
    document.querySelector('#split-presets [data-p="0"]').click();          // back to the default plane
    const S = window.__asm.S;
    S.split.on = false; S.holes = true; S.faceDown = true;
    window.__asm.refresh();
  });

  // ---- automatic split ------------------------------------------------------------------
  await click('b-auto-half');
  if (!(await snap()).splitOn) await click('c-split');
  const s4 = await snap();
  check('auto split: both halves share the load', s4.splitOn && near(s4.pocket, 0.4449, 0.01) && near(s4.ligOff, 0.4449, 0.01), 'pocket ' + s4.pocket.toFixed(4) + ' ligand ' + s4.ligOff.toFixed(4));
  check('auto split: clearance target reached', near(s4.minClear, 0.2, 0.02), 'clear ' + s4.minClear.toFixed(3));

  // ---- magnets and pockets --------------------------------------------------------------
  const pt = await page.evaluate(() => {
    const a = window.__asm, n = a.splitN(), d = a.splitD(), c = a.LIGS[0].c;
    const l = Math.hypot(n.x, n.y), t1 = { x: n.y / l, y: -n.x / l, z: 0 };
    const t2 = { x: n.y * t1.z - n.z * t1.y, y: n.z * t1.x - n.x * t1.z, z: n.x * t1.y - n.y * t1.x };
    const k = d - (c.x * n.x + c.y * n.y + c.z * n.z), base = { x: c.x + n.x * k, y: c.y + n.y * k, z: c.z + n.z * k };
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 20000; i++) {
      const u = (rnd() - 0.5) * 80, v = (rnd() - 0.5) * 80;
      const p = { x: base.x + t1.x * u + t2.x * v, y: base.y + t1.y * u + t2.y * v, z: base.z + t1.z * u + t2.z * v };
      if (a.SDFR.at(p.x, p.y, p.z) < -7 && Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z) > 12) return [p.x, p.y, p.z];
    }
    return null;
  });
  await page.evaluate((p) => {
    const a = window.__asm, V = window.THREE ? (x, y, z) => new THREE.Vector3(x, y, z) : a.V3;
    a.addPlanePair(V(p[0], p[1], p[2])); a.refresh();
  }, pt);
  const s5 = await snap();
  const ui = await page.evaluate(() => ({ hd: document.getElementById('r-hd').value, hg: document.getElementById('r-hg').value, holes: document.getElementById('c-holes').checked, fd: document.getElementById('c-facedown').checked, hint: document.getElementById('hole-hint').textContent }));
  check('plane pair adds one magnet per half', s5.magnets === 2, String(s5.magnets));
  check('pocket controls default to depth 2.0 mm, gap 0.15 mm, holes and face-down on', ui.hd === '2' && ui.hg === '0.15' && ui.holes && ui.fd && ui.hint.includes('5.30 mm'), ui.hint.slice(0, 40));

  // ---- STL exports ----------------------------------------------------------------------
  const exportBoth = async () => { await click('b-stl-a'); await click('b-stl-b'); };
  await click('b-stl-rec');
  let f = await waitFiles(/^receptor_6w63_fit_.*\.stl$/, 1);
  fs.renameSync(path.join(dl, f[0]), path.join(dl, 'whole.stl'));
  await clickSel('#lig-export [data-k="0"]');
  f = await waitFiles(/^ligand_x77_fit_.*\.stl$/, 1);
  check('ligand STL export', analyse(readSTL(path.join(dl, f[0]))).nT === 4902, f[0]);
  await setChk('c-holes', false);
  await exportBoth();
  f = await waitFiles(/^receptor_6w63_half[AB]_facedown_.*\.stl$/, 2);
  for (const x of f) fs.renameSync(path.join(dl, x), path.join(dl, 'plain' + x.match(/half([AB])/)[1] + '.stl'));
  await setChk('c-holes', true);
  await exportBoth();
  f = await waitFiles(/^receptor_6w63_half[AB]_holes_facedown_.*\.stl$/, 2);
  for (const x of f) fs.renameSync(path.join(dl, x), path.join(dl, 'holes' + x.match(/half([AB])/)[1] + '.stl'));
  const whole = analyse(readSTL(path.join(dl, 'whole.stl')));
  const prism = 16 * 2.65 * 2.65 * Math.sin(Math.PI / 16) * 2.0;        // 32-gon pocket, radius 2.5 + 0.15 mm, depth 2.0 mm
  let sum = 0;
  for (const h of ['A', 'B']) {
    const p = analyse(readSTL(path.join(dl, 'plain' + h + '.stl'))), q = analyse(readSTL(path.join(dl, 'holes' + h + '.stl')));
    sum += p.vol;
    check('half ' + h + ': closed solid, cut face on the bed and centred', p.open === 0 && q.open === 0 && near(q.z0, 0, 1e-3) && near(q.cx, 0, 1e-3) && near(q.cy, 0, 1e-3), 'open ' + p.open + '/' + q.open + ' z0 ' + q.z0.toFixed(4) + ' centre ' + q.cx.toFixed(3) + ',' + q.cy.toFixed(3));
    check('half ' + h + ': pocket removes exactly one magnet volume', near(p.vol - q.vol, prism, 0.05 * prism), (p.vol - q.vol).toFixed(3) + ' vs ' + prism.toFixed(3));
    check('half ' + h + ': cut face faces outwards', q.inward < 1.0, q.inward.toFixed(3) + ' mm^2 inward');
  }
  check('halves add up to the whole receptor', near(sum, whole.vol, 0.001 * whole.vol) && near(whole.vol, 34415.6, 5), sum.toFixed(1) + ' vs ' + whole.vol.toFixed(1));

  // ---- configuration round trip ---------------------------------------------------------
  await click('b-config');
  f = await waitFiles(/^asm-config\.json$/, 1);
  const cfg = JSON.parse(fs.readFileSync(path.join(dl, f[0]), 'utf8'));
  check('config carries pose, fit, magnets and pocket settings', cfg.pose && cfg.fit && cfg.ligands.length === 1 && cfg.ligands[0].name === 'X77' && cfg.magnets.length === 2 && cfg.holes && cfg.holes.depth_mm === 2 && cfg.holes.gap_mm === 0.15 && cfg.holes.enabled === true && cfg.holes.face_down === true, JSON.stringify(cfg.holes));
  await setRange('r-px', 1); await setChk('c-holes', false); await setRange('r-hd', 4);
  const input = await page.$('#f-config');
  await input.uploadFile(path.join(dl, f[0]));
  await sleep(1500);
  const s6 = await snap();
  const ui2 = await page.evaluate(() => ({ hd: document.getElementById('r-hd').value, holes: document.getElementById('c-holes').checked }));
  check('importing the config restores pose, fit and pockets', s6.pose[0] === 0 && s6.holes && near(s6.pocket, s4.pocket, 1e-9) && s6.magnets === 2 && ui2.hd === '2' && ui2.holes, JSON.stringify(s6.pose) + ' pocket ' + s6.pocket.toFixed(4));

  // ---- shape-matched display stand (a separate printed part) -----------------------------
  await page.evaluate(() => { const S = window.__asm.S; S.stand.on = true; window.__asm.refresh(); });
  const st = await page.evaluate(() => {
    const p = window.__asm.standPlan();
    return p ? { lift: p.effLift, stem: p.stemLen, top: p.topMax, size: p.size, vol: p.volume, axis: p.axis, platform: p.platform, pit: p.pit, low: p.lowInside } : null;
  });
  check('stand: the film plan is built', !!st && st.lift > 0 && st.stem >= 1 && st.top >= st.lift - 0.01 && st.size > 0 && st.vol > 0, JSON.stringify(st));
  await click('b-stand');
  f = await waitFiles(/^stand_fit_.*\.stl$/, 1);
  const standTris = readSTL(path.join(dl, f[0]));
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
  fs.rmSync(path.join(dl, 'asm-config.json'), { force: true });
  await click('b-config');
  f = await waitFiles(/^asm-config\.json$/, 1);
  const cfgStand = JSON.parse(fs.readFileSync(path.join(dl, f[0]), 'utf8'));
  check('stand: settings round-trip through the config', cfgStand.stand && cfgStand.stand.enabled === true && cfgStand.stand.support_radius_mm === 30 && cfgStand.stand.stem_diameter_mm === 14 && cfgStand.stand.axis === 'com' && cfgStand.stand.platform_frac === 0.5, JSON.stringify(cfgStand.stand));

  // ---- detachable post + base stand (the friend's hole support) ---------------------------
  await page.evaluate(() => { const a = window.__asm, S = a.S; S.split.on = true; S.stand.on = true; S.stand.type = 'post'; a.refresh(); });
  const post = await page.evaluate(() => {
    const a = window.__asm, i = a.postInfo(), p = a.postPlan();
    return p && i ? { auto: i.auto, baseR: i.baseR, spread: i.spread, rim: i.rim, top: i.top, bottom: i.bottom, lenA: i.lenA, lenB: i.lenB, dims: i.dims, vol: i.volume } : null;
  });
  check('post: the plan is built', !!post && post.auto && post.baseR > 0 && post.rim > 0 && post.lenA > 0 && post.lenB > 0 && post.dims[0] > 0 && post.vol > 0, JSON.stringify(post));
  await page.evaluate(() => { const a = window.__asm, S = a.S; S.stand.type = 'shape'; a.refresh(); });
  await click('b-stl-a');
  f = await waitFiles(/^receptor_.*_halfA_holes.*\.stl$/, 1);
  const halfPlain = analyse(readSTL(path.join(dl, f[0])));
  await page.evaluate(() => { const a = window.__asm, S = a.S; S.stand.type = 'post'; a.refresh(); });
  await click('b-stl-a');
  f = await waitFiles(/^receptor_.*_halfA_holes_post.*\.stl$/, 1);
  const halfPost = analyse(readSTL(path.join(dl, f[0])));
  check('post: the drilled half stays closed with the bore removed', halfPost.open === 0 && halfPost.vol > 0 && Math.abs(halfPost.vol - halfPlain.vol) < 0.06 * halfPlain.vol, halfPost.open + ' open, half ' + halfPost.vol.toFixed(0) + ' vs ' + halfPlain.vol.toFixed(0) + ' mm3');
  await click('b-stand');
  f = await waitFiles(/^post_base_.*\.stl$/, 1);
  const baseA = analyse(readSTL(path.join(dl, f[0])));
  check('post: the base is a closed solid on the bed', baseA.open === 0 && near(baseA.z0, 0, 1e-3) && baseA.vol > 0, 'open ' + baseA.open + ' z0 ' + baseA.z0.toFixed(4));
  check('post: base volume matches the plan', near(baseA.vol, post.vol * 1000, 0.02 * post.vol * 1000), baseA.vol.toFixed(0) + ' vs ' + (post.vol * 1000).toFixed(0) + ' mm3');
  await click('b-config');
  f = await waitFiles(/^asm-config\.json$/, 1);
  const cfgPost = JSON.parse(fs.readFileSync(path.join(dl, f[0]), 'utf8'));
  check('post: settings round-trip through the config', cfgPost.stand && cfgPost.stand.type === 'post' && cfgPost.stand.post && cfgPost.stand.post.dia_mm === 6 && cfgPost.stand.post.depth_mm === 3 && cfgPost.stand.post.base_dia_mm === 44, JSON.stringify(cfgPost.stand));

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
  await page.waitForFunction('window.__asm && window.__asm.ready === true', { timeout: 120000 });
  await sleep(400);
  const lay6 = await lay();
  check('layout: both widths come back after a reload', Math.abs(lay6.left - lay4.left) <= 2 && Math.abs(lay6.right - lay4.right) <= 2, JSON.stringify({ left: [lay4.left, lay6.left], right: [lay4.right, lay6.right] }));

  // ---- loading another model at run time (optional capability) ---------------------------
  if (await page.evaluate(() => typeof window.__asm.loadBundle === 'function')) {
    await page.evaluate(async () => { await window.__asm.loadBundle(document.getElementById('asm-data').textContent); });
    const s7 = await snap();
    check('reloading the bundle resets the session', s7.magnets === 0 && !s7.splitOn && s7.pocket === 0 && near(s7.minClear, s0.minClear, 1e-6) && s7.names[0] === '6W63', 'magnets ' + s7.magnets + ' clear ' + s7.minClear.toFixed(4));
  } else console.log('skip  runtime model loading (loadBundle not implemented)');
  check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));

  // ---- several ligands (second page, viewer built from tests/fixtures/multiligand.blob) ----
  if (multiHtml) {
    const p2 = await browser.newPage(), errors2 = [];
    await p2.setViewport({ width: 1440, height: 900 });
    watch(p2, errors2);
    await p2.goto('file://' + multiHtml, { waitUntil: 'load' });
    await p2.waitForFunction('window.__asm && window.__asm.ready === true', { timeout: 120000 });
    const m0 = await p2.evaluate(() => {
      const a = window.__asm;
      return {
        n: a.LIGS.length, names: a.LIGS.map((L) => L.meta.name), roles: a.LIGS.map((L) => L.meta.role), verts: a.LIGS.map((L) => L.n),
        clear: a.stats.lig.map((o) => o.minClear), worst: a.stats.minClear, sel: a.S.sel,
        rows: document.querySelectorAll('#lig-list .lig-row').length, chips: document.querySelectorAll('#lig-chips button').length,
        buttons: Array.from(document.querySelectorAll('#lig-export button')).map((b) => b.dataset.k).join(','),
        title: document.title, tableHidden: document.getElementById('lig-table').hidden,
      };
    });
    check('two ligands: names, roles and sizes', m0.n === 2 && m0.names.join() === 'X77,SPH' && m0.roles.join() === '配体,辅因子' && m0.verts.join() === '2453,162', m0.names.join('/') + ' ' + m0.roles.join('/') + ' ' + m0.verts.join('/'));
    check('two ligands: clearances are tracked per ligand and the worst is shown', near(m0.clear[0], -0.680, 0.005) && near(m0.clear[1], 1.465, 0.01) && near(m0.worst, m0.clear[0], 1e-9), m0.clear.map((v) => v.toFixed(3)).join(' / '));
    check('two ligands: list, chips, table and export buttons', m0.rows === 2 && m0.chips === 2 && m0.buttons === '0,1,all' && !m0.tableHidden && m0.title.includes('X77') && m0.title.includes('SPH'), m0.buttons + ' | ' + m0.title);

    // the sliders act on the selected ligand; switching must not move the plane or the magnets on it
    const g0 = await ligGeo(0, p2), g1 = await ligGeo(1, p2);
    await clickSel('#split-presets [data-p="0"]', p2);
    await p2.evaluate(() => {
      const a = window.__asm, n = a.splitN(), c = a.LIGS[0].c, l = Math.hypot(n.x, n.y), t1 = { x: n.y / l, y: -n.x / l, z: 0 };
      const t2 = { x: n.y * t1.z - n.z * t1.y, y: n.z * t1.x - n.x * t1.z, z: n.x * t1.y - n.y * t1.x }, k = a.splitD() - (c.x * n.x + c.y * n.y + c.z * n.z);
      a.addPlanePair(a.V3(c.x + n.x * k + t1.x * 6 + t2.x * 4, c.y + n.y * k + t1.y * 6 + t2.y * 4, c.z + n.z * k + t1.z * 6 + t2.z * 4));
      a.refresh();
    });
    const fixed = () => p2.evaluate(() => { const a = window.__asm; return { d: a.splitD(), off: a.S.split.off, mag: a.S.magnets.map((m) => m.group.position.toArray()) }; });
    const f0 = await fixed();
    await p2.evaluate(() => window.__asm.selectLigand(1));
    await setRange('r-px', 1, p2);
    const g0b = await ligGeo(0, p2), g1b = await ligGeo(1, p2), f1 = await fixed();
    const sel = await p2.evaluate(() => ({ sel: window.__asm.S.sel, pose0: window.__asm.S.ligands[0].pose.t[0], magnets: window.__asm.S.magnets.length }));
    check('selection: the pose slider moves only the selected ligand', near(g1b.centroid[0] - g1.centroid[0], 1, 0.005) && near(g0b.centroid[0], g0.centroid[0], 1e-6) && sel.sel === 1 && sel.pose0 === 0, (g1b.centroid[0] - g1.centroid[0]).toFixed(4));
    const moved = Math.max(Math.abs(f1.d - f0.d), ...f1.mag.flatMap((p, i) => p.map((v, j) => Math.abs(v - f0.mag[i][j]))));
    check('selection: the split plane and its magnets stay where they are', sel.magnets === 2 && f1.off === f0.off && moved < 1e-9, 'largest movement ' + moved.toExponential(1) + ' A');
    const fl = await p2.evaluate(() => {
      const a = window.__asm, d0 = a.splitD(), f = a.stats.fracA;
      document.querySelector('#split-presets [data-p="flip"]').click();
      return { sum: a.splitD() + d0, frac: a.stats.fracA + f };
    });
    check('flip: the same plane seen from the other side', near(fl.sum, 0, 1e-9) && near(fl.frac, 1, 1e-9), 'd + d(flipped) = ' + fl.sum.toExponential(1));
    await clickSel('#split-presets [data-p="0"]', p2);
    await setRange('r-px', 0, p2);
    await p2.evaluate(() => window.__asm.selectLigand(0));

    // split: the volume share is shown and the table lists every ligand with its fit state
    await clickSel('#split-presets [data-p="0"]', p2);
    const sp = await p2.evaluate(() => ({ on: window.__asm.S.split.on, fraca: document.getElementById('m-fraca').textContent, rows: document.querySelectorAll('#lig-body tr').length, states: Array.from(document.querySelectorAll('#lig-body tr td:last-child')).map((x) => x.textContent), verdicts: document.querySelectorAll('.verdict').length }));
    check('split: volume share shown and the table lists both ligands with their fit state', sp.on && /%$/.test(sp.fraca) && sp.rows === 2 && sp.states.join() === '有干涉,可装配' && sp.verdicts === 2, sp.fraca + ' ' + sp.states.join('/'));
    await clickSel('#split-presets [data-p="0"]', p2);

    // exports
    for (const k of ['0', '1', 'all']) await clickSel('#lig-export [data-k="' + k + '"]', p2);
    const names = [/^ligand_x77_fit_.*\.stl$/, /^ligand_sph_fit_.*\.stl$/, /^ligands_all_fit_.*\.stl$/];
    const counts = [];
    for (const re of names) { const x = await waitFiles(re, 1); counts.push(analyse(readSTL(path.join(dl, x[0]))).nT); }
    check('exports: one STL per ligand and all of them together', counts.join() === '4902,320,5222', counts.join(' / '));

    // configuration round trip with two ligands
    fs.rmSync(path.join(dl, 'asm-config.json'), { force: true });
    await p2.evaluate(() => window.__asm.selectLigand(1));
    await setRange('r-px', 1, p2);
    await click('b-config', p2);
    const cf = await waitFiles(/^asm-config\.json$/, 1);
    const cfg2 = JSON.parse(fs.readFileSync(path.join(dl, cf[0]), 'utf8'));
    check('config: per-ligand fit, pose and selection', cfg2.ligands.length === 2 && cfg2.ligands[1].name === 'SPH' && cfg2.ligands[1].pose.translate_mm[0] === 1 && cfg2.ligands[0].pose.translate_mm[0] === 0 && cfg2.selected === 1, JSON.stringify(cfg2.ligands.map((l) => l.pose.translate_mm)));
    await setRange('r-px', 0, p2);
    await p2.evaluate(() => window.__asm.selectLigand(0));
    await (await p2.$('#f-config')).uploadFile(path.join(dl, cf[0]));
    await sleep(1500);
    const back = await p2.evaluate(() => { const S = window.__asm.S; return { sel: S.sel, t0: S.ligands[0].pose.t[0], t1: S.ligands[1].pose.t[0] }; });
    check('config: importing restores both poses and the selection', back.sel === 1 && back.t1 === 1 && back.t0 === 0, JSON.stringify(back));
    check('two ligands: no console errors', errors2.length === 0, errors2.slice(0, 3).join(' | '));
  } else console.log('skip  multi-ligand checks (no second viewer given)');
} catch (err) {
  failed++;
  console.log('FAIL  test run aborted: ' + (err && err.stack ? err.stack : err));
} finally {
  await browser.close();
  fs.rmSync(dl, { recursive: true, force: true });
}
console.log(failed ? failed + ' check(s) failed' : 'all checks passed');
process.exit(failed ? 1 : 0);
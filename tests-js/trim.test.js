import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../web/src/app/app.js';
import { resolveColorMode, colorLigand, updateFit, solveFitPlan } from '../web/src/domain/fit/fit.js';
import {
  TRIM_DEFAULTS, TRIM_FILTER_ITERATIONS_CAP, TRIM_SAFETY_MM, TRIM_STATS_MARGIN_MM,
  buildAdjacency, getAdjacency, smoothingIterations, diffuseField, trimCorrectionAt,
} from '../web/src/domain/fit/trim.js';
import { COLORS } from '../web/src/domain/palette.js';
import { meshMinDistance } from './_mesh-distance.js';
import { loadApp } from './_helpers.js';

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const arraysEqual = (a, b, tol = 0) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > tol) return false;
  return true;
};
const arraysMaxDiff = (a, b) => {
  let d = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) d = Math.max(d, Math.abs(a[i] - b[i]));
  return d;
};

test('trim: helpers (defaults, constants, adjacency, smoothing iterations and diffuse obstacle)', async () => {
  assert.deepEqual(TRIM_DEFAULTS, { enabled: false, receptorShare: 0.5, fillet: 1.5 });
  assert.equal(TRIM_FILTER_ITERATIONS_CAP, 12);
  assert.equal(TRIM_SAFETY_MM, 0.12);
  assert.equal(TRIM_STATS_MARGIN_MM, 0.10);
  assert.equal(smoothingIterations(0, 0.5), 0);
  assert.equal(smoothingIterations(-1, 0.5), 0);
  assert.equal(smoothingIterations(0.5, 0), 0);
  assert.equal(smoothingIterations(0.1, 0.5), 1);
  assert.equal(smoothingIterations(1.5, 0.5), 3);
  assert.equal(smoothingIterations(100, 0.5), 12);

  const app = await loadApp('single');
  const L = app.runtime.ligands[0];
  const adj = getAdjacency(L);
  assert.ok(adj);
  assert.equal(adj.geo, L.geo);
  assert.equal(getAdjacency(L), adj); // cached on entity until geometry changes
  assert.ok(adj.avgEdge > 0 && adj.edgeCount > 0);
  assert.equal(adj.offsets.length, L.n + 1);
  assert.equal(adj.offsets[L.n], adj.neighbors.length);
  const fresh = buildAdjacency(L.geo);
  assert.equal(fresh.edgeCount, adj.edgeCount);
  assert.ok(near(fresh.avgEdge, adj.avgEdge, 1e-12));

  // line graph 0-1-2 with raw displacement [1,0,0]: diffusion spreads while keeping u >= raw
  const line = { offsets: new Int32Array([0, 1, 3, 4]), neighbors: new Int32Array([1, 0, 2, 1]) };
  const raw = Float64Array.from([1, 0, 0]);
  const zero = diffuseField(raw, line, 0);
  assert.deepEqual(Array.from(zero), [1, 0, 0]);
  assert.notEqual(zero, raw);
  const one = diffuseField(raw, line, 1);
  assert.ok(near(one[0], 1, 1e-12) && near(one[1], 1 / 3, 1e-12) && near(one[2], 0, 1e-12));
  const two = diffuseField(raw, line, 2);
  assert.ok(near(two[0], 1, 1e-12) && near(two[1], 4 / 9, 1e-12) && near(two[2], 1 / 6, 1e-12));
  for (let i = 0; i < raw.length; i++) assert.ok(two[i] >= raw[i]);
});

test('trim: disabled fit is bit-identical to legacy and toggling on/off restores exactly', async () => {
  const app = await loadApp('single');
  const rec = app.runtime.receptor, L = app.runtime.ligands[0];
  const baseRecPos = rec.positions.slice(), baseLigPos = L.positions.slice();
  const baseRecNrm = rec.geo.attributes.normal.array.slice(), baseLigNrm = L.geo.attributes.normal.array.slice();
  const baseRecCol = rec.colors.slice(), baseLigCol = L.colors.slice();
  const baseStats = JSON.parse(JSON.stringify(app.derived.fit));
  const baseRecExp = app.exportData('receptor').triangles.slice();
  const baseLigExp = app.exportData('ligand:0').triangles.slice();
  assert.equal(app.runtime.trimCorrection, null);
  assert.equal(trimCorrectionAt(app.runtime, rec.center.x, rec.center.y, rec.center.z), 0);
  assert.equal('trim' in app.state.project.fit, false);
  assert.deepEqual(app.derived.fit.trim, {
    active: false, receptorVertices: 0, ligandVertices: 0, maxReceptorMm: 0, maxLigandMm: 0,
    ligands: [{ active: false, receptorShare: 0.5, fillet: 1.5, receptorVertices: 0, ligandVertices: 0, maxReceptorMm: 0, maxLigandMm: 0 }],
  });
  assert.ok(near(app.derived.fit.minClear, -0.6793003086776193, 1e-9));

  // enable trim: geometry changes, correction field exists and stats/trim summary activate
  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0.5, fillet: 1.5 }; });
  assert.equal(app.derived.fit.trim.active, true);
  assert.ok(app.runtime.trimCorrection && app.runtime.trimCorrection.values instanceof Float32Array);
  assert.ok(arraysMaxDiff(rec.positions, baseRecPos) > 0.1);
  assert.ok(arraysMaxDiff(L.positions, baseLigPos) > 0.1);
  assert.ok(app.derived.fit.minClear > -0.6793);

  // disable trim: exact legacy pipeline restores positions/normals/colors/stats and exports
  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim.enabled = false; });
  assert.equal(app.derived.fit.trim.active, false);
  assert.equal(app.derived.fit.trim.receptorVertices, 0);
  assert.equal(app.derived.fit.trim.ligandVertices, 0);
  assert.equal(app.runtime.trimCorrection, null);
  assert.equal(trimCorrectionAt(app.runtime, rec.center.x, rec.center.y, rec.center.z), 0);
  assert.ok(arraysEqual(rec.positions, baseRecPos, 0), 'receptor positions restored bit-identically');
  assert.ok(arraysEqual(L.positions, baseLigPos, 0), 'ligand positions restored bit-identically');
  assert.ok(arraysEqual(rec.geo.attributes.normal.array, baseRecNrm, 1e-6), 'receptor normals restored');
  assert.ok(arraysEqual(L.geo.attributes.normal.array, baseLigNrm, 1e-6), 'ligand normals restored');
  assert.ok(arraysEqual(rec.colors, baseRecCol, 1e-6), 'receptor colors restored');
  assert.ok(arraysEqual(L.colors, baseLigCol, 1e-6), 'ligand colors restored');
  assert.deepEqual(app.derived.fit, baseStats);
  assert.ok(arraysEqual(app.exportData('receptor').triangles, baseRecExp, 1e-9));
  assert.ok(arraysEqual(app.exportData('ligand:0').triangles, baseLigExp, 1e-9));
});

test('trim: enabled improves clearance, reports summary stats, keeps counts and changes export geometry', async () => {
  const app = await loadApp('single');
  const rec = app.runtime.receptor, L = app.runtime.ligands[0];
  const raw = JSON.parse(JSON.stringify(app.derived.fit));
  const rawRecPos = rec.positions.slice(), rawLigPos = L.positions.slice();
  const rawRecIdx = rec.geo.index.array.slice(), rawLigIdx = L.geo.index.array.slice();
  const rawRecExp = app.exportData('receptor').triangles.slice();
  const rawLigExp = app.exportData('ligand:0').triangles.slice();

  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0.5, fillet: 1.5 }; });
  const fit = app.derived.fit, t = fit.trim, tl = t.ligands[0];
  assert.equal(t.active, true);
  assert.equal('receptorShare' in t, false);
  assert.equal('fillet' in t, false);
  assert.equal(tl.active, true);
  assert.equal(tl.receptorShare, 0.5);
  assert.equal(tl.fillet, 1.5);
  assert.equal(t.ligands.length, 1);
  assert.equal(t.receptorVertices, 1820);
  assert.equal(t.ligandVertices, 1687);
  assert.ok(near(t.maxReceptorMm, 0.5619529721145529, 1e-5));
  assert.ok(near(t.maxLigandMm, 0.5391543335562696, 1e-5));
  // affected vertices are capped at the fit target (0.2 mm); stats never claim more than possible
  assert.ok(near(fit.minClear, 0.2, 1e-12));
  assert.equal(fit.tight, 0);
  assert.ok(near(fit.contact, 0.8414186710150836, 1e-9));
  assert.ok(near(fit.buried, 0.8801467590705259, 1e-9));
  assert.ok(fit.minClear > raw.minClear && fit.minClear >= 0);
  assert.ok(fit.tight < raw.tight);
  assert.equal(fit.ligands.length, 1);
  assert.ok(near(fit.ligands[0].minClear, fit.minClear, 1e-9));

  // vertex/triangle counts and topology unchanged
  assert.equal(rec.geo.attributes.position.array.length, rawRecPos.length);
  assert.equal(L.geo.attributes.position.array.length, rawLigPos.length);
  assert.equal(rec.n, 74153);
  assert.equal(L.n, 2453);
  assert.ok(arraysEqual(rec.geo.index.array, rawRecIdx, 0));
  assert.ok(arraysEqual(L.geo.index.array, rawLigIdx, 0));

  // counts/maxima in the summary match actual vertex displacements
  let movedR = 0, movedL = 0, maxR = 0, maxL = 0;
  for (let i = 0; i < rec.n; i++) {
    const d = Math.hypot(rec.positions[3 * i] - rawRecPos[3 * i], rec.positions[3 * i + 1] - rawRecPos[3 * i + 1], rec.positions[3 * i + 2] - rawRecPos[3 * i + 2]);
    if (d > 1e-4) movedR++;
    if (d > maxR) maxR = d;
  }
  for (let i = 0; i < L.n; i++) {
    const d = Math.hypot(L.positions[3 * i] - rawLigPos[3 * i], L.positions[3 * i + 1] - rawLigPos[3 * i + 1], L.positions[3 * i + 2] - rawLigPos[3 * i + 2]);
    if (d > 1e-4) movedL++;
    if (d > maxL) maxL = d;
  }
  assert.equal(movedR, t.receptorVertices);
  assert.equal(movedL, t.ligandVertices);
  assert.ok(near(maxR, t.maxReceptorMm, 1e-4));
  assert.ok(near(maxL, t.maxLigandMm, 1e-4));
  assert.ok(movedR < rec.n / 10 && movedL < L.n);

  // vertices far from the ligand stay untouched
  let farUnmoved = 0, farChecked = 0;
  for (let i = 0; i < rec.n; i++) {
    const dx = rawRecPos[3 * i] - L.c.x, dy = rawRecPos[3 * i + 1] - L.c.y, dz = rawRecPos[3 * i + 2] - L.c.z;
    if (Math.hypot(dx, dy, dz) > 35) {
      farChecked++;
      if (arraysEqual(rec.positions.subarray(3 * i, 3 * i + 3), rawRecPos.subarray(3 * i, 3 * i + 3), 0)) farUnmoved++;
    }
  }
  assert.ok(farChecked > 100 && farUnmoved === farChecked);

  // exported geometry keeps triangle counts but is displaced when trim is on
  const recExp = app.exportData('receptor');
  const ligExp = app.exportData('ligand:0');
  assert.equal(recExp.triangles.length, rawRecExp.length);
  assert.equal(ligExp.triangles.length, rawLigExp.length);
  assert.equal(recExp.triangles.length / 9, 148316);
  assert.equal(ligExp.triangles.length / 9, 4902);
  assert.ok(arraysMaxDiff(recExp.triangles, rawRecExp) > 0.1);
  assert.ok(arraysMaxDiff(ligExp.triangles, rawLigExp) > 0.1);
  assert.equal(recExp.info.triangles, 148316);
  assert.equal(ligExp.info.triangles, 4902);
});

test('trim: receptorShare 0/0.5/1 deforms only the selected side', async () => {
  const app = await loadApp('single');
  const rec = app.runtime.receptor, L = app.runtime.ligands[0];
  const rawRecPos = rec.positions.slice(), rawLigPos = L.positions.slice();

  // share 0: only ligand is trimmed; receptor correction field exists but is all zero
  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0, fillet: 1.5 }; });
  let t = app.derived.fit.trim;
  assert.equal(t.ligands[0].receptorShare, 0);
  assert.equal(t.ligands[0].active, true);
  assert.equal(t.receptorVertices, 0);
  assert.equal(t.maxReceptorMm, 0);
  assert.equal(t.ligandVertices, 1731);
  assert.ok(near(t.maxLigandMm, 1.0161342250103234, 1e-5));
  assert.ok(arraysEqual(rec.positions, rawRecPos, 1e-9), 'receptor untouched at share 0');
  assert.ok(!arraysEqual(L.positions, rawLigPos, 1e-3));
  assert.ok(near(app.derived.fit.minClear, 0.2, 1e-12));
  assert.equal(app.derived.fit.tight, 0);
  const rc0 = app.runtime.trimCorrection;
  assert.ok(rc0 && rc0.values instanceof Float32Array);
  assert.equal(Array.from(rc0.values).reduce((s, v) => s + v, 0), 0);
  assert.ok(rc0.values.every((v) => v === 0));
  assert.equal(trimCorrectionAt(app.runtime, rec.positions[0], rec.positions[1], rec.positions[2]), 0);

  // share 1: only receptor is trimmed; ligand correction is zero and correction field is active
  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim.receptorShare = 1; });
  t = app.derived.fit.trim;
  assert.equal(t.ligands[0].receptorShare, 1);
  assert.equal(t.ligandVertices, 0);
  assert.equal(t.maxLigandMm, 0);
  assert.equal(t.receptorVertices, 1886);
  assert.ok(near(t.maxReceptorMm, 1.017257244849313, 1e-5));
  assert.ok(!arraysEqual(rec.positions, rawRecPos, 1e-3));
  assert.ok(arraysEqual(L.positions, rawLigPos, 1e-9), 'ligand untouched at share 1');
  assert.ok(near(app.derived.fit.minClear, 0.15919698439827876, 1e-6));
  assert.ok(near(app.derived.fit.tight, 0.016714227476559314, 1e-6));
  assert.ok(app.runtime.trimCorrection && !app.runtime.trimCorrection.values.every((v) => v === 0));
  assert.ok(t.receptorVertices < rec.n);

  // share 0.5: both sides are trimmed
  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim.receptorShare = 0.5; });
  t = app.derived.fit.trim;
  assert.equal(t.ligands[0].receptorShare, 0.5);
  assert.equal(t.receptorVertices, 1820);
  assert.equal(t.ligandVertices, 1687);
  assert.ok(t.maxReceptorMm > 0 && t.maxLigandMm > 0);
  assert.ok(near(app.derived.fit.minClear, 0.2, 1e-12));
  assert.equal(app.derived.fit.tight, 0);
  void updateFit;
});

test('trim: fillet 0 vs >0 changes smoothing reach while raw maxima stay anchored', async () => {
  const app = await loadApp('single');
  const rec = app.runtime.receptor, L = app.runtime.ligands[0];
  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0.5, fillet: 0 }; });
  const t0 = app.derived.fit.trim;
  const min0 = app.derived.fit.minClear;
  const contact0 = app.derived.fit.contact, buried0 = app.derived.fit.buried;
  assert.equal(t0.receptorVertices, 540);
  assert.equal(t0.ligandVertices, 631);
  assert.ok(near(t0.maxReceptorMm, 0.5619529721145529, 1e-5));
  assert.ok(near(t0.maxLigandMm, 0.5391543335562696, 1e-5));

  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim.fillet = 1.5; });
  const t15 = app.derived.fit.trim;
  const min15 = app.derived.fit.minClear;
  const contact15 = app.derived.fit.contact, buried15 = app.derived.fit.buried;
  assert.equal(t15.receptorVertices, 1820);
  assert.equal(t15.ligandVertices, 1687);
  assert.ok(t15.receptorVertices > t0.receptorVertices && t15.ligandVertices > t0.ligandVertices);
  assert.ok(near(t15.maxReceptorMm, t0.maxReceptorMm, 1e-6));
  assert.ok(near(t15.maxLigandMm, t0.maxLigandMm, 1e-6));
  // both fillets cap the affected-vertex minimum at the target; the fillet changes coverage/contact instead
  assert.ok(near(min0, 0.2, 1e-12));
  assert.ok(near(min15, 0.2, 1e-12));
  assert.equal(app.derived.fit.tight, 0);
  assert.ok(near(contact0, 0.726457399103139, 1e-9));
  assert.ok(near(contact15, 0.8414186710150836, 1e-9));
  assert.ok(contact15 > contact0);
  assert.ok(near(buried0, 0.8777007745617611, 1e-9));
  assert.ok(near(buried15, 0.8801467590705259, 1e-9));
  assert.ok(buried15 > buried0);
  assert.ok(rec.n === 74153 && L.n === 2453);
});

test('trim: conservative stats never overclaim true mesh clearance (share 0/0.5/1, fillet 0/1.5)', async () => {
  const target = 0.2, tol = 0.005;
  const cases = [
    { share: 0, fillet: 0, stats: 0.2, tight: 0, actual: 0.22857034107719315 },
    { share: 0, fillet: 1.5, stats: 0.2, tight: 0, actual: 0.22857034107719315 },
    { share: 0.5, fillet: 0, stats: 0.2, tight: 0, actual: 0.24138795851084974 },
    { share: 0.5, fillet: 1.5, stats: 0.2, tight: 0, actual: 0.2461864686940227 },
    { share: 1, fillet: 0, stats: 0.15681467221375686, tight: 0.017529555646147575, actual: 0.21640048570585488 },
    { share: 1, fillet: 1.5, stats: 0.15919698439827876, tight: 0.016714227476559314, actual: 0.23110774792124464 },
  ];
  const app = await loadApp('single');
  for (const c of cases) {
    app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim = { enabled: true, receptorShare: c.share, fillet: c.fillet }; });
    const stats = app.derived.fit.minClear;
    const recTris = app.exportData('receptor').triangles;
    const ligTris = app.exportData('ligand:0').triangles;
    const actual = meshMinDistance(recTris, ligTris, 0.5, 0.5);
    assert.equal(actual.capped, false, 'mesh distance found below search cutoff');
    assert.ok(actual.dist >= target - tol, `share ${c.share} fillet ${c.fillet}: actual ${actual.dist} >= target-tol ${target - tol}`);
    assert.ok(actual.dist >= target, `share ${c.share} fillet ${c.fillet}: actual clearance clears target`);
    assert.ok(stats <= actual.dist + 1e-9, `share ${c.share} fillet ${c.fillet}: conservative stats ${stats} <= actual ${actual.dist}`);
    assert.ok(near(stats, c.stats, 1e-12), `share ${c.share} fillet ${c.fillet}: stats ${stats} expected ${c.stats}`);
    assert.ok(near(app.derived.fit.tight, c.tight, 1e-9), `share ${c.share} fillet ${c.fillet}: tight ${app.derived.fit.tight} expected ${c.tight}`);
    assert.ok(near(actual.dist, c.actual, 0.002), `share ${c.share} fillet ${c.fillet}: actual ${actual.dist} expected ${c.actual}`);
    // stats are conservative: never greater than the true mesh clearance
    assert.ok(stats <= actual.dist + 1e-6);
  }
});

test('trim: receptor correction field is grid-aligned, non-negative, zero at share 0 and cleared on disable', async () => {
  const app = await loadApp('single');
  const rec = app.runtime.receptor, L = app.runtime.ligands[0];
  const rawRecPos = rec.positions.slice();
  assert.equal(app.runtime.trimCorrection, null);
  assert.equal(trimCorrectionAt(app.runtime, rec.center.x, rec.center.y, rec.center.z), 0);

  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0.5, fillet: 1.5 }; });
  const rc = app.runtime.trimCorrection;
  assert.ok(rc);
  assert.ok(rc.values instanceof Float32Array);
  assert.deepEqual(Array.from(rc.origin), Array.from(rec.sdf.o));
  assert.equal(rc.h, rec.sdf.h);
  assert.deepEqual(Array.from(rc.dims), [rec.sdf.nx, rec.sdf.ny, rec.sdf.nz]);
  assert.equal(rc.values.length, rec.sdf.nx * rec.sdf.ny * rec.sdf.nz);
  let maxC = 0, sumC = 0;
  for (let i = 0; i < rc.values.length; i++) {
    const v = rc.values[i];
    assert.ok(Number.isFinite(v) && v >= 0);
    if (v > maxC) maxC = v;
    sumC += v;
  }
  assert.ok(near(maxC, 0.4770834445953369, 1e-4));
  assert.ok(near(sumC, 335.129325767794, 1e-3));

  // sample at a moved vertex midpoint: positive correction near the pocket; far outside is 0
  let bestI = -1, bestD = 0;
  for (let i = 0; i < rec.n; i++) {
    const dx = rec.positions[3 * i] - rawRecPos[3 * i], dy = rec.positions[3 * i + 1] - rawRecPos[3 * i + 1], dz = rec.positions[3 * i + 2] - rawRecPos[3 * i + 2];
    const d = Math.hypot(dx, dy, dz);
    if (d > bestD) { bestD = d; bestI = i; }
  }
  assert.ok(bestI >= 0 && bestD > 0.1);
  const mx = (rec.positions[3 * bestI] + rawRecPos[3 * bestI]) / 2;
  const my = (rec.positions[3 * bestI + 1] + rawRecPos[3 * bestI + 1]) / 2;
  const mz = (rec.positions[3 * bestI + 2] + rawRecPos[3 * bestI + 2]) / 2;
  const cmid = trimCorrectionAt(app.runtime, mx, my, mz);
  assert.ok(cmid > 0, 'correction positive near a moved vertex');
  assert.equal(trimCorrectionAt(app.runtime, rc.origin[0] - 100, rc.origin[1], rc.origin[2]), 0);
  assert.equal(trimCorrectionAt(app.runtime, rec.center.x + 300, rec.center.y, rec.center.z), 0);

  // share 0 keeps an all-zero field; share 1 is strictly positive; disabling clears the field
  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim.receptorShare = 0; });
  const rcZero = app.runtime.trimCorrection;
  assert.ok(rcZero && rcZero.values.every((v) => v === 0));
  assert.equal(trimCorrectionAt(app.runtime, mx, my, mz), 0);
  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim.receptorShare = 1; });
  const rcOne = app.runtime.trimCorrection;
  assert.ok(rcOne && rcOne.values.some((v) => v > 0.5));
  assert.ok(trimCorrectionAt(app.runtime, mx, my, mz) > 0);
  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim.enabled = false; });
  assert.equal(app.runtime.trimCorrection, null);
  assert.equal(trimCorrectionAt(app.runtime, mx, my, mz), 0);
  void L;
});

test('trim: colour modes clearance/part/mono without legacy flags', async () => {
  assert.equal(resolveColorMode({ colorMode: 'clearance' }), 'clearance');
  assert.equal(resolveColorMode({ colorMode: 'part' }), 'part');
  assert.equal(resolveColorMode({ colorMode: 'mono' }), 'mono');
  assert.equal(resolveColorMode({ colorMode: 'bogus' }), 'clearance');
  assert.equal(resolveColorMode({}), 'clearance');
  assert.equal(resolveColorMode(null), 'clearance');

  const app = await loadApp('single');
  const rec = app.runtime.receptor, L = app.runtime.ligands[0];
  const mono = COLORS.mono;
  app.store.update(['view'], (s) => { s.view.colorMode = 'clearance'; });
  assert.equal(app.derived.fit.trim.active, false);
  assert.ok(!arraysEqual(rec.colors.subarray(0, 90), new Float32Array(90).fill(COLORS.rec.r), 1e-6));
  assert.ok(app.derived.fit.minClear < 0);

  app.store.update(['view'], (s) => { s.view.colorMode = 'part'; });
  for (let i = 0; i < rec.n; i++) {
    assert.ok(near(rec.colors[3 * i], COLORS.rec.r, 1e-5));
    assert.ok(near(rec.colors[3 * i + 1], COLORS.rec.g, 1e-5));
    assert.ok(near(rec.colors[3 * i + 2], COLORS.rec.b, 1e-5));
  }
  for (let i = 0; i < L.n; i++) {
    assert.ok(near(L.colors[3 * i], L.tint.r, 1e-5));
    assert.ok(near(L.colors[3 * i + 1], L.tint.g, 1e-5));
    assert.ok(near(L.colors[3 * i + 2], L.tint.b, 1e-5));
  }
  assert.ok(near(app.derived.fit.minClear, -0.6793003086776193, 1e-6));

  app.store.update(['view'], (s) => { s.view.colorMode = 'mono'; });
  for (let i = 0; i < rec.n; i++) {
    assert.ok(near(rec.colors[3 * i], mono.r, 1e-5));
    assert.ok(near(rec.colors[3 * i + 1], mono.g, 1e-5));
    assert.ok(near(rec.colors[3 * i + 2], mono.b, 1e-5));
  }
  for (let i = 0; i < L.n; i++) {
    assert.ok(near(L.colors[3 * i], mono.r, 1e-5));
    assert.ok(near(L.colors[3 * i + 1], mono.g, 1e-5));
    assert.ok(near(L.colors[3 * i + 2], mono.b, 1e-5));
  }

  // direct colorLigand accepts string modes; invalid/missing defaults to clearance
  colorLigand(L, rec, 1, 0.2, 0, 'part');
  for (let i = 0; i < 30; i++) {
    assert.ok(near(L.colors[3 * i], L.tint.r, 1e-5));
    assert.ok(near(L.colors[3 * i + 1], L.tint.g, 1e-5));
    assert.ok(near(L.colors[3 * i + 2], L.tint.b, 1e-5));
  }
  colorLigand(L, rec, 1, 0.2, 0, 'mono');
  assert.ok(near(L.colors[0], mono.r, 1e-5));
  assert.ok(near(L.colors[1], mono.g, 1e-5));
});

test('trim: multi-ligand trim only deforms overlapping ligand and keeps per-ligand stats', async () => {
  const app = await loadApp('multi');
  const L0 = app.runtime.ligands[0], L1 = app.runtime.ligands[1];
  const lig1Pos = L1.positions.slice();
  const raw1 = app.derived.fit.ligands[1].minClear;
  assert.ok(near(app.derived.fit.ligands[0].minClear, -0.6793003792211547, 1e-6));
  assert.ok(near(raw1, 1.4673894311680737, 1e-6));
  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0.5, fillet: 1.5 }; });
  const fit = app.derived.fit;
  assert.ok(near(fit.ligands[0].minClear, 0.2, 1e-12));
  assert.ok(near(fit.minClear, 0.2, 1e-12));
  assert.equal(fit.tight, 0);
  assert.ok(near(fit.ligands[1].minClear, raw1, 1e-9));
  assert.ok(arraysEqual(L1.positions, lig1Pos, 0), 'non-interfering ligand stays untouched');
  assert.equal(fit.trim.ligands.length, 2);
  assert.equal(fit.trim.ligands[0].active, true);
  assert.equal(fit.trim.ligands[0].receptorShare, 0.5);
  assert.equal(fit.trim.ligands[0].fillet, 1.5);
  assert.equal(fit.trim.ligands[0].receptorVertices, 1820);
  assert.equal(fit.trim.ligands[0].ligandVertices, 1687);
  assert.ok(near(fit.trim.ligands[0].maxReceptorMm, 0.5619522548806108, 1e-4));
  assert.ok(near(fit.trim.ligands[0].maxLigandMm, 0.5380657503260223, 1e-4));
  assert.deepEqual(fit.trim.ligands[1], {
    active: false, receptorShare: 0.5, fillet: 1.5,
    receptorVertices: 0, ligandVertices: 0, maxReceptorMm: 0, maxLigandMm: 0,
  });
  assert.equal(fit.trim.receptorVertices, 1820);
  assert.equal(fit.trim.ligandVertices, 1687);
  assert.ok(near(fit.trim.maxReceptorMm, 0.5619522548806108, 1e-4));
  assert.ok(near(fit.trim.maxLigandMm, 0.5380657503260223, 1e-4));
  let maxCorr = 0;
  if (app.runtime.trimCorrection) for (const v of app.runtime.trimCorrection.values) if (v > maxCorr) maxCorr = v;
  assert.ok(maxCorr > 0.4);
  assert.ok(L0.positions.length === L0.n * 3 && L1.positions.length === L1.n * 3);
});

test('trim: per-ligand trim combines receptor displacement by max and keeps independent settings', async () => {
  const app = await loadApp('multi');
  const rec = app.runtime.receptor, L0 = app.runtime.ligands[0], L1 = app.runtime.ligands[1];
  // move the second ligand slightly (t=[2,0,0] mm) so both ligands interfere with the receptor
  app.store.update(['fit'], (s) => { s.project.fit.ligands[1].pose.t = [2, 0, 0]; });
  const rawL0 = L0.positions.slice(), rawL1 = L1.positions.slice();
  const rawClear0 = app.derived.fit.ligands[0].minClear, rawClear1 = app.derived.fit.ligands[1].minClear;
  assert.ok(rawClear0 < 0 && rawClear1 < 0);
  assert.equal(app.derived.fit.trim.active, false);
  assert.deepEqual(app.derived.fit.trim.ligands.map((l) => l.active), [false, false]);

  // only ligand 1 enabled: ligand 0 stays untouched and contributes no receptor displacement
  app.store.update(['fit'], (s) => {
    s.project.fit.ligands[0].trim = { enabled: false, receptorShare: 0.5, fillet: 1.5 };
    s.project.fit.ligands[1].trim = { enabled: true, receptorShare: 0.8, fillet: 0 };
  });
  let fit = app.derived.fit, t = fit.trim;
  assert.equal(t.active, true);
  assert.equal(t.ligands[0].active, false);
  assert.equal(t.ligands[0].receptorShare, 0.5);
  assert.equal(t.ligands[0].fillet, 1.5);
  assert.equal(t.ligands[0].receptorVertices, 0);
  assert.equal(t.ligands[1].active, true);
  assert.equal(t.ligands[1].receptorShare, 0.8);
  assert.equal(t.ligands[1].fillet, 0);
  assert.ok(t.ligands[1].receptorVertices > 0 && t.ligands[1].ligandVertices > 0);
  assert.ok(arraysEqual(L0.positions, rawL0, 0), 'disabled ligand 0 stays raw');
  assert.ok(!arraysEqual(L1.positions, rawL1, 1e-4), 'enabled ligand 1 is trimmed');
  assert.ok(near(fit.ligands[0].minClear, rawClear0, 1e-9));
  assert.ok(near(fit.ligands[1].minClear, 0.2, 1e-12));
  const only1 = JSON.parse(JSON.stringify(t));
  const corr1 = app.runtime.trimCorrection;
  assert.ok(corr1 && corr1.values.some((v) => v > 0));
  const sum1 = corr1.values.reduce((s, v) => s + v, 0);
  const max1 = corr1.values.reduce((m, v) => (v > m ? v : m), 0);

  // only ligand 0 enabled: ligand 1 stays raw; independent fields persist in the summary
  app.store.update(['fit'], (s) => {
    s.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0.5, fillet: 1.5 };
    s.project.fit.ligands[1].trim = { enabled: false, receptorShare: 0.8, fillet: 0 };
  });
  fit = app.derived.fit; t = fit.trim;
  assert.equal(t.ligands[0].active, true);
  assert.equal(t.ligands[1].active, false);
  assert.equal(t.ligands[1].receptorShare, 0.8);
  assert.equal(t.ligands[1].fillet, 0);
  assert.equal(t.ligands[1].receptorVertices, 0);
  assert.ok(arraysEqual(L1.positions, rawL1, 0), 'disabled ligand 1 stays raw');
  assert.ok(near(fit.ligands[1].minClear, rawClear1, 1e-9));
  const only0 = JSON.parse(JSON.stringify(t));
  const corr0 = app.runtime.trimCorrection;
  const sum0 = corr0.values.reduce((s, v) => s + v, 0);
  const max0 = corr0.values.reduce((m, v) => (v > m ? v : m), 0);
  assert.ok(sum0 > 0 && sum1 > 0);

  // both enabled: receptor contributions combine by per-vertex max, ligand counts add up
  app.store.update(['fit'], (s) => {
    s.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0.5, fillet: 1.5 };
    s.project.fit.ligands[1].trim = { enabled: true, receptorShare: 0.8, fillet: 0 };
  });
  fit = app.derived.fit; t = fit.trim;
  assert.equal(t.active, true);
  assert.equal(t.ligands[0].active, true);
  assert.equal(t.ligands[1].active, true);
  assert.equal(t.ligands[0].receptorShare, 0.5);
  assert.equal(t.ligands[0].fillet, 1.5);
  assert.equal(t.ligands[1].receptorShare, 0.8);
  assert.equal(t.ligands[1].fillet, 0);
  assert.equal(t.ligands[0].receptorVertices, only0.ligands[0].receptorVertices);
  assert.equal(t.ligands[1].receptorVertices, only1.ligands[1].receptorVertices);
  assert.ok(t.ligands[1].receptorVertices > 0);
  assert.equal(t.receptorVertices, t.ligands[0].receptorVertices + t.ligands[1].receptorVertices);
  assert.equal(t.ligandVertices, t.ligands[0].ligandVertices + t.ligands[1].ligandVertices);
  assert.ok(near(t.maxReceptorMm, Math.max(t.ligands[0].maxReceptorMm, t.ligands[1].maxReceptorMm), 1e-12));
  assert.ok(near(t.maxLigandMm, Math.max(t.ligands[0].maxLigandMm, t.ligands[1].maxLigandMm, 0), 1e-12));
  assert.ok(near(fit.ligands[0].minClear, 0.2, 1e-12));
  assert.ok(near(fit.ligands[1].minClear, 0.2, 1e-12));
  assert.equal(fit.tight, 0);
  const corrBoth = app.runtime.trimCorrection;
  assert.ok(corrBoth && corrBoth.values.length === corr0.values.length);
  const sumBoth = corrBoth.values.reduce((s, v) => s + v, 0);
  const maxBoth = corrBoth.values.reduce((m, v) => (v > m ? v : m), 0);
  assert.ok(maxBoth >= max0 - 1e-9 && maxBoth >= max1 - 1e-9, 'combined receptor correction is per-vertex max');
  assert.ok(sumBoth > sum0 - 1e-9 && sumBoth > sum1 - 1e-9, 'combined correction covers both ligands');

  // resetFit clears every ligand trim (not only the selected one)
  app.actions.resetFit();
  assert.equal('trim' in app.state.project.fit, false);
  for (const lf of app.state.project.fit.ligands) {
    assert.deepEqual(lf.trim, { enabled: false, receptorShare: 0.5, fillet: 1.5 });
  }
  assert.equal(app.derived.fit.trim.active, false);
  assert.deepEqual(app.runtime.trimCorrection, null);
});

test('trim: resetFit clears trim and solveFit no-ops offsets with capped trim stats', async () => {
  const app = await loadApp('single');
  app.store.update(['fit'], (s) => {
    s.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0.3, fillet: 2 };
    s.project.fit.pocketOffset = 0.25;
    s.project.fit.ligands[0].scale = 0.9;
    s.project.fit.ligands[0].pose = { t: [1, 0, 0], r: [0, 0, 10] };
  });
  app.actions.resetFit();
  assert.equal(app.state.project.fit.pocketOffset, 0);
  assert.equal('trim' in app.state.project.fit, false);
  assert.deepEqual(app.state.project.fit.ligands[0].trim, { enabled: false, receptorShare: 0.5, fillet: 1.5 });
  assert.equal(app.state.project.fit.ligands[0].scale, 1);
  assert.equal(app.state.project.fit.ligands[0].offset, 0);
  assert.deepEqual(app.state.project.fit.ligands[0].pose, { t: [1, 0, 0], r: [0, 0, 10] });
  assert.equal(app.runtime.trimCorrection, null);

  const app2 = await loadApp('single');
  app2.store.update(['fit'], (s) => {
    s.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0.5, fillet: 1.5 };
    s.project.fit.ligands[0].pose = { t: [1, 0, 0], r: [0, 0, 10] };
  });
  const rawTrimmed = app2.derived.fit.minClear;
  assert.ok(near(rawTrimmed, 0.2, 1e-12)); // target-capped stats already meet the target
  const snapshot = JSON.stringify(app2.state.project.fit);
  const plan = solveFitPlan(app2.runtime, app2.state, 'half');
  assert.ok(plan);
  assert.equal(JSON.stringify(app2.state.project.fit), snapshot);
  // trim-enabled solveFit now sees the capped stats at target and returns without changing offsets
  assert.equal(plan.pocketOffset, 0);
  assert.equal(plan.ligandOffset, 0);
  assert.ok(plan.stats.trim.active);
  assert.ok(near(plan.stats.minClear, 0.2, 1e-12));
  assert.equal(plan.stats.tight, 0);
  assert.ok(near(plan.stats.contact, 0.7668161434977578, 1e-9));
  assert.ok(near(plan.stats.buried, 0.8707704851202609, 1e-9));
  assert.equal(plan.stats.trim.receptorVertices, 1688);
  assert.equal(plan.stats.trim.ligandVertices, 1652);
  assert.ok(near(plan.stats.trim.maxReceptorMm, 0.8869955306892017, 1e-4));
  assert.ok(near(plan.stats.trim.maxLigandMm, 0.9215382959121412, 1e-4));
  updateFit(app2.runtime, app2.state); // restore runtime to the committed state
  const action = app2.actions.solveFit('half');
  assert.ok(action);
  assert.equal(app2.state.project.fit.pocketOffset, 0);
  assert.equal(app2.state.project.fit.ligands[0].offset, 0);
  assert.equal(action.pocketOffset, 0);
  assert.equal(action.ligandOffset, 0);
  assert.equal(app2.state.project.fit.ligands[0].trim.enabled, true);
  assert.ok(app2.derived.fit.trim.active);
  assert.ok(app2.derived.fit.trim.ligands[0].active);
  assert.ok(near(app2.derived.fit.minClear, 0.2, 1e-12));
  assert.deepEqual(app2.state.project.fit.ligands[0].pose, { t: [1, 0, 0], r: [0, 0, 10] });
  // solveFit on the raw pocket/lig trim config is also a no-op and preserves the trim settings
  const a3 = await loadApp('single');
  a3.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0.5, fillet: 1.5 }; });
  for (const mode of ['pocket', 'lig', 'half']) {
    const p = a3.actions.solveFit(mode);
    assert.ok(p && p.stats && p.stats.trim.active);
    assert.equal(p.pocketOffset, 0);
    assert.equal(p.ligandOffset, 0);
    assert.equal(a3.state.project.fit.pocketOffset, 0);
    assert.equal(a3.state.project.fit.ligands[0].offset, 0);
    assert.ok(near(p.stats.minClear, 0.2, 1e-12));
    assert.equal(p.stats.tight, 0);
    assert.ok(near(p.stats.contact, 0.8414186710150836, 1e-9));
    assert.equal(a3.state.project.fit.ligands[0].trim.enabled, true);
    assert.equal(a3.state.project.fit.ligands[0].trim.receptorShare, 0.5);
    assert.equal(a3.state.project.fit.ligands[0].trim.fillet, 1.5);
  }
});

test('trim: solveFit selects the branch by the selected ligand trim, not other ligands', async () => {
  const app = await loadApp('multi');
  // only ligand 1 is trimmed (and it does not interfere): selected ligand 0 must use the normal fit loop
  app.store.update(['fit'], (s) => {
    s.project.fit.ligands[0].trim = { enabled: false, receptorShare: 0.5, fillet: 1.5 };
    s.project.fit.ligands[1].trim = { enabled: true, receptorShare: 0.8, fillet: 0 };
  });
  let fit = app.derived.fit;
  assert.ok(near(fit.ligands[0].minClear, -0.6793003792211547, 1e-6));
  assert.equal(fit.trim.active, true);
  assert.equal(fit.trim.ligands[0].active, false);
  assert.equal(fit.trim.ligands[1].active, true);
  const p = app.actions.solveFit('half');
  assert.ok(p);
  assert.ok(near(p.pocketOffset, 0.4449006461494532, 1e-6));
  assert.ok(near(p.ligandOffset, 0.4449006461494532, 1e-6));
  assert.ok(near(p.stats.minClear, 0.20076324062043865, 1e-6));
  assert.equal(p.stats.tight, 0);
  assert.ok(near(app.state.project.fit.pocketOffset, 0.4449006461494532, 1e-6));
  assert.ok(near(app.state.project.fit.ligands[0].offset, 0.4449006461494532, 1e-6));
  assert.equal(app.state.project.fit.ligands[0].trim.enabled, false);
  assert.deepEqual(app.state.project.fit.ligands[1].trim, { enabled: true, receptorShare: 0.8, fillet: 0 });

  // now enable the selected ligand's trim as well: capped stats meet the target -> no-op offsets 0/0
  app.store.update(['fit'], (s) => {
    s.project.fit.pocketOffset = 0;
    s.project.fit.ligands[0].offset = 0;
    s.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0.5, fillet: 1.5 };
  });
  const p2 = app.actions.solveFit('half');
  assert.ok(p2);
  assert.equal(p2.pocketOffset, 0);
  assert.equal(p2.ligandOffset, 0);
  assert.ok(near(p2.stats.minClear, 0.2, 1e-12));
  assert.equal(p2.stats.tight, 0);
  assert.ok(near(p2.stats.contact, 0.8414186710150836, 1e-9));
  assert.equal(app.state.project.fit.pocketOffset, 0);
  assert.equal(app.state.project.fit.ligands[0].offset, 0);
  assert.deepEqual(app.state.project.fit.ligands[0].trim, { enabled: true, receptorShare: 0.5, fillet: 1.5 });
  assert.deepEqual(app.state.project.fit.ligands[1].trim, { enabled: true, receptorShare: 0.8, fillet: 0 });
  fit = app.derived.fit;
  assert.equal(fit.trim.receptorVertices, 1820);
  assert.equal(fit.trim.ligandVertices, 1687);
  assert.equal(fit.trim.ligands[1].receptorVertices, 0);
});

test('trim: per-ligand trim edits invalidate fragment cache on a multi-ligand model', async () => {
  const app = await loadApp('multi');
  app.actions.setSplitPreset(0);
  let prev = app.ensureFragments();
  assert.ok(prev.A && prev.B);
  app.store.update(['fit'], (s) => { s.project.fit.ligands[1].trim = { enabled: true, receptorShare: 0.3, fillet: 2 }; });
  assert.equal(app.derived.fragments.A, null);
  assert.equal(app.derived.fragments.B, null);
  let next = app.ensureFragments();
  assert.ok(next.A && next.B);
  assert.notEqual(next.A, prev.A);
  assert.notEqual(next.B, prev.B);
  prev = next;
  app.store.update(['fit'], (s) => { s.project.fit.ligands[1].trim.fillet = 0.5; });
  assert.equal(app.derived.fragments.A, null);
  assert.equal(app.derived.fragments.B, null);
  next = app.ensureFragments();
  assert.ok(next.A && next.B);
  assert.notEqual(next.A, prev.A);
  assert.notEqual(next.B, prev.B);
  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0.5, fillet: 1.5 }; });
  assert.equal(app.derived.fragments.A, null);
  assert.equal(app.derived.fragments.B, null);
  const trimmed = app.ensureFragments();
  assert.ok(trimmed.A && trimmed.B);
  assert.notEqual(trimmed.A, next.A);
  assert.notEqual(trimmed.B, next.B);
});

test('trim: fragment cache invalidates on pose, scale, offset, per-ligand trim and target', async () => {
  const app = await loadApp('single');
  app.actions.setSplitPreset(0);
  let prev = app.ensureFragments();
  assert.ok(prev.A && prev.B && prev.A.total > 0 && prev.B.total > 0);
  const mutations = [
    ['pose', (s) => { s.project.fit.ligands[0].pose.t = [0.5, 0, 0]; }],
    ['scale', (s) => { s.project.fit.ligands[0].scale = 0.95; }],
    ['offset', (s) => { s.project.fit.ligands[0].offset = 0.1; }],
    ['trim', (s) => { s.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0.5, fillet: 1.5 }; }],
    ['trim settings', (s) => { s.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0.2, fillet: 0 }; }],
    ['target', (s) => { s.project.fit.target = 0.25; }],
  ];
  for (const [name, mutate] of mutations) {
    app.store.update(['fit'], mutate);
    assert.equal(app.derived.fragments.A, null, name + ' invalidates cached A half');
    assert.equal(app.derived.fragments.B, null, name + ' invalidates cached B half');
    const next = app.ensureFragments();
    assert.ok(next.A && next.B, name + ' recomputes both halves');
    assert.notEqual(next.A, prev.A, name + ' recomputes fresh A object');
    assert.notEqual(next.B, prev.B, name + ' recomputes fresh B object');
    assert.ok(Number.isFinite(next.A.total) && Number.isFinite(next.B.total));
    prev = next;
  }
  // view-only changes reuse the cached halves
  app.store.update(['view'], (s) => { s.view.showBed = false; s.view.highlightFragments = true; });
  const reused = app.ensureFragments();
  assert.equal(reused.A, prev.A);
  assert.equal(reused.B, prev.B);
});

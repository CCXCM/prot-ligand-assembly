import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  outputMetadata, exportOutput, fitTag, ligandLabel, ligandDims, halfDims,
} from '../web/src/domain/manufacturing/outputs.js';
import { loadApp } from './_helpers.js';

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const nearVec = (a, b, tol = 1e-6) => a.length === b.length && a.every((v, i) => near(v, b[i], tol));

function triVolume(tris) {
  let vol = 0;
  for (let i = 0; i < tris.length; i += 9) {
    const ax = tris[i], ay = tris[i + 1], az = tris[i + 2];
    const bx = tris[i + 3], by = tris[i + 4], bz = tris[i + 5];
    const cx = tris[i + 6], cy = tris[i + 7], cz = tris[i + 8];
    vol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
  }
  return vol;
}
function triDims(tris) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < tris.length; i += 3) for (let a = 0; a < 3; a++) {
    const v = tris[i + a];
    if (v < lo[a]) lo[a] = v;
    if (v > hi[a]) hi[a] = v;
  }
  return { dims: hi.map((h, a) => h - lo[a]), lo, hi };
}
function findPlanePoint(app) {
  const rt = app.runtime;
  const c = rt.ligands[0].c;
  const plane = app.getSplitPlane();
  const n = plane.normal, d = plane.d;
  const l = Math.hypot(n.x, n.y), t1 = new THREE.Vector3(n.y / l, -n.x / l, 0), t2 = new THREE.Vector3().crossVectors(n, t1);
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 20000; i++) {
    const u = (rnd() - 0.5) * 80, v = (rnd() - 0.5) * 80;
    const p = new THREE.Vector3().copy(c).addScaledVector(n, d - c.dot(n)).addScaledVector(t1, u).addScaledVector(t2, v);
    if (rt.receptor.sdf.at(p.x, p.y, p.z) < -7 && p.distanceTo(c) > 12) return p;
  }
  throw new Error('no plane point');
}

test('outputs: metadata defaults for the single-ligand fixture', async () => {
  const app = await loadApp('single');
  const outs = app.derived.outputs;
  assert.deepEqual(outs.map((o) => o.id), ['receptor', 'ligand:0', 'ligands_all', 'halfA', 'halfB', 'stand', 'dowelBase']);
  assert.deepEqual(outs.map((o) => o.label), ['受体', '配体 X77', '全部配体', 'A 半', 'B 半', '展示支架', '立柱底板']);
  const rec = outs[0];
  assert.equal(rec.kind, 'receptor');
  assert.equal(rec.available, true);
  assert.equal(rec.reason, '');
  assert.ok(nearVec(rec.dims, [75.867581, 54.541422, 45.479164], 1e-3));
  assert.ok(near(rec.volume, 39709.96323745878, 1e-6));
  assert.equal(rec.fitsBed, true);
  const lig = outs[1];
  assert.equal(lig.kind, 'ligand');
  assert.ok(nearVec(lig.dims, [14.169052124023438, 11.974018812179565, 11.849371910095215], 1e-6));
  assert.ok(near(lig.volume, 469.24611702828724, 1e-6));
  assert.equal(lig.fitsBed, true);
  const all = outs[2];
  assert.equal(all.kind, 'ligands');
  assert.ok(nearVec(all.dims, lig.dims, 1e-6));
  assert.ok(near(all.volume, 469.24611702828724, 1e-6));
  for (const id of ['halfA', 'halfB']) {
    const o = outs.find((x) => x.id === id);
    assert.equal(o.kind, 'half');
    assert.equal(o.available, false);
    assert.equal(o.dims.join(), '0,0,0');
    assert.equal(o.volume, 0);
    assert.match(o.reason, /拆分/);
  }
  assert.match(outs.find((x) => x.id === 'stand').reason, /支架/);
  assert.match(outs.find((x) => x.id === 'dowelBase').reason, /立柱/);
});

test('outputs: multi-ligand labels, dims, volumes and combined bounds', async () => {
  const app = await loadApp('multi');
  const outs = app.derived.outputs;
  assert.deepEqual(outs.map((o) => o.id), ['receptor', 'ligand:0', 'ligand:1', 'ligands_all', 'halfA', 'halfB', 'stand', 'dowelBase']);
  const l0 = outs.find((o) => o.id === 'ligand:0'), l1 = outs.find((o) => o.id === 'ligand:1');
  assert.equal(l0.label, '配体 X77');
  assert.equal(l1.label, '辅因子 SPH');
  assert.ok(near(l1.volume, 63.234931483501505, 1e-4));
  assert.ok(nearVec(l1.dims, [5.000001907348633, 5.000001490116119, 4.999999046325684], 1e-4));
  const all = outs.find((o) => o.id === 'ligands_all');
  assert.equal(all.label, '全部配体');
  assert.ok(near(all.volume, l0.volume + l1.volume, 1e-6));
  assert.ok(nearVec(all.dims, [36.11089515686035, 14.430491924285889, 15.557255744934082], 1e-3));
  assert.equal(all.reason, '');
  assert.equal(outputMetadata(app.state, app.runtime, {}).length, 8);
  assert.deepEqual(outputMetadata(app.state, app.runtime, {}).map((o) => [o.id, o.available]), outs.map((o) => [o.id, o.available]));
});

test('outputs: split / stand / dowel enablement, dims, volumes and bed fit', async () => {
  const app = await loadApp('single');
  app.actions.setSplitPreset(0);
  let outs = app.derived.outputs;
  const hA = outs.find((o) => o.id === 'halfA'), hB = outs.find((o) => o.id === 'halfB');
  assert.equal(hA.available, true);
  assert.equal(hA.reason, '');
  assert.ok(nearVec(hA.dims, [57.5276240019207, 50.88259556363037, 25.9810805777946], 1e-3));
  assert.ok(nearVec(hB.dims, [57.69066856210878, 49.390886890087344, 35.328490100875406], 1e-3));
  assert.ok(near(hA.volume, 18233.32634485568, 1e-4));
  assert.ok(near(hB.volume, 21474.63630662175, 1e-4));
  assert.ok(near(hA.volume + hB.volume, 39707.96265147743, 1e-3));
  // direct helpers agree with derived metadata
  assert.ok(nearVec(ligandDims(app.state, app.runtime, 0), outs.find((o) => o.id === 'ligand:0').dims, 1e-9));
  assert.ok(nearVec(halfDims(app.state, app.runtime, 'A'), hA.dims, 1e-9));
  assert.equal(fitTag(1), 'fit_1.00mm-per-A');
  assert.equal(fitTag(1.5), 'fit_1.50mm-per-A');
  assert.equal(ligandLabel({ name: 'X77', role: '' }, 0, 1), '配体 X77');
  assert.equal(ligandLabel({ name: 'X77', role: '' }, 0, 2), '配体 1 · X77');
  assert.equal(ligandLabel({ name: 'SPH', role: '辅因子' }, 1, 2), '辅因子 SPH');

  app.store.update(['stand'], (s) => { s.project.stand.enabled = true; });
  const stOut = app.derived.outputs.find((o) => o.id === 'stand');
  assert.equal(stOut.available, true);
  assert.equal(stOut.reason, '');
  assert.ok(nearVec(stOut.dims, [68, 68, 31.38063278198242], 1e-6));
  assert.ok(near(stOut.volume, 24930.775505740323, 1e-6));
  assert.equal(app.derived.stand.size, 68);
  assert.ok(near(app.derived.stand.volume, stOut.volume, 1e-9));

  app.store.update(['connectors.dowel'], (s) => { s.project.connectors.dowel.enabled = true; });
  const dwOut = app.derived.outputs.find((o) => o.id === 'dowelBase');
  assert.equal(dwOut.available, true);
  assert.equal(dwOut.reason, '');
  assert.ok(nearVec(dwOut.dims, [44, 44, 31.73164463043213], 1e-6));
  assert.ok(near(dwOut.volume, 6016.986298701979, 1e-4));
  assert.equal(dwOut.fitsBed, true);

  // disabled windows carry reasons
  app.store.update(['split'], (s) => { s.project.split.enabled = false; });
  outs = app.derived.outputs;
  assert.equal(outs.find((o) => o.id === 'halfA').available, false);
  assert.equal(outs.find((o) => o.id === 'dowelBase').available, false);
  assert.match(outs.find((o) => o.id === 'dowelBase').reason, /拆分/);

  // bed fit checks against the smallest printer bed preset and a tiny custom bed
  app.store.update(['manufacturing'], (s) => { s.project.manufacturing.bed = [10, 10, 10]; });
  outs = app.derived.outputs;
  assert.ok(outs.filter((o) => o.available).every((o) => o.fitsBed === false));
  app.store.update(['manufacturing'], (s) => { s.project.manufacturing.bed = [500, 500, 500]; });
  assert.ok(app.derived.outputs.every((o) => o.fitsBed === true));
});

test('outputs: exportData receptor / ligand / ligands_all filenames, counts and scaling', async () => {
  const app = await loadApp('single');
  const rec = app.exportData('receptor');
  assert.equal(rec.id, 'receptor');
  assert.equal(rec.filename, 'receptor_6w63_fit_1.00mm-per-A.stl');
  assert.ok(rec.triangles instanceof Float64Array);
  assert.equal(rec.triangles.length / 9, 148316);
  assert.deepEqual(rec.info, { triangles: 148316, kind: 'receptor' });
  assert.deepEqual(rec.warnings, []);
  assert.equal(rec.summary, '已导出 receptor_6w63_fit_1.00mm-per-A.stl（148316 个三角形，单位 mm）');
  const rd = triDims(rec.triangles);
  assert.ok(nearVec(rd.dims, app.derived.outputs[0].dims, 1e-2));

  const lig = app.exportData('ligand:0');
  assert.equal(lig.filename, 'ligand_x77_fit_1.00mm-per-A.stl');
  assert.equal(lig.triangles.length / 9, 4902);
  assert.deepEqual(lig.info, { triangles: 4902, k: 0, name: 'X77', role: '', kind: 'ligand' });
  assert.equal(lig.summary, '已导出 ligand_x77_fit_1.00mm-per-A.stl（4902 个三角形，单位 mm）');

  const all = app.exportData('ligands_all');
  assert.equal(all.filename, 'ligands_all_fit_1.00mm-per-A.stl');
  assert.equal(all.triangles.length / 9, 4902);
  assert.deepEqual(all.info, { triangles: 4902, count: 1, names: ['X77'], kind: 'ligands' });

  // scale change updates filename, dims and keeps topology
  app.store.update(['fit'], (s) => { s.project.fit.scale = 1.5; });
  const rec15 = app.exportData('receptor');
  assert.equal(rec15.filename, 'receptor_6w63_fit_1.50mm-per-A.stl');
  assert.equal(rec15.triangles.length, rec.triangles.length);
  assert.ok(nearVec(triDims(rec15.triangles).dims, rd.dims.map((v) => v * 1.5), 1e-2));

  assert.throws(() => app.exportData('ligand:9'), /配体不存在/);
  assert.throws(() => app.exportData('bogus'), /未知的导出项/);
  assert.throws(() => app.exportData('halfA'), /先在“拆分”页启用拆分/);
});

test('outputs: half exports, holes, face-down orientation and dowel/post variant', async () => {
  const app = await loadApp('single');
  app.actions.setSplitPreset(0);

  // split enabled, faceDown true, holes enabled, no magnets
  let hA = app.exportData('halfA');
  assert.equal(hA.filename, 'receptor_6w63_halfA_holes_facedown_fit_1.00mm-per-A.stl');
  assert.equal(hA.triangles.length / 9, 66864);
  assert.equal(hA.info.kind, 'half');
  assert.equal(hA.info.side, 'A');
  assert.equal(hA.info.holes, 0);
  assert.equal(hA.info.skipped.length, 0);
  assert.equal(hA.info.open, 0);
  assert.equal(hA.info.dowel, false);
  assert.equal(hA.info.faceDown, true);
  assert.equal(hA.info.holeR, null);
  assert.equal(hA.info.depth, null);
  assert.ok(hA.summary.includes('receptor_6w63_halfA_holes_facedown_fit_1.00mm-per-A.stl'));
  assert.ok(hA.summary.includes('66864 个三角形'));
  assert.ok(hA.summary.includes('未打孔'));
  const hd = triDims(hA.triangles);
  assert.ok(near(hd.lo[2], 0, 1e-6)); // cut face on the bed
  assert.ok(near((hd.lo[0] + hd.hi[0]) / 2, 0, 1e-2));
  assert.ok(near((hd.lo[1] + hd.hi[1]) / 2, 0, 1e-2));
  const hB = app.exportData('halfB');
  assert.equal(hB.filename, 'receptor_6w63_halfB_holes_facedown_fit_1.00mm-per-A.stl');
  assert.equal(hB.info.triangles, 85872);
  assert.ok(near(triDims(hB.triangles).lo[2], 0, 1e-6));

  // faceDown off
  app.store.update(['manufacturing'], (s) => { s.project.manufacturing.faceDown = false; });
  const hPlain = app.exportData('halfA');
  assert.equal(hPlain.filename, 'receptor_6w63_halfA_holes_fit_1.00mm-per-A.stl');
  assert.equal(hPlain.info.faceDown, false);
  assert.equal(hPlain.info.triangles, 66864);
  app.store.update(['manufacturing'], (s) => { s.project.manufacturing.faceDown = true; });

  // holes off
  app.store.update(['connectors.magnet'], (s) => { s.project.connectors.magnet.holesEnabled = false; });
  const hNoHoles = app.exportData('halfA');
  assert.equal(hNoHoles.filename, 'receptor_6w63_halfA_facedown_fit_1.00mm-per-A.stl');
  assert.equal(hNoHoles.info.holes, 0);
  assert.ok(hNoHoles.summary.includes('未打孔'));
  app.store.update(['connectors.magnet'], (s) => { s.project.connectors.magnet.holesEnabled = true; });

  // add a plane magnet pair: one pocket per half
  const point = findPlanePoint(app);
  app.actions.addPlanePair(point);
  hA = app.exportData('halfA');
  assert.equal(hA.filename, 'receptor_6w63_halfA_holes_facedown_fit_1.00mm-per-A.stl');
  assert.equal(hA.info.holes, 1);
  assert.equal(hA.info.triangles, 66992);
  assert.ok(hA.summary.includes('含 1 个磁铁孔'));
  const hBm = app.exportData('halfB');
  assert.equal(hBm.info.holes, 1);
  assert.equal(hBm.info.triangles, 86000);

  // dowel enabled: SDF-marched half with bore + magnet pockets, shared base frame, no face-down
  app.store.update(['connectors.dowel'], (s) => { s.project.connectors.dowel.enabled = true; });
  const hPost = app.exportData('halfA');
  assert.equal(hPost.filename, 'receptor_6w63_halfA_holes_post_fit_1.00mm-per-A.stl');
  assert.equal(hPost.info.dowel, true);
  assert.equal(hPost.info.faceDown, false);
  assert.equal(hPost.info.holes, 1);
  assert.ok(near(hPost.info.holeR, 3.15, 1e-9));
  assert.ok(near(hPost.info.depth, 11.485835552215576, 1e-6));
  assert.equal(hPost.info.triangles, 240548);
  assert.ok(hPost.summary.includes('含 1 个磁铁孔'));
  assert.ok(hPost.summary.includes('含 ⌀3.15 mm 立柱孔（深 11.5 mm）'));
  assert.equal(hPost.triangles.length / 9, 240548);
});

test('outputs: stand and dowel base exports match the plans and triangle soup', async () => {
  const app = await loadApp('single');
  app.actions.setSplitPreset(0);
  app.store.update(['stand'], (s) => { s.project.stand.enabled = true; });
  const plan = app.derived.stand;
  assert.equal(plan.size, 68);
  assert.ok(near(plan.topMax, 31.38063278198242, 1e-6));
  assert.ok(near(plan.volume, 24930.775505740323, 1e-6));
  const es = app.exportData('stand');
  assert.equal(es.filename, 'stand_fit_1.00mm-per-A.stl');
  assert.equal(es.info.kind, 'stand');
  assert.equal(es.info.triangles, 35200);
  assert.equal(es.info.triangles, es.triangles.length / 9);
  assert.ok(near(es.info.size, 68, 1e-12));
  assert.ok(near(es.info.topMax, plan.topMax, 1e-12));
  assert.ok(near(es.info.volume, plan.volume, 1e-12));
  assert.equal(es.info.effLift, 15);
  assert.equal(es.info.baseH, 3);
  assert.ok(es.summary.includes('stand_fit_1.00mm-per-A.stl'));
  assert.ok(es.summary.includes('35200 个三角形'));
  assert.ok(es.summary.includes('68.0 × 31.4 mm'));
  assert.ok(es.summary.includes('体积 24.9 cm³'));
  assert.ok(es.summary.includes('底面 z=0'));
  const sd = triDims(es.triangles);
  assert.ok(near(sd.lo[2], 0, 1e-6));
  assert.ok(nearVec([sd.dims[0], sd.dims[1], sd.hi[2] - sd.lo[2]], [68, 68, plan.topMax], 0.05));
  assert.ok(near(Math.abs(triVolume(es.triangles)), plan.volume, 0.01 * plan.volume));

  // dowel base
  app.store.update(['connectors.dowel'], (s) => { s.project.connectors.dowel.enabled = true; });
  const info = app.dowelInfo();
  assert.ok(info.auto);
  assert.equal(info.baseR, 22);
  assert.equal(info.postR, 3);
  assert.ok(near(info.spread, 29.20616373302047, 1e-6));
  assert.ok(near(info.rim, 3.353647724276513, 1e-6));
  assert.ok(near(info.top, -16.175704956054688, 1e-6));
  assert.ok(near(info.bottom, -19.175704956054688, 1e-6));
  assert.ok(near(info.lenA, 23.335331439971924, 1e-6));
  assert.ok(near(info.lenB, 28.73164463043213, 1e-6));
  assert.ok(nearVec(info.dims, [44, 44, 31.73164463043213], 1e-6));
  assert.ok(near(info.volume, 6.016986298701979, 1e-6));
  assert.ok(near(info.volumeMm3, 6016.986298701979, 1e-4));
  assert.deepEqual(info.orientation, { az: 0, el: 90 });
  assert.equal(info.axis, 'com');
  assert.equal(info.offU, 0);
  assert.equal(info.offV, 0);
  assert.equal(info.frame.U.length, 3);
  assert.equal(info.frame.W.length, 3);
  assert.deepEqual(info.warnings, []);
  const eb = app.exportData('dowelBase');
  assert.equal(eb.filename, 'post_base_dia6.0_depth3.0_fit_1.00mm-per-A.stl');
  assert.equal(eb.info.kind, 'dowelBase');
  assert.equal(eb.info.triangles, 514);
  assert.equal(eb.triangles.length / 9, 514);
  assert.ok(near(eb.info.volume, info.volume, 1e-12));
  assert.ok(near(eb.info.volumeMm3, info.volumeMm3, 1e-9));
  assert.ok(eb.summary.includes('post_base_dia6.0_depth3.0_fit_1.00mm-per-A.stl'));
  assert.ok(eb.summary.includes('底板 ⌀44.0 × 3.0 mm'));
  assert.ok(eb.summary.includes('立柱 ⌀6.0 mm'));
  assert.ok(eb.summary.includes('底面方位 0° / 仰角 90°'));
  const bd = triDims(eb.triangles);
  assert.ok(near(bd.lo[2], 0, 1e-6));
  assert.ok(near(Math.abs(triVolume(eb.triangles)), info.volumeMm3, 0.02 * info.volumeMm3));
  assert.equal(app.dowelHalfSdfTris('A').tris.length / 9, 239856);
});

test('outputs: exportOutput throws clear errors for unavailable parts and missing runtime', async () => {
  const e = (fn, re) => assert.throws(fn, (err) => { assert.ok(err instanceof Error); assert.match(err.message, re); return true; });
  const app = await loadApp('single');
  const e2 = (id, re) => e(() => app.exportData(id), re);
  e2('halfA', /先在“拆分”页启用拆分/);
  e2('halfB', /先在“拆分”页启用拆分/);
  e2('stand', /先在“支架”页启用展示支架/);
  e2('dowelBase', /先在“连接”页启用立柱/);
  app.store.update(['connectors.dowel'], (s) => { s.project.connectors.dowel.enabled = true; });
  e2('dowelBase', /先在“拆分”页启用拆分/);
  const empty = (await import('../web/src/app/app.js')).createApp();
  e(() => empty.exportData('receptor'), /还没有载入模型/);
  e(() => exportOutput('receptor', app.state, null, {}), /还没有载入模型/);
  assert.throws(() => exportOutput('receptor', app.state, null, undefined), /还没有载入模型/);
});
test('outputs: geometry-derived metadata matches export geometry across frames, trim and cache changes', async () => {
  const app = await loadApp('single');
  const checkMeta = (id, tolRel) => {
    const out = app.derived.outputs.find((o) => o.id === id);
    const exp = app.exportData(id);
    const d = triDims(exp.triangles);
    assert.ok(nearVec(out.dims, d.dims, 1e-6), id + ' dims match exported STL bbox');
    const tv = Math.abs(triVolume(exp.triangles));
    assert.ok(near(out.volume, tv, tolRel * Math.max(1, tv)), id + ' volume matches exported triangle soup');
  };
  checkMeta('receptor', 1e-6);
  checkMeta('ligand:0', 1e-6);

  // callers receive copies of cached dims; mutating them must not poison the memo
  const meta0 = outputMetadata(app.state, app.runtime, {});
  const recDims0 = meta0.find((o) => o.id === 'receptor').dims[0];
  meta0.find((o) => o.id === 'receptor').dims[0] = 999;
  assert.equal(outputMetadata(app.state, app.runtime, {}).find((o) => o.id === 'receptor').dims[0], recDims0);

  // split: face-down on vs off changes the exported frame; metadata follows each frame exactly
  app.actions.setSplitPreset(0);
  checkMeta('halfA', 1e-6);
  checkMeta('halfB', 1e-6);
  const fdOnDims = app.derived.outputs.find((o) => o.id === 'halfA').dims.slice();
  app.store.update(['manufacturing'], (s) => { s.project.manufacturing.faceDown = false; });
  const fdOffDims = app.derived.outputs.find((o) => o.id === 'halfA').dims.slice();
  assert.ok(!nearVec(fdOnDims, fdOffDims, 1e-3), 'face-down changes the half dims');
  checkMeta('halfA', 1e-6);
  checkMeta('halfB', 1e-6);
  // direct call bypassing the derived cache still sees the new faceDown state
  assert.ok(nearVec(outputMetadata(app.state, app.runtime, {}).find((o) => o.id === 'halfA').dims, fdOffDims, 1e-9));
  app.store.update(['manufacturing'], (s) => { s.project.manufacturing.faceDown = true; });
  assert.ok(nearVec(app.derived.outputs.find((o) => o.id === 'halfA').dims, fdOnDims, 1e-9));

  // dowel: default and rotated frames; SDF-marched half volume tolerance 0.25%, base exact
  app.store.update(['connectors.dowel'], (s) => { s.project.connectors.dowel.enabled = true; });
  checkMeta('halfA', 0.0025);
  checkMeta('halfB', 0.0025);
  checkMeta('dowelBase', 1e-6);
  const dowelDimsA0 = app.derived.outputs.find((o) => o.id === 'halfA').dims.slice();
  const dowelMeta = app.derived.outputs.find((o) => o.id === 'halfA');
  const dowelExp = app.exportData('halfA');
  const dowelTriVol = Math.abs(triVolume(dowelExp.triangles));
  assert.ok(near(dowelMeta.volume, dowelTriVol, 0.0025 * dowelTriVol));
  app.store.update(['connectors.dowel'], (s) => { Object.assign(s.project.connectors.dowel, { az: 90, el: 30 }); });
  checkMeta('halfA', 0.0025);
  checkMeta('halfB', 0.0025);
  checkMeta('dowelBase', 1e-6);
  const dowelDimsRot = app.derived.outputs.find((o) => o.id === 'halfA').dims.slice();
  assert.ok(!nearVec(dowelDimsA0, dowelDimsRot, 1e-3), 'rotation changes the half export frame');

  // view-only changes reuse cached output metadata; bed changes only fitsBed; direct calls stay fresh
  const viewRef = app.derived.outputs;
  app.store.update(['view'], (s) => { s.view.showBed = false; s.view.autoRotate = true; });
  assert.equal(app.derived.outputs, viewRef);
  app.store.update(['manufacturing'], (s) => { s.project.manufacturing.bed = [10, 10, 10]; });
  assert.equal(app.derived.outputs.find((o) => o.id === 'halfA').fitsBed, false);
  assert.ok(nearVec(app.derived.outputs.find((o) => o.id === 'halfA').dims, dowelDimsRot, 1e-9));
  app.store.update(['manufacturing'], (s) => { s.project.manufacturing.bed = [180, 180, 180]; });
  checkMeta('halfA', 0.0025);

  // trim-aware metadata: receptor / ligand / dowel half all follow the trimmed geometry
  const baseRecVol = app.derived.outputs.find((o) => o.id === 'receptor').volume;
  const baseLigVol = app.derived.outputs.find((o) => o.id === 'ligand:0').volume;
  const baseDowelVol = app.derived.outputs.find((o) => o.id === 'halfA').volume;
  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0.5, fillet: 1.5 }; });
  assert.ok(app.runtime.trimCorrection);
  checkMeta('receptor', 1e-6);
  checkMeta('ligand:0', 1e-6);
  checkMeta('halfA', 0.0025);
  checkMeta('halfB', 0.0025);
  assert.ok(Math.abs(app.derived.outputs.find((o) => o.id === 'receptor').volume - baseRecVol) > 0.001);
  assert.ok(Math.abs(app.derived.outputs.find((o) => o.id === 'ligand:0').volume - baseLigVol) > 0.001);
  assert.ok(Math.abs(app.derived.outputs.find((o) => o.id === 'halfA').volume - baseDowelVol) > 0.01);
  // direct call while trim is active sees the trimmed meshes too
  const directTrim = outputMetadata(app.state, app.runtime, {}).find((o) => o.id === 'halfA');
  assert.ok(nearVec(directTrim.dims, app.derived.outputs.find((o) => o.id === 'halfA').dims, 1e-9));
  assert.ok(near(directTrim.volume, app.derived.outputs.find((o) => o.id === 'halfA').volume, 1e-9));

  // disabling trim restores the baseline metadata (no stale cache leak)
  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim.enabled = false; });
  assert.equal(app.runtime.trimCorrection, null);
  checkMeta('receptor', 1e-6);
  checkMeta('ligand:0', 1e-6);
  checkMeta('halfA', 0.0025);
  assert.ok(near(app.derived.outputs.find((o) => o.id === 'receptor').volume, baseRecVol, 1e-6));
  assert.ok(near(app.derived.outputs.find((o) => o.id === 'ligand:0').volume, baseLigVol, 1e-6));
  assert.equal(app.derived.outputs.find((o) => o.id === 'halfA').dims.join(), dowelDimsRot.join());
});
test('outputs: dowel SDF half metadata dims exact and volume accepted within 1% with pocket offset and magnet holes', async () => {
  const app = await loadApp('single');
  app.actions.setSplitPreset(0);
  app.store.update(['connectors.dowel'], (s) => { s.project.connectors.dowel.enabled = true; });
  app.store.update(['fit'], (s) => { s.project.fit.pocketOffset = 0.4449; });
  app.actions.addPlanePair(await findPlanePoint(app));
  for (const id of ['halfA', 'halfB', 'dowelBase']) {
    const meta = app.derived.outputs.find((o) => o.id === id);
    const exp = app.exportData(id);
    const d = triDims(exp.triangles);
    const tv = Math.abs(triVolume(exp.triangles));
    assert.ok(nearVec(meta.dims, d.dims, 1e-6), id + ' dims exact');
    const tol = id === 'dowelBase' ? 1e-6 : 0.01;
    assert.ok(near(meta.volume, tv, tol * Math.max(1, tv)), id + ' volume within tolerance (' + meta.volume + ' vs ' + tv + ')');
  }
});

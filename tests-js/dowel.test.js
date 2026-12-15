import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { dowelMatrix, dowelBaseTris, dowelPreviewTris, dowelHalfSdfTris, dowelHalfSdfStats, dowelPlan, dowelInfo } from '../web/src/domain/connectors/dowel.js';
import { loadApp } from './_helpers.js';

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const nearVec = (a, b, tol = 1e-6) => a.length === b.length && a.every((v, i) => near(v, b[i], tol));
const arraysMaxDiff = (a, b) => {
  let d = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) d = Math.max(d, Math.abs(a[i] - b[i]));
  return d;
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function triAnalyse(tris) {
  const key = (i) => Math.round(tris[i] * 1e4) + ',' + Math.round(tris[i + 1] * 1e4) + ',' + Math.round(tris[i + 2] * 1e4);
  const edges = new Map();
  let zmin = Infinity, zmax = -Infinity, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < tris.length; i += 9) {
    const k = [key(i), key(i + 3), key(i + 6)];
    for (let e = 0; e < 3; e++) {
      const p = k[e], q = k[(e + 1) % 3], u = p < q ? p + '>' + q : q + '>' + p;
      edges.set(u, (edges.get(u) || 0) + 1);
    }
    for (let j = 0; j < 3; j++) {
      const x = tris[i + 3 * j], y = tris[i + 3 * j + 1], z = tris[i + 3 * j + 2];
      zmin = Math.min(zmin, z); zmax = Math.max(zmax, z);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  let open = 0;
  for (const c of edges.values()) if (c % 2) open++;
  return { nT: tris.length / 9, open, zmin, dims: [x1 - x0, y1 - y0, zmax - zmin], x0, x1, y0, y1 };
}
const enableDowel = async (patch = {}) => {
  const app = await loadApp('single');
  app.actions.setSplitPreset(0);
  app.store.update(['connectors.dowel'], (s) => {
    Object.assign(s.project.connectors.dowel, {
      enabled: true, az: 0, el: 90, axis: 'com', offU: 0, offV: 0,
      diameter: 6, depth: 3, gap: 0.15, baseDiameter: 44, baseThickness: 3,
    }, patch);
  });
  return app;
};
const frameOrthogonal = (frame) => {
  for (const axis of [frame.U, frame.V, frame.W]) {
    assert.ok(near(Math.hypot(...axis), 1, 1e-9), 'unit axis');
  }
  assert.ok(near(dot(frame.U, frame.V), 0, 1e-9));
  assert.ok(near(dot(frame.U, frame.W), 0, 1e-9));
  assert.ok(near(dot(frame.V, frame.W), 0, 1e-9));
  assert.ok(nearVec(cross(frame.U, frame.V), frame.W, 1e-9), 'right-handed frame');
};

test('dowel: default plan, anchors, preview matrix, info and base/half exports', async () => {
  const app = await enableDowel();
  const plan = app.derived.dowel;
  const info = app.dowelInfo();
  assert.equal(plan.valid, true);
  assert.equal(plan.reason, '');
  assert.equal(plan.auto, true);
  assert.deepEqual(plan.warnings, []);
  assert.deepEqual(plan.orientation, { az: 0, el: 90 });
  assert.equal(plan.axis, 'com');
  assert.equal(plan.offU, 0);
  assert.equal(plan.offV, 0);
  assert.ok(near(plan.u0, 1.005098316700377, 1e-9));
  assert.ok(near(plan.v0, 16.904688495236687, 1e-9));
  assert.ok(near(plan.top, -16.175704956054688, 1e-9));
  assert.ok(near(plan.bottom, -19.175704956054688, 1e-9));
  assert.ok(near(plan.baseR, 22, 1e-9));
  assert.ok(near(plan.postR, 3, 1e-9));
  assert.ok(near(plan.spread, 29.20616373302047, 1e-9));
  assert.ok(near(plan.rim, 3.353647724276513, 1e-9));
  assert.equal(plan.baseDia, 44);
  assert.equal(plan.baseThk, 3);
  assert.equal(plan.postDia, 6);
  assert.equal(plan.holeDepth, 3);
  assert.equal(plan.gap, 0.15);

  frameOrthogonal(plan.frame);
  assert.ok(nearVec(plan.frame.U, [0, -1, 0], 1e-9));
  assert.ok(nearVec(plan.frame.V, [1, 0, 0], 1e-9));
  assert.ok(nearVec(plan.frame.W, [0, 0, 1], 1e-9));
  const centerExpected = [
    plan.frame.U[0] * plan.u0 + plan.frame.V[0] * plan.v0 + plan.frame.W[0] * plan.bottom,
    plan.frame.U[1] * plan.u0 + plan.frame.V[1] * plan.v0 + plan.frame.W[1] * plan.bottom,
    plan.frame.U[2] * plan.u0 + plan.frame.V[2] * plan.v0 + plan.frame.W[2] * plan.bottom,
  ];
  assert.ok(nearVec(plan.frame.center_model, centerExpected, 1e-9));
  assert.ok(nearVec(plan.frame.origin_model, plan.frame.center_model, 1e-9));
  assert.ok(near(plan.posts.A.len, 23.335331439971924, 1e-9));
  assert.ok(near(plan.posts.B.len, 28.73164463043213, 1e-9));
  for (const side of ['A', 'B']) {
    const a = plan.posts[side].anchor;
    assert.ok(a && a.pole && Number.isFinite(a.pole.x) && Number.isFinite(a.pole.y) && Number.isFinite(a.pole.z));
    assert.ok(Number.isFinite(a.floor) && Number.isFinite(a.mouth));
    assert.ok(a.floor > a.mouth);
    assert.ok(nearVec([a.inward.x, a.inward.y, a.inward.z], plan.frame.W, 1e-9));
    // post axis point maps into the base plate radius in the base frame
    const dx = a.pole.x - plan.frame.center_model[0], dy = a.pole.y - plan.frame.center_model[1], dz = a.pole.z - plan.frame.center_model[2];
    const bu = dx * plan.frame.U[0] + dy * plan.frame.U[1] + dz * plan.frame.U[2];
    const bv = dx * plan.frame.V[0] + dy * plan.frame.V[1] + dz * plan.frame.V[2];
    assert.ok(Math.hypot(bu, bv) <= plan.baseR + 1e-6);
  }

  // preview matrix: base-frame -> model coordinates [U V W | center_model]
  const mat = dowelMatrix(plan);
  assert.ok(mat instanceof THREE.Matrix4);
  const appMat = app.dowelMatrix();
  assert.ok(appMat instanceof THREE.Matrix4);
  assert.ok(nearVec(Array.from(mat.elements), Array.from(appMat.elements), 1e-12));
  const expectedElements = [
    plan.frame.U[0], plan.frame.U[1], plan.frame.U[2], 0,
    plan.frame.V[0], plan.frame.V[1], plan.frame.V[2], 0,
    plan.frame.W[0], plan.frame.W[1], plan.frame.W[2], 0,
    plan.frame.center_model[0], plan.frame.center_model[1], plan.frame.center_model[2], 1,
  ];
  assert.ok(nearVec(Array.from(mat.elements), expectedElements, 1e-9));
  assert.ok(nearVec(new THREE.Vector3(0, 0, 0).applyMatrix4(mat).toArray(), plan.frame.center_model, 1e-9));
  assert.ok(nearVec(new THREE.Vector3(0, 0, 1).transformDirection(mat).toArray(), plan.frame.W, 1e-9));

  // preview tris equal base tris; base sits on z=0 in the base frame
  const baseT = app.dowelBaseTris();
  const prevT = app.dowelPreviewTris();
  assert.ok(baseT && prevT && baseT.plan === prevT.plan);
  assert.deepEqual(Array.from(prevT.tris), Array.from(baseT.tris));
  assert.equal(baseT.tris.length / 9, 514);

  // info
  assert.equal(info.valid, true);
  assert.equal(info.auto, true);
  assert.equal(info.scale, 1);
  assert.deepEqual(info.orientation, { az: 0, el: 90 });
  assert.equal(info.axis, 'com');
  assert.equal(info.offU, 0);
  assert.equal(info.offV, 0);
  assert.equal(info.baseR, 22);
  assert.equal(info.postR, 3);
  assert.ok(near(info.top, -16.175704956054688, 1e-9));
  assert.ok(near(info.bottom, -19.175704956054688, 1e-9));
  assert.ok(near(info.spread, 29.20616373302047, 1e-9));
  assert.ok(near(info.rim, 3.353647724276513, 1e-9));
  assert.ok(near(info.lenA, 23.335331439971924, 1e-9));
  assert.ok(near(info.lenB, 28.73164463043213, 1e-9));
  assert.ok(near(info.floorA, 7.159626483917236, 1e-9));
  assert.ok(near(info.floorB, 12.555939674377443, 1e-9));
  assert.equal(info.baseH, 3);
  assert.ok(nearVec(info.dims, [44, 44, 31.73164463043213], 1e-6));
  assert.ok(near(info.volume, 6.016986298701979, 1e-6));
  assert.ok(near(info.volumeMm3, 6016.986298701979, 1e-4));
  assert.deepEqual(info.warnings, []);
  assert.equal(info.reason, '');
  assert.ok(info.frame && nearVec(info.frame.W, [0, 0, 1], 1e-9));

  // outputs metadata and base STL export
  const meta = app.derived.outputs.find((o) => o.id === 'dowelBase');
  assert.equal(meta.available, true);
  assert.equal(meta.reason, '');
  assert.ok(nearVec(meta.dims, [44, 44, 31.73164463043213], 1e-6));
  assert.ok(near(meta.volume, 6016.986298701979, 1e-4));
  assert.deepEqual(meta.warnings, []);
  const eb = app.exportData('dowelBase');
  assert.equal(eb.filename, 'post_base_dia6.0_depth3.0_fit_1.00mm-per-A.stl');
  assert.equal(eb.triangles.length / 9, 514);
  const baseA = triAnalyse(eb.triangles);
  assert.equal(baseA.open, 0);
  assert.ok(near(baseA.zmin, 0, 1e-4));
  assert.ok(near(baseA.x0, -22, 0.01) && near(baseA.x1, 22, 0.01));
  assert.ok(near(eb.info.volume, info.volume, 1e-9));
  assert.ok(near(eb.info.volumeMm3, info.volumeMm3, 1e-6));
  assert.ok(eb.summary.includes('底板 ⌀44.0 × 3.0 mm'));
  assert.ok(eb.summary.includes('立柱 ⌀6.0 mm'));
  assert.ok(eb.summary.includes('底面方位 0° / 仰角 90°'));
  assert.ok(eb.summary.includes('底面 z=0'));
  assert.deepEqual(eb.warnings, []);

  // both drilled halves are closed and exported in the shared base frame above the plate
  for (const side of ['A', 'B']) {
    const exp = app.exportData('half' + side);
    const an = triAnalyse(exp.triangles);
    assert.equal(an.open, 0, 'half ' + side + ' closed');
    assert.ok(an.zmin > 3, 'half ' + side + ' sits above the base plate top (' + an.zmin + ')');
    assert.equal(exp.info.dowel, true);
    assert.equal(exp.info.faceDown, false);
    assert.ok(near(exp.info.holeR, 3.15, 1e-9));
    assert.ok(exp.info.depth > 0);
    assert.ok(exp.summary.includes('立柱孔'));
    assert.deepEqual(exp.warnings, []);
  }
  assert.equal(app.exportData('halfA').info.triangles, 239856);
});

test('dowel: arbitrary az/el orientations build valid rotated base frames and closed exports', async () => {
  const app = await enableDowel();
  for (const [az, el] of [[90, 30], [0, -13]]) {
    app.store.update(['connectors.dowel'], (s) => {
      s.project.connectors.dowel.az = az;
      s.project.connectors.dowel.el = el;
    });
    const plan = app.derived.dowel;
    const info = app.dowelInfo();
    assert.equal(plan.valid, true, 'valid for az ' + az + ' el ' + el);
    assert.deepEqual(plan.orientation, { az, el });
    frameOrthogonal(plan.frame);
    const rad = Math.PI / 180;
    const expectedW = [Math.cos(el * rad) * Math.cos(az * rad), Math.cos(el * rad) * Math.sin(az * rad), Math.sin(el * rad)];
    assert.ok(nearVec(plan.frame.W, expectedW, 1e-9));
    const centerExpected = [
      plan.frame.U[0] * plan.u0 + plan.frame.V[0] * plan.v0 + plan.frame.W[0] * plan.bottom,
      plan.frame.U[1] * plan.u0 + plan.frame.V[1] * plan.v0 + plan.frame.W[1] * plan.bottom,
      plan.frame.U[2] * plan.u0 + plan.frame.V[2] * plan.v0 + plan.frame.W[2] * plan.bottom,
    ];
    assert.ok(nearVec(plan.frame.center_model, centerExpected, 1e-9));
    assert.equal(plan.orientation.az, az);
    assert.ok(Array.isArray(plan.warnings));
    assert.equal(info.valid, true);
    assert.deepEqual(info.orientation, { az, el });
    assert.ok(nearVec(info.frame.W, expectedW, 1e-9));
    assert.ok(plan.top > plan.bottom);

    const eb = app.exportData('dowelBase');
    const baseA = triAnalyse(eb.triangles);
    assert.equal(baseA.open, 0);
    assert.ok(near(baseA.zmin, 0, 1e-4));
    assert.ok(near(baseA.x0, -22, 0.02) && near(baseA.x1, 22, 0.02));
    assert.ok(near(eb.info.volume, info.volume, 1e-9));
    assert.ok(eb.summary.includes('底面方位 ' + az + '° / 仰角 ' + el + '°'));
    assert.ok(near(eb.info.volumeMm3, info.volumeMm3, 1e-6));
    assert.ok(info.volume > 0 && info.dims[0] === 44 && info.dims[1] === 44);
    // preview matrix maps the base frame onto the model frame for this orientation
    const mat = app.dowelMatrix();
    assert.ok(nearVec(new THREE.Vector3(0, 0, 0).applyMatrix4(mat).toArray(), plan.frame.center_model, 1e-9));
    assert.ok(nearVec(new THREE.Vector3(0, 0, 1).transformDirection(mat).toArray(), expectedW, 1e-9));

    const half = app.exportData('halfA');
    const halfA = triAnalyse(half.triangles);
    assert.equal(halfA.open, 0);
    assert.ok(halfA.zmin > 3);
    assert.equal(half.info.dowel, true);
    assert.equal(half.info.faceDown, false);
    assert.ok(near(half.info.holeR, 3.15, 1e-9));
    assert.ok(half.info.depth > 0);
    assert.ok(half.summary.includes('立柱孔'));
  }
});

test('dowel: centre axis and U/V offsets move the base centre; warnings propagate to outputs', async () => {
  const app = await enableDowel();
  const def = app.derived.dowel;
  for (const axis of ['mid', 'low']) {
    app.store.update(['connectors.dowel'], (s) => { s.project.connectors.dowel.axis = axis; });
    const p = app.derived.dowel;
    assert.equal(p.valid, true);
    assert.equal(p.axis, axis);
    assert.ok(!nearVec(p.frame.center_model, def.frame.center_model, 1e-3), axis + ' should change the base centre');
    assert.ok(nearVec(p.frame.center_model, [
      p.frame.U[0] * p.u0 + p.frame.V[0] * p.v0 + p.frame.W[0] * p.bottom,
      p.frame.U[1] * p.u0 + p.frame.V[1] * p.v0 + p.frame.W[1] * p.bottom,
      p.frame.U[2] * p.u0 + p.frame.V[2] * p.v0 + p.frame.W[2] * p.bottom,
    ], 1e-9));
  }
  // small offsets remain valid and shift u0/v0/frame centre exactly
  app.store.update(['connectors.dowel'], (s) => {
    s.project.connectors.dowel.axis = 'com';
    s.project.connectors.dowel.offU = 3;
    s.project.connectors.dowel.offV = 2;
  });
  const shifted = app.derived.dowel;
  assert.equal(shifted.valid, true);
  assert.equal(shifted.offU, 3);
  assert.equal(shifted.offV, 2);
  assert.ok(near(shifted.u0, def.u0 + 3, 1e-9));
  assert.ok(near(shifted.v0, def.v0 + 2, 1e-9));
  assert.ok(nearVec(shifted.frame.center_model, [
    def.frame.center_model[0] + 2, def.frame.center_model[1] - 3, def.frame.center_model[2],
  ], 1e-6));
  const eShift = app.exportData('dowelBase');
  assert.equal(triAnalyse(eShift.triangles).open, 0);
  assert.ok(near(triAnalyse(eShift.triangles).zmin, 0, 1e-4));

  // large offset still finds a fallback plan but warns; warnings appear on the plan, outputs and export
  app.store.update(['connectors.dowel'], (s) => { s.project.connectors.dowel.offU = 5; s.project.connectors.dowel.offV = -2; });
  const warned = app.derived.dowel;
  assert.equal(warned.valid, true);
  assert.ok(warned.warnings.length >= 1);
  assert.ok(warned.warnings.some((w) => w.includes('立柱') || w.includes('兜底')));
  const metaW = app.derived.outputs.find((o) => o.id === 'dowelBase');
  assert.equal(metaW.available, true);
  assert.deepEqual(metaW.warnings, warned.warnings);
  const ew = app.exportData('dowelBase');
  assert.deepEqual(ew.warnings, warned.warnings);
  for (const w of warned.warnings) assert.ok(ew.summary.includes(w));
  const iw = app.dowelInfo();
  assert.deepEqual(iw.warnings, warned.warnings);
});

test('dowel: invalid base diameter / extreme offset are flagged with a reason and export fallbacks', async () => {
  const app = await enableDowel();
  app.store.update(['connectors.dowel'], (s) => { s.project.connectors.dowel.baseDiameter = 5; });
  let plan = app.derived.dowel;
  let info = app.dowelInfo();
  assert.equal(plan.valid, false);
  assert.match(plan.reason, /底板直径过小，无法容纳立柱/);
  assert.deepEqual(plan.warnings, []);
  assert.equal(info.valid, false);
  assert.equal(info.reason, plan.reason);
  assert.deepEqual(info.dims, [0, 0, 0]);
  assert.equal(info.volume, 0);
  assert.equal(info.volumeMm3, 0);
  assert.deepEqual(info.warnings, []);
  assert.equal(dowelBaseTris(app.state, app.runtime, plan), null);
  assert.equal(dowelPreviewTris(app.state, app.runtime, plan), null);
  assert.equal(dowelHalfSdfTris(app.state, app.runtime, 'A', plan), null);
  assert.equal(app.dowelBaseTris(), null);
  assert.equal(app.dowelPreviewTris(), null);
  assert.equal(app.dowelHalfSdfTris('A'), null);
  assert.equal(app.dowelMatrix(), null);
  const meta = app.derived.outputs.find((o) => o.id === 'dowelBase');
  assert.equal(meta.available, false);
  assert.equal(meta.reason, plan.reason);
  assert.deepEqual(meta.dims, [0, 0, 0]);
  assert.equal(meta.volume, 0);
  assert.deepEqual(meta.warnings, []);
  assert.throws(() => app.exportData('dowelBase'), /底板直径过小，无法容纳立柱/);
  // halves fall back to the plain face-down half with a warning instead of a post bore
  const half = app.exportData('halfA');
  assert.equal(half.filename, 'receptor_6w63_halfA_holes_facedown_fit_1.00mm-per-A.stl');
  assert.equal(half.info.triangles, 66864);
  assert.equal(half.info.dowel, false);
  assert.equal(half.info.holeR, null);
  assert.ok(half.warnings.length === 1 && half.warnings[0].includes('立柱底座不可用'));
  assert.ok(half.warnings[0].includes(plan.reason));
  assert.ok(half.summary.includes('未打孔'));

  // base too small / posts too large: no usable post location; extreme offsets clamp to ±60
  app.store.update(['connectors.dowel'], (s) => { s.project.connectors.dowel.baseDiameter = 20; });
  plan = app.derived.dowel;
  assert.equal(plan.valid, false);
  assert.match(plan.reason, /没有可用的立柱位置|立柱/);
  app.store.update(['connectors.dowel'], (s) => {
    s.project.connectors.dowel.baseDiameter = 44;
    s.project.connectors.dowel.offU = 400;
    s.project.connectors.dowel.offV = 0;
  });
  plan = app.derived.dowel;
  assert.equal(plan.valid, false);
  assert.equal(plan.offU, 60);
  assert.match(plan.reason, /没有可用的立柱位置/);
  const meta2 = app.derived.outputs.find((o) => o.id === 'dowelBase');
  assert.equal(meta2.available, false);
  assert.match(meta2.reason, /没有可用的立柱位置/);
});

test('dowel: scale 1.5 export and project document roundtrip preserve the base frame', async () => {
  const app = await enableDowel();
  app.store.update(['fit'], (s) => { s.project.fit.scale = 1.5; });
  const info15 = app.dowelInfo();
  assert.equal(info15.valid, true);
  assert.equal(info15.baseR, 22);
  assert.equal(info15.postR, 3);
  assert.equal(info15.dims[0], 44);
  assert.ok(info15.volume > 0 && info15.volumeMm3 > 0);
  assert.ok(near(info15.volumeMm3, info15.volume * 1000, 1e-6));
  const eb15 = app.exportData('dowelBase');
  const an15 = triAnalyse(eb15.triangles);
  assert.equal(an15.open, 0);
  assert.ok(near(an15.zmin, 0, 1e-4));
  assert.equal(eb15.filename, 'post_base_dia6.0_depth3.0_fit_1.50mm-per-A.stl');
  assert.ok(eb15.summary.includes('fit_1.50mm-per-A'));
  assert.ok(near(eb15.info.volume, info15.volume, 1e-9));
  const meta15 = app.derived.outputs.find((o) => o.id === 'dowelBase');
  assert.ok(near(meta15.volume, info15.volumeMm3, 1e-4));
  assert.deepEqual(meta15.warnings, info15.warnings);
  const half15 = app.exportData('halfA');
  assert.equal(half15.info.dowel, true);
  assert.equal(triAnalyse(half15.triangles).open, 0);

  // project document roundtrip keeps orientation, centre and the resulting frame/matrix
  app.store.update(['fit'], (s) => { s.project.fit.scale = 1; });
  app.store.update(['connectors.dowel'], (s) => {
    Object.assign(s.project.connectors.dowel, { az: 90, el: 30, axis: 'mid', offU: 2, offV: -1 });
  });
  const before = app.derived.dowel;
  assert.equal(before.valid, true);
  const matBefore = app.dowelMatrix();
  const doc = app.actions.buildProjectDocument();
  assert.deepEqual(doc.connectors.dowel, {
    enabled: true, az_deg: 90, el_deg: 30, axis: 'mid', offset_u_mm: 2, offset_v_mm: -1,
    diameter_mm: 6, depth_mm: 3, gap_mm: 0.15, base_diameter_mm: 44, base_thickness_mm: 3,
  });
  app.actions.applyProjectDocument(doc);
  assert.deepEqual(app.state.project.connectors.dowel, {
    enabled: true, az: 90, el: 30, axis: 'mid', offU: 2, offV: -1,
    diameter: 6, depth: 3, gap: 0.15, baseDiameter: 44, baseThickness: 3,
  });
  const after = app.derived.dowel;
  assert.equal(after.valid, true);
  assert.deepEqual(after.orientation, { az: 90, el: 30 });
  assert.equal(after.axis, 'mid');
  assert.equal(after.offU, 2);
  assert.equal(after.offV, -1);
  assert.ok(nearVec(after.frame.center_model, before.frame.center_model, 1e-6));
  assert.ok(nearVec(after.frame.U, before.frame.U, 1e-9));
  assert.ok(nearVec(after.frame.V, before.frame.V, 1e-9));
  assert.ok(nearVec(after.frame.W, before.frame.W, 1e-9));
  const matAfter = app.dowelMatrix();
  assert.ok(nearVec(Array.from(matAfter.elements), Array.from(matBefore.elements), 1e-6));
  // domain helpers work directly from state/runtime too
  const direct = dowelPlan(app.state, app.runtime);
  assert.equal(direct.valid, true);
  const dirInfo = dowelInfo(app.state, app.runtime, direct);
  assert.equal(dirInfo.valid, true);
  assert.deepEqual(dirInfo.orientation, { az: 90, el: 30 });
});
test('dowel: trim correction feeds SDF half exports, keeps them closed and matches grid stats within 0.25%', async () => {
  const app = await enableDowel();
  const baseA = app.exportData('halfA');
  const baseB = app.exportData('halfB');
  const baseBase = app.exportData('dowelBase');
  const baseAAn = triAnalyse(baseA.triangles);
  assert.equal(app.runtime.trimCorrection, null);
  assert.equal(baseA.info.dowel, true);
  assert.equal(baseA.info.faceDown, false);

  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0.5, fillet: 1.5 }; });
  const rc = app.runtime.trimCorrection;
  assert.ok(rc && rc.values instanceof Float32Array);
  assert.ok(rc.values.some((v) => v > 0.4));
  const plan = app.derived.dowel;
  const trimA = app.exportData('halfA');
  const trimB = app.exportData('halfB');
  const trimBase = app.exportData('dowelBase');
  const trimAAn = triAnalyse(trimA.triangles);
  const trimBAn = triAnalyse(trimB.triangles);
  const trimBaseAn = triAnalyse(trimBase.triangles);

  // exported trimmed half differs from the untrimmed one, stays closed and valid in the base frame
  assert.ok(trimA.triangles.length !== baseA.triangles.length || arraysMaxDiff(trimA.triangles, baseA.triangles) > 0.05, 'trim changes the SDF half geometry');
  assert.ok(trimA.info.triangles !== baseA.info.triangles || trimA.triangles.length !== baseA.triangles.length || arraysMaxDiff(trimA.triangles, baseA.triangles) > 0.05);
  assert.equal(trimAAn.open, 0);
  assert.equal(trimBAn.open, 0);
  assert.equal(trimBaseAn.open, 0);
  assert.equal(trimA.info.dowel, true);
  assert.equal(trimA.info.faceDown, false);
  assert.equal(trimB.info.dowel, true);
  assert.ok(trimA.triangles.length > 0 && trimB.triangles.length > 0);
  assert.equal(trimBase.info.triangles, 514);
  assert.ok(near(trimBaseAn.zmin, 0, 1e-4));

  // dowelHalfSdfStats is the fast metadata volume; compare against exported triangle-soup volume
  const triVol = (tris) => {
    let vol = 0;
    for (let i = 0; i < tris.length; i += 9) {
      const ax = tris[i], ay = tris[i + 1], az = tris[i + 2];
      const bx = tris[i + 3], by = tris[i + 4], bz = tris[i + 5];
      const cx = tris[i + 6], cy = tris[i + 7], cz = tris[i + 8];
      vol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
    }
    return Math.abs(vol);
  };
  const stA = dowelHalfSdfStats(app.state, app.runtime, 'A', plan);
  const stB = dowelHalfSdfStats(app.state, app.runtime, 'B', plan);
  assert.ok(stA && stB);
  const expVolA = triVol(trimA.triangles);
  const expVolB = triVol(trimB.triangles);
  assert.ok(near(stA.volume, expVolA, 0.0025 * expVolA), `SDF half A volume ${stA.volume} vs exported ${expVolA} within 0.25%`);
  assert.ok(near(stB.volume, expVolB, 0.0025 * expVolB), `SDF half B volume ${stB.volume} vs exported ${expVolB} within 0.25%`);
  assert.ok(nearVec(stA.dims, trimAAn.dims, 1e-4));
  const meta = app.derived.outputs;
  const metaA = meta.find((o) => o.id === 'halfA'), metaB = meta.find((o) => o.id === 'halfB'), metaBase = meta.find((o) => o.id === 'dowelBase');
  assert.ok(nearVec(metaA.dims, trimAAn.dims, 1e-6));
  assert.ok(nearVec(metaB.dims, trimBAn.dims, 1e-6));
  assert.ok(nearVec(metaBase.dims, trimBaseAn.dims, 1e-6));
  assert.ok(near(metaA.volume, stA.volume, 1e-6));
  assert.ok(near(metaB.volume, stB.volume, 1e-6));
  assert.ok(near(metaBase.volume, triVol(trimBase.triangles), 1e-6 * triVol(trimBase.triangles)));

  // the SDF export really applies trimCorrectionAt (zeroing the correction changes the half geometry)
  const sc = app.state.project.fit.scale;
  const withCorr = dowelHalfSdfTris(app.state, app.runtime, 'A', plan);
  const saved = app.runtime.trimCorrection;
  app.runtime.trimCorrection = null;
  const noCorr = dowelHalfSdfTris(app.state, app.runtime, 'A', plan);
  const noCorrStats = dowelHalfSdfStats(app.state, app.runtime, 'A', plan);
  app.runtime.trimCorrection = saved;
  assert.ok(withCorr && noCorr && noCorrStats);
  const mmWith = Array.from(withCorr.tris, (v) => v * sc);
  const mmNo = Array.from(noCorr.tris, (v) => v * sc);
  assert.ok(mmWith.length !== mmNo.length || arraysMaxDiff(mmWith, mmNo) > 0.05, 'trimCorrection changes the SDF half');
  assert.ok(Math.abs(stA.volume - noCorrStats.volume) > 0.01, 'trim correction changes SDF half volume');
  assert.equal(triAnalyse(mmWith).open, 0);

  // disabling trim restores the baseline half geometry and clears the correction field
  app.store.update(['fit'], (s) => { s.project.fit.ligands[0].trim.enabled = false; });
  assert.equal(app.runtime.trimCorrection, null);
  const restored = app.exportData('halfA');
  const restoredAn = triAnalyse(restored.triangles);
  assert.equal(restoredAn.open, 0);
  assert.ok(nearVec(restoredAn.dims, baseAAn.dims, 1e-9));
  assert.ok(near(restored.info.triangles, baseA.info.triangles, 0));
  const restoredBase = app.exportData('dowelBase');
  assert.ok(nearVec(triAnalyse(restoredBase.triangles).dims, triAnalyse(baseBase.triangles).dims, 1e-9));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  splitN, splitCenter, splitAnchor, splitD, planeBasis, volumeFraction, normalAngles, setSplitNormal,
} from '../web/src/domain/split/split.js';
import { loadApp } from './_helpers.js';

const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;
const nearVec = (v, arr, tol = 1e-9) => arr.every((x, i) => near(v.getComponent ? v.getComponent(i) : v[i], x, tol));

test('split: splitN convention and normalAngles round trip', () => {
  assert.ok(nearVec(splitN({ az: 0, el: 0 }), [1, 0, 0]));
  assert.ok(nearVec(splitN({ az: 90, el: 0 }), [0, 1, 0]));
  assert.ok(nearVec(splitN({ az: 0, el: 90 }), [0, 0, 1]));
  assert.ok(nearVec(splitN({ az: 180, el: 0 }), [-1, 0, 0]));
  const s = { az: 27.5, el: 36.9 };
  const n = splitN(s);
  assert.ok(near(n.length(), 1, 1e-12));
  const angles = normalAngles(n);
  assert.ok(near(angles.az, s.az, 1e-9));
  assert.ok(near(angles.el, s.el, 1e-9));
  assert.deepEqual(setSplitNormal(n), angles);
  // clamping out-of-range components
  assert.ok(near(normalAngles(new THREE.Vector3(0, 0, 2)).el, 90, 1e-9));
});

test('split: anchor, center, d and offset units', () => {
  const center = new THREE.Vector3(3, 4, 5);
  const a1 = splitAnchor({ anchor: null }, center);
  assert.ok(nearVec(a1, [3, 4, 5]));
  assert.notEqual(a1, center);
  a1.set(9, 9, 9);
  assert.deepEqual(center.toArray(), [3, 4, 5]);

  const a2 = splitAnchor({ anchor: [1, 2, 3] }, center);
  assert.ok(nearVec(a2, [1, 2, 3]));

  const runtime = { ligands: [{ c: new THREE.Vector3(7, 8, 9) }, { c: new THREE.Vector3(1, 1, 1) }] };
  assert.ok(nearVec(splitCenter(runtime, 0), [7, 8, 9]));
  assert.ok(nearVec(splitCenter(runtime, 1), [1, 1, 1]));
  assert.ok(nearVec(splitCenter(runtime, 5), [0, 0, 0]));
  assert.ok(nearVec(splitCenter(null, 0), [0, 0, 0]));
  const c0 = splitCenter(runtime, 0);
  c0.set(0, 0, 0);
  assert.ok(nearVec(runtime.ligands[0].c, [7, 8, 9]));

  // offset is in mm, converted to angstrom with the fit scale; anchor overrides the ligand center
  const split = { az: 0, el: 0, offset: 2, anchor: [1, 2, 3] };
  const d = splitD(split, center, 2);
  assert.ok(near(d, 1 + 2 / 2, 1e-12));
  const split2 = { az: 0, el: 0, offset: 0, anchor: null };
  assert.ok(near(splitD(split2, center, 1), 3, 1e-12));
  assert.ok(near(splitD({ az: 180, el: 0, offset: 0, anchor: [1, 0, 0] }, center, 1), -1, 1e-12));
});

test('split: planeBasis is orthonormal, right-handed and handles vertical normals', () => {
  for (const n of [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0.3, -0.5, 0.8).normalize()]) {
    const [t1, t2] = planeBasis(n);
    assert.ok(near(t1.length(), 1, 1e-12));
    assert.ok(near(t2.length(), 1, 1e-12));
    assert.ok(near(t1.dot(n), 0, 1e-12));
    assert.ok(near(t2.dot(n), 0, 1e-12));
    assert.ok(near(t1.dot(t2), 0, 1e-12));
    const cross = new THREE.Vector3().crossVectors(n, t1);
    assert.ok(nearVec(cross, t2.toArray(), 1e-12));
  }
});

test('split: volumeFraction counts inside samples on the A side (n.x <= d)', () => {
  const samples = new Float32Array([
    -1, 0, 0, 0.5, 0, 0, 1, 0, 0, 2, 0, 0,
    0, -3, 1, 0, 4, -2,
  ]);
  const n = new THREE.Vector3(1, 0, 0);
  assert.equal(volumeFraction(samples, n, 0), 3 / 6);
  assert.equal(volumeFraction(samples, n, 1), 5 / 6);
  assert.equal(volumeFraction(samples, n, -1), 1 / 6);
  assert.equal(volumeFraction(samples, n, 100), 1);
  assert.equal(volumeFraction(samples, n, -100), 0);
  assert.equal(volumeFraction(new Float32Array(), n, 0), 0.5);
  assert.equal(volumeFraction(null, n, 0), 0.5);
});

test('split: app preset selection, flip and defaults on the single-ligand fixture', async () => {
  const app = await loadApp('single');
  const sp0 = app.state.project.split;
  assert.equal(sp0.enabled, false);
  assert.equal(sp0.offset, 0);
  assert.equal(sp0.anchor, null);
  // loadBundle seeds angles from splitPresets[0]
  const preset0 = app.model.splitPresets[0].n;
  const seeded = normalAngles(new THREE.Vector3(...preset0));
  assert.ok(near(sp0.az, seeded.az, 1e-9));
  assert.ok(near(sp0.el, seeded.el, 1e-9));
  assert.deepEqual(app.derived.split.normal, app.model.splitPresets[0].n);
  assert.ok(near(app.derived.split.d, app.model.splitPresets[0].d, 1e-6));
  assert.equal(app.derived.split.fracA, 0.5);

  assert.equal(app.actions.setSplitPreset('nope'), false);
  assert.equal(app.state.project.split.enabled, false);
  assert.equal(app.actions.setSplitPreset(99), false);
  assert.equal(app.actions.setSplitPreset(-1), false);

  assert.equal(app.actions.setSplitPreset(0), true);
  assert.deepEqual(app.state.project.split, { ...app.state.project.split, enabled: true, offset: 0, anchor: null });
  assert.ok(nearVec(app.derived.split.normal, preset0, 1e-12));
  const ligC = app.runtime.ligands[0].c;
  const expectedD = ligC.dot(new THREE.Vector3(...preset0));
  assert.ok(near(app.derived.split.d, expectedD, 1e-9));
  assert.ok(near(app.derived.split.fracA, 0.4597554763117677, 1e-9));
  assert.ok(nearVec(app.derived.split.anchor, ligC.toArray(), 1e-9));

  for (const [name, vec] of [['x', [1, 0, 0]], ['y', [0, 1, 0]], ['z', [0, 0, 1]]]) {
    assert.equal(app.actions.setSplitPreset(name), true);
    assert.equal(app.state.project.split.enabled, true);
    assert.equal(app.state.project.split.offset, 0);
    assert.equal(app.state.project.split.anchor, null);
    assert.ok(nearVec(app.derived.split.normal, vec, 1e-12));
  }

  app.actions.setSplitPreset(0);
  app.store.update(['split'], (s) => { s.project.split.offset = 2; });
  const before = app.derived.split;
  const fracBefore = before.fracA;
  app.actions.flipSplit();
  const after = app.derived.split;
  assert.ok(nearVec(after.normal, before.normal.map((v) => -v), 1e-12));
  assert.ok(near(after.d, -before.d, 1e-9));
  assert.ok(near(app.state.project.split.offset, -2, 1e-12));
  assert.ok(near(after.fracA + fracBefore, 1, 1e-12));
  // flipping twice returns to the original state
  app.actions.flipSplit();
  assert.ok(nearVec(app.derived.split.normal, before.normal, 1e-12));
  assert.ok(near(app.derived.split.d, before.d, 1e-9));
  assert.ok(near(app.derived.split.fracA, fracBefore, 1e-12));
});

test('split: switching selected ligand freezes the anchor; presets re-anchor', async () => {
  const app = await loadApp('multi');
  app.actions.setSplitPreset(0);
  const n = new THREE.Vector3(...app.derived.split.normal);
  const c0 = app.runtime.ligands[0].c.clone();
  const c1 = app.runtime.ligands[1].c.clone();
  const d0 = app.derived.split.d;
  const frac0 = app.derived.split.fracA;

  assert.equal(app.actions.selectLigand(1), true);
  assert.deepEqual(app.state.project.split.anchor, [c0.x, c0.y, c0.z]);
  assert.ok(near(app.derived.split.d, d0, 1e-12));
  assert.ok(near(app.derived.split.fracA, frac0, 1e-12));
  assert.ok(nearVec(app.derived.split.anchor, c0.toArray(), 1e-12));

  // switching again while an anchor is frozen does not move the plane
  assert.equal(app.actions.selectLigand(0), true);
  assert.deepEqual(app.state.project.split.anchor, [c0.x, c0.y, c0.z]);
  assert.ok(near(app.derived.split.d, d0, 1e-12));
  assert.equal(app.actions.selectLigand(0), false);
  assert.equal(app.actions.selectLigand(9), false);

  // picking preset 2 clears the frozen anchor, so the plane passes through the selected ligand's centre
  assert.equal(app.actions.selectLigand(1), true);
  assert.ok(nearVec(app.state.project.split.anchor, c0.toArray(), 1e-12));
  assert.equal(app.actions.setSplitPreset(1), true);
  assert.equal(app.state.project.split.anchor, null);
  const preset1 = new THREE.Vector3(...app.model.splitPresets[1].n);
  assert.ok(nearVec(app.derived.split.normal, preset1.toArray(), 1e-12));
  assert.ok(near(app.derived.split.d, c1.dot(preset1), 1e-9));
  assert.ok(near(app.derived.split.fracA, volumeFraction(app.runtime.insideSamples, preset1, c1.dot(preset1)), 1e-12));
});

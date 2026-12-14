import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { GIZMO_STEPS, translatePose, rotatePose } from '../web/src/domain/fit/manipulation.js';
import { DEG } from '../web/src/domain/units.js';

const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;
const rotMatrix = (r) => new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(r[0] * DEG, r[1] * DEG, r[2] * DEG, 'XYZ'));
const matrixNear = (A, B, tol = 1e-9) => A.elements.every((v, i) => near(v, B.elements[i], tol));

test('manipulation: GIZMO_STEPS constants match the Round-2 contract', () => {
  assert.deepEqual(GIZMO_STEPS, {
    translate: { fine: 0.1, coarse: 1.0 },
    rotate: { fine: 1, coarse: 15 },
  });
  assert.equal(Object.isFrozen(GIZMO_STEPS), false);
});

test('manipulation: translatePose adds axis * deltaMm and returns a fresh pose', () => {
  const pose = { t: [1, -2, 3], r: [10, 20, 30] };
  const snapshot = JSON.parse(JSON.stringify(pose));
  const moved = translatePose(pose, new THREE.Vector3(1, 0, 0), 0.1);
  assert.deepEqual(moved, { t: [1.1, -2, 3], r: [10, 20, 30] });
  assert.notEqual(moved, pose);
  assert.notEqual(moved.t, pose.t);
  assert.notEqual(moved.r, pose.r);
  assert.deepEqual(pose, snapshot);

  // array axes are accepted and the pose arrays are not mutated
  const moved2 = translatePose(pose, [0, 1, 0], 1.0);
  assert.ok(near(moved2.t[0], 1, 1e-12));
  assert.ok(near(moved2.t[1], -1, 1e-12));
  assert.ok(near(moved2.t[2], 3, 1e-12));
  const diagonal = translatePose({ t: [0, 0, 0], r: [0, 0, 0] }, new THREE.Vector3(1, 1, 1).normalize(), GIZMO_STEPS.translate.coarse * 3);
  assert.ok(near(diagonal.t[0], 3 / Math.sqrt(3), 1e-9));
  assert.ok(near(diagonal.t[1], 3 / Math.sqrt(3), 1e-9));
  assert.ok(near(diagonal.t[2], 3 / Math.sqrt(3), 1e-9));

  // translate does not affect rotation; fallback pose defaults when pose is missing
  assert.deepEqual(translatePose(pose, [0, 0, 1], -0.5).r, [10, 20, 30]);
  assert.deepEqual(translatePose(null, [1, 0, 0], 2), { t: [2, 0, 0], r: [0, 0, 0] });
});

test('manipulation: rotatePose pre-multiplies world rotation, keeps translation and converts to Euler XYZ', () => {
  const pose = { t: [1.5, -2, 0], r: [0, 0, 0] };
  const snapshot = JSON.parse(JSON.stringify(pose));
  const r90 = rotatePose(pose, new THREE.Vector3(0, 0, 1), 90);
  assert.deepEqual(r90.t, [1.5, -2, 0]);
  assert.notEqual(r90.t, pose.t);
  assert.notEqual(r90.r, pose.r);
  r90.r.forEach((v, i) => assert.ok(near(v, [0, 0, 90][i], 1e-9), 'r[' + i + ']=' + v));
  assert.deepEqual(pose, snapshot);

  // composition: new R = Q(axis, angle) * R0 (world-space pre-multiply), translation fixed
  const start = { t: [3, 4, 5], r: [10, 20, 30] };
  const axis = new THREE.Vector3(1, 2, -1).normalize();
  const turned = rotatePose(start, axis, 35);
  const expected = new THREE.Matrix4().makeRotationAxis(axis, 35 * DEG).multiply(rotMatrix(start.r));
  assert.ok(matrixNear(rotMatrix(turned.r), expected, 1e-9));
  assert.deepEqual(turned.t, start.t);

  // order matters: applying Z then X differs from X then Z
  const zx = rotatePose(rotatePose({ t: [0, 0, 0], r: [0, 0, 0] }, new THREE.Vector3(0, 0, 1), 90), new THREE.Vector3(1, 0, 0), 90);
  const xz = rotatePose(rotatePose({ t: [0, 0, 0], r: [0, 0, 0] }, new THREE.Vector3(1, 0, 0), 90), new THREE.Vector3(0, 0, 1), 90);
  assert.ok(!matrixNear(rotMatrix(zx.r), rotMatrix(xz.r), 1e-6));
  const ex = new THREE.Matrix4().makeRotationX(90 * DEG).multiply(new THREE.Matrix4().makeRotationZ(90 * DEG));
  assert.ok(matrixNear(rotMatrix(zx.r), ex, 1e-9));
  const ez = new THREE.Matrix4().makeRotationZ(90 * DEG).multiply(new THREE.Matrix4().makeRotationX(90 * DEG));
  assert.ok(matrixNear(rotMatrix(xz.r), ez, 1e-9));

  // array axis + inverse rotation round-trips
  const back = rotatePose(turned, [axis.x, axis.y, axis.z], -35);
  back.r.forEach((v, i) => assert.ok(near(v, start.r[i], 1e-7), 'round trip r[' + i + ']=' + v));

  // zero angle copies arrays and does not mutate; -0 is normalised away
  const zero = rotatePose(start, axis, 0);
  assert.deepEqual(zero, { t: [3, 4, 5], r: [10, 20, 30] });
  assert.notEqual(zero.r, start.r);
  const negZero = rotatePose({ t: [0, 0, 0], r: [0, 0, 0] }, new THREE.Vector3(1, 0, 0), 180);
  assert.ok(negZero.r.every((v) => !Object.is(v, -0)));
  assert.deepEqual(rotatePose(null, new THREE.Vector3(1, 0, 0), 90), { t: [0, 0, 0], r: [90, 0, 0] });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { effectiveHalfVisibility } from '../web/src/domain/split/split.js';
import { visibleRec as domainVisibleRec } from '../web/src/domain/picking.js';
import { loadApp } from './_helpers.js';

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

test('split: effectiveHalfVisibility combines split.enabled, viewMode and showA/showB', () => {
  const st = (splitOn, viewMode, showA, showB) => ({
    project: { split: { enabled: splitOn } },
    view: { viewMode, showA, showB },
  });
  assert.deepEqual(effectiveHalfVisibility(st(false, 'halfA', false, false)), { splitOn: false, showA: true, showB: true });
  assert.deepEqual(effectiveHalfVisibility(st(false, 'assembly', false, false)), { splitOn: false, showA: true, showB: true });
  assert.deepEqual(effectiveHalfVisibility(st(true, 'halfA', false, true)), { splitOn: true, showA: true, showB: false });
  assert.deepEqual(effectiveHalfVisibility(st(true, 'halfB', true, false)), { splitOn: true, showA: false, showB: true });
  assert.deepEqual(effectiveHalfVisibility(st(true, 'assembly', true, true)), { splitOn: true, showA: true, showB: true });
  assert.deepEqual(effectiveHalfVisibility(st(true, 'assembly', false, true)), { splitOn: true, showA: false, showB: true });
  assert.deepEqual(effectiveHalfVisibility(st(true, 'assembly', true, false)), { splitOn: true, showA: true, showB: false });
  assert.deepEqual(effectiveHalfVisibility(st(true, undefined, undefined, undefined)), { splitOn: true, showA: true, showB: true });
  assert.deepEqual(effectiveHalfVisibility(null), { splitOn: false, showA: true, showB: true });
});

test('picking: visibleRec and march honour view.viewMode halfA/halfB', async () => {
  const app = await loadApp('single');
  app.actions.setSplitPreset(0);
  const plane = app.getSplitPlane();
  const n = plane.normal.clone();
  const pA = plane.anchor.clone().addScaledVector(n, -2);
  const pB = plane.anchor.clone().addScaledVector(n, 2);
  const rec = app.runtime.receptor;
  const origin = rec.center.clone().addScaledVector(n, rec.radius + 20);
  const dir = n.clone().negate();

  // split disabled: everything visible, viewMode is ignored for picking
  app.store.update(['split', 'view'], (s) => {
    s.project.split.enabled = false; s.view.viewMode = 'halfA'; s.view.showA = false; s.view.showB = false;
  });
  assert.equal(app.visibleRec(pA.x, pA.y, pA.z), true);
  assert.equal(app.visibleRec(pB.x, pB.y, pB.z), true);
  assert.ok(app.march(origin, dir, 'rec'));

  // split enabled, assembly mode with both halves shown
  app.store.update(['split', 'view'], (s) => {
    s.project.split.enabled = true; s.view.viewMode = 'assembly'; s.view.showA = true; s.view.showB = true; s.view.explode = 0;
  });
  assert.equal(app.visibleRec(pA.x, pA.y, pA.z), true);
  assert.equal(app.visibleRec(pB.x, pB.y, pB.z), true);
  const hitAssembly = app.march(origin, dir, 'rec');
  assert.ok(hitAssembly);
  assert.ok(near(hitAssembly.t, 59.510168, 0.05));

  // halfA view hides B and ignores showB=true; ray from the B side must not hit
  app.store.update(['view'], (s) => { s.view.viewMode = 'halfA'; s.view.showA = true; s.view.showB = true; });
  assert.equal(app.visibleRec(pA.x, pA.y, pA.z), true);
  assert.equal(app.visibleRec(pB.x, pB.y, pB.z), false);
  assert.equal(domainVisibleRec(app.state, app.runtime, pB.x, pB.y, pB.z), false);
  assert.equal(app.march(origin, dir, 'rec'), null);
  // halfA ignores showA=false (viewMode wins)
  app.store.update(['view'], (s) => { s.view.showA = false; });
  assert.equal(app.visibleRec(pA.x, pA.y, pA.z), true);
  // ligand picking is not hidden by receptor half visibility
  const L = app.runtime.ligands[0];
  const ligOrigin = L.c.clone().add(new THREE.Vector3(0, 0, 40));
  const ligHit = app.march(ligOrigin, L.c.clone().sub(ligOrigin).normalize(), 0);
  assert.ok(ligHit && ligHit.which === 'lig');

  // halfB view keeps the B-side ray hitting and hides A-side points
  app.store.update(['view'], (s) => { s.view.viewMode = 'halfB'; s.view.showA = true; s.view.showB = true; });
  assert.equal(app.visibleRec(pA.x, pA.y, pA.z), false);
  assert.equal(app.visibleRec(pB.x, pB.y, pB.z), true);
  const hitB = app.march(origin, dir, 'rec');
  assert.ok(hitB);
  assert.ok(near(hitB.t, 59.510168, 0.05));

  // assembly mode with viewMode set back uses showA/showB
  app.store.update(['view'], (s) => { s.view.viewMode = 'assembly'; s.view.showA = false; s.view.showB = true; });
  assert.equal(app.visibleRec(pA.x, pA.y, pA.z), false);
  assert.equal(app.visibleRec(pB.x, pB.y, pB.z), true);
  app.store.update(['view'], (s) => { s.view.showA = true; s.view.showB = false; });
  assert.equal(app.visibleRec(pA.x, pA.y, pA.z), true);
  assert.equal(app.visibleRec(pB.x, pB.y, pB.z), false);
  // showB=false hides the B-side ray hitting the B surface (never enters visible space before the surface)
  assert.equal(app.march(origin, dir, 'rec'), null);
});

test('picking: exploded B half translates by e*n in march and visibleRec', async () => {
  const app = await loadApp('single');
  app.actions.setSplitPreset(0);
  const plane = app.getSplitPlane();
  const n = plane.normal.clone();
  const scale = app.state.project.fit.scale;
  const rec = app.runtime.receptor;
  const originB = rec.center.clone().addScaledVector(n, rec.radius + 20);
  const dirB = n.clone().negate();
  const originA = rec.center.clone().addScaledVector(n, -(rec.radius + 20));
  const dirA = n.clone();
  app.store.update(['view'], (s) => { s.view.explode = 0; s.view.showA = true; s.view.showB = true; s.view.viewMode = 'assembly'; });
  const h0 = app.march(originB, dirB, 'rec');
  const hA0 = app.march(originA, dirA, 'rec');
  assert.ok(h0 && hA0);
  assert.ok(near(h0.t, 59.510168, 0.05));

  app.store.update(['view'], (s) => { s.view.explode = 5; });
  const e = 5 / scale;
  const h5 = app.march(originB, dirB, 'rec');
  const hA5 = app.march(originA, dirA, 'rec');
  assert.ok(h5 && hA5);
  // B moves toward the camera by e*n: hit parameter decreases by e and hit point shifts by +e*n
  assert.ok(near(h5.t, h0.t - e, 0.01), 't ' + h5.t + ' vs ' + (h0.t - e));
  assert.ok(h5.p.distanceTo(h0.p.clone().addScaledVector(n, e)) < 0.01, 'exploded hit point should be plain B + e*n');
  assert.ok(h5.n.dot(h0.n) > 0.9999, 'translated B surface keeps the original SDF normal');
  // A half is unaffected by the B explode offset
  assert.ok(near(hA5.t, hA0.t, 1e-6));
  // the opposite side (visible A solid) still hits with explode and showB on
  assert.ok(app.march(originA, dirA, 'rec'));

  // visibleRec: the exploded B half occupies s >= d + e; the gap [d, d+e] is hidden
  const pA = plane.anchor.clone().addScaledVector(n, -2);
  const pGap = plane.anchor.clone().addScaledVector(n, 2.5);
  const pB = plane.anchor.clone().addScaledVector(n, 6);
  assert.equal(app.visibleRec(pA.x, pA.y, pA.z), true);
  assert.equal(app.visibleRec(pGap.x, pGap.y, pGap.z), false);
  assert.equal(app.visibleRec(pB.x, pB.y, pB.z), true);
  app.store.update(['view'], (s) => { s.view.explode = 0; });
  assert.equal(app.visibleRec(pGap.x, pGap.y, pGap.z), true);

  // viewMode halfB/halfA also respect the explode shift when marching from either side
  app.store.update(['view'], (s) => { s.view.explode = 5; s.view.viewMode = 'halfB'; });
  assert.ok(app.march(originB, dirB, 'rec'));
  assert.equal(app.march(originA, dirA, 'rec'), null);
  app.store.update(['view'], (s) => { s.view.viewMode = 'halfA'; });
  assert.equal(app.march(originB, dirB, 'rec'), null);
  assert.ok(app.march(originA, dirA, 'rec'));
  // ligands stay pickable regardless of the receptor explode
  const L = app.runtime.ligands[0];
  const ligOrigin = L.c.clone().add(new THREE.Vector3(0, 0, 40));
  const ligHit = app.march(ligOrigin, L.c.clone().sub(ligOrigin).normalize(), 0);
  assert.ok(ligHit && ligHit.which === 'lig');
  void originA; void dirA; void pA;
});
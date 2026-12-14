import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../web/src/app/app.js';
import { decodeBundle } from '../web/src/domain/model/bundle.js';
import { createRuntime } from '../web/src/app/runtime.js';
import { createInitialState } from '../web/src/app/state.js';
import {
  ligSdfAt, updatePose, updateFit, colorLigand, solveFitPlan,
} from '../web/src/domain/fit/fit.js';
import { SDF } from '../web/src/domain/model/sdf.js';
import { COLORS } from '../web/src/domain/palette.js';
import { readFixture, loadApp } from './_helpers.js';

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

test('fit: createRuntime builds geometry, buffers, SDF and inside samples', async () => {
  const { model, sections } = await decodeBundle(readFixture('single'));
  const rt = createRuntime(model, sections);
  assert.equal(rt.model, model);
  assert.equal(rt.sections, sections);
  assert.equal(rt.receptor.name, '6W63');
  assert.equal(rt.receptor.n, 74153);
  assert.ok(rt.receptor.sdf instanceof SDF);
  assert.equal(rt.receptor.positions, rt.receptor.geo.attributes.position.array);
  assert.equal(rt.receptor.colors, rt.receptor.geo.attributes.color.array);
  assert.equal(rt.receptor.base.length, 74153 * 3);
  assert.equal(rt.receptor.normals.length, 74153 * 3);
  assert.notEqual(rt.receptor.base.buffer, rt.receptor.positions.buffer);
  assert.deepEqual(rt.receptor.lo.toArray(), model.receptor.bbox[0]);
  assert.deepEqual(rt.receptor.hi.toArray(), model.receptor.bbox[1]);
  assert.deepEqual(rt.receptor.center.toArray().map((v) => +v.toFixed(3)), [17.856, -1.423, 6.564]);
  assert.ok(rt.receptor.radius > 0);

  assert.equal(rt.ligands.length, 1);
  const L = rt.ligands[0];
  assert.equal(L.name, 'X77');
  assert.equal(L.k, 0);
  assert.equal(L.n, 2453);
  assert.equal(L.positions, L.geo.attributes.position.array);
  assert.equal(L.colors, L.geo.attributes.color.array);
  assert.equal(L.clearance.length, 2453);
  assert.deepEqual(L.c.toArray(), model.ligands[0].centroid);
  assert.deepEqual(L.poseR, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  assert.deepEqual(L.poseT, [0, 0, 0]);
  assert.ok(L.sdf instanceof SDF);
  assert.equal(L.tint, COLORS.ligs[0]);
  assert.ok(rt.cavity && rt.cavity.name === 'cavity' && rt.cavity.n === 527);
  assert.ok(rt.insideSamples instanceof Float32Array);
  assert.ok(rt.insideSamples.length > 0 && rt.insideSamples.length % 3 === 0);
});

test('fit: updatePose converts mm/degrees and produces row-major rotation', () => {
  const center = { x: 2, y: 3, z: 4 };
  const lig = { c: center, poseR: [1, 0, 0, 0, 1, 0, 0, 0, 1], poseT: [0, 0, 0], poseQ: null };
  updatePose(lig, { pose: { t: [0, 0, 0], r: [0, 0, 0] } }, 1);
  [1, 0, 0, 0, 1, 0, 0, 0, 1].forEach((v, i) => assert.ok(near(lig.poseR[i], v, 1e-12)));
  assert.deepEqual(lig.poseT, [0, 0, 0]);
  assert.ok(lig.poseQ);

  updatePose(lig, { pose: { t: [1, 2, 3], r: [0, 0, 0] } }, 2);
  assert.deepEqual(lig.poseT, [0.5, 1, 1.5]);

  updatePose(lig, { pose: { t: [0, 0, 0], r: [0, 0, 90] } }, 1);
  assert.ok(near(lig.poseR[0], 0, 1e-12));
  assert.ok(near(lig.poseR[1], -1, 1e-12));
  assert.ok(near(lig.poseR[3], 1, 1e-12));
  assert.ok(near(lig.poseR[4], 0, 1e-12));
  assert.ok(near(lig.poseR[8], 1, 1e-12));
});

test('fit: ligSdfAt matches the ligand SDF with scale, offset and pose undone', async () => {
  const { model, sections } = await decodeBundle(readFixture('single'));
  const rt = createRuntime(model, sections);
  const L = rt.ligands[0];
  const st = createInitialState(1).project.fit.ligands[0];
  st.pose = { t: [0, 0, 0], r: [0, 0, 0] };
  updatePose(L, st, 1);
  const p = [L.c.x + 1, L.c.y + 2, L.c.z + 3];
  assert.ok(near(ligSdfAt(L, st, 1, ...p), L.sdf.at(...p), 1e-12));
  const st2 = { scale: 0.5, offset: 1, pose: { t: [0, 0, 0], r: [0, 0, 0] } };
  // 0.5 * sdf(c + (p - c)/0.5) + 1 mm offset (scale 1 => 1 A)
  assert.ok(near(ligSdfAt(L, st2, 1, ...p), 0.5 * L.sdf.at(L.c.x + (p[0] - L.c.x) / 0.5, L.c.y + (p[1] - L.c.y) / 0.5, L.c.z + (p[2] - L.c.z) / 0.5) + 1, 1e-12));
  assert.equal(ligSdfAt(null, st, 1, 0, 0, 0), 8);
});

test('fit: updateFit raw statistics match the legacy pipeline', async () => {
  const { model, sections } = await decodeBundle(readFixture('single'));
  const rt = createRuntime(model, sections);
  const state = createInitialState(1);
  const stats = updateFit(rt, state);
  assert.ok(near(stats.minClear, -0.6793003086776193, 1e-9));
  assert.ok(near(stats.tight, 0.17529555646147574, 1e-9));
  assert.ok(near(stats.contact, 0.6208724011414595, 1e-9));
  assert.ok(near(stats.buried, 0.8777007745617611, 1e-9));
  assert.equal(stats.ligands.length, 1);
  assert.ok(near(stats.ligands[0].minClear, stats.minClear, 1e-12));
  const L = rt.ligands[0];
  // at scale 1 / offset 0 / identity pose the fitted ligand copies its base positions
  for (let i = 0; i < 30; i++) assert.ok(near(L.positions[i], L.base[i], 1e-4));
  assert.ok(L.clearance.some((c) => c < 0));
  // the derived pipeline reports the same numbers
  const app = createApp();
  await app.actions.loadBundle(readFixture('single'));
  assert.ok(near(app.derived.fit.minClear, stats.minClear, 1e-9));
  assert.ok(near(app.derived.fit.tight, stats.tight, 1e-9));
  assert.ok(near(app.derived.fit.contact, stats.contact, 1e-9));
  assert.ok(near(app.derived.fit.buried, stats.buried, 1e-9));
});

test('fit: manual pose moves the ligand geometry and changes clearance; resetFit keeps pose', async () => {
  const app = await loadApp('single');
  const s0 = { ...app.derived.fit };
  const L = app.runtime.ligands[0];
  const base = L.positions.slice();
  const rmsOf = (arr) => {
    let mx = 0, my = 0, mz = 0;
    for (let i = 0; i < L.n; i++) { mx += arr[3 * i]; my += arr[3 * i + 1]; mz += arr[3 * i + 2]; }
    mx /= L.n; my /= L.n; mz /= L.n;
    let sum = 0;
    for (let i = 0; i < L.n; i++) {
      const dx = arr[3 * i] - mx, dy = arr[3 * i + 1] - my, dz = arr[3 * i + 2] - mz;
      sum += dx * dx + dy * dy + dz * dz;
    }
    return { mean: [mx, my, mz], rms: Math.sqrt(sum / L.n) };
  };
  const baseGeom = rmsOf(base);
  assert.ok(baseGeom.rms > 1, 'ligand geometry should have a non-trivial RMS radius');

  app.store.update(['fit'], (s) => {
    s.project.fit.ligands[0].pose.t = [1, 0, 0];
  });
  // +1 mm at scale 1 moves every vertex by +1 A in X
  let maxDrift = 0;
  for (let i = 0; i < L.n; i++) maxDrift = Math.max(maxDrift, Math.abs((L.positions[3 * i] - base[3 * i]) - 1));
  assert.ok(maxDrift < 1e-4);
  assert.notEqual(app.derived.fit.minClear, s0.minClear);
  const moved = app.derived.fit.minClear;
  const translated = L.positions.slice();

  app.store.update(['fit'], (s) => {
    s.project.fit.ligands[0].pose.r = [0, 0, 30];
  });
  // rotation about the ligand centre keeps the centroid and the RMS radius; it really rotates vertices
  const rotated = rmsOf(L.positions);
  assert.ok(near(rotated.mean[0], L.c.x + 1, 1e-3));
  assert.ok(near(rotated.mean[1], L.c.y, 1e-3));
  assert.ok(near(rotated.mean[2], L.c.z, 1e-3));
  assert.ok(near(rotated.rms, baseGeom.rms, 1e-3), 'RMS radius ' + rotated.rms.toFixed(6) + ' vs ' + baseGeom.rms.toFixed(6));
  let maxRotShift = 0;
  for (let i = 0; i < L.n; i++) {
    maxRotShift = Math.max(maxRotShift, Math.hypot(
      L.positions[3 * i] - translated[3 * i],
      L.positions[3 * i + 1] - translated[3 * i + 1],
      L.positions[3 * i + 2] - translated[3 * i + 2],
    ));
  }
  assert.ok(maxRotShift > 0.1, 'rotation should move vertices');
  // explicit vertex check for Rz(30 deg) about the ligand centre: vertex relative to c rotates into the expected place
  const ang = 30 * Math.PI / 180;
  let maxErr = 0;
  for (let i = 0; i < 50; i++) {
    const vx = base[3 * i] - L.c.x, vy = base[3 * i + 1] - L.c.y, vz = base[3 * i + 2] - L.c.z;
    const ex = L.c.x + 1 + Math.cos(ang) * vx - Math.sin(ang) * vy;
    const ey = L.c.y + Math.sin(ang) * vx + Math.cos(ang) * vy;
    const ez = L.c.z + vz;
    maxErr = Math.max(maxErr, Math.hypot(L.positions[3 * i] - ex, L.positions[3 * i + 1] - ey, L.positions[3 * i + 2] - ez));
  }
  assert.ok(maxErr < 1e-3, 'rotated vertices should match Rz(30) about the ligand centre');
  assert.notEqual(app.derived.fit.minClear, moved);

  // resetFit resets scale/offset/pocketOffset but not the manual pose
  app.store.update(['fit'], (s) => {
    s.project.fit.pocketOffset = 0.4;
    s.project.fit.ligands[0].offset = 0.5;
    s.project.fit.ligands[0].scale = 0.9;
  });
  assert.equal(app.actions.resetFit(), undefined);
  assert.equal(app.state.project.fit.pocketOffset, 0);
  assert.equal(app.state.project.fit.ligands[0].scale, 1);
  assert.equal(app.state.project.fit.ligands[0].offset, 0);
  assert.deepEqual(app.state.project.fit.ligands[0].pose.t, [1, 0, 0]);
  assert.deepEqual(app.state.project.fit.ligands[0].pose.r, [0, 0, 30]);
});

test('fit: solveFitPlan supports pocket, lig and half modes without mutating state', async () => {
  const app = await loadApp('single');
  const snapshot = JSON.stringify(app.state.project.fit);
  const pocket = solveFitPlan(app.runtime, app.state, 'pocket');
  assert.equal(pocket.selected, 0);
  assert.ok(near(pocket.pocketOffset, 0.8793003086776192, 1e-6));
  assert.equal(pocket.ligandOffset, 0);
  assert.ok(near(pocket.stats.ligands[0].minClear, 0.2, 1e-9));
  assert.ok(near(pocket.stats.ligands[0].tight, 0.00040766408479412964, 1e-9));
  assert.ok(near(pocket.stats.ligands[0].contact, 0.1361598043212393, 1e-9));
  assert.ok(near(pocket.stats.ligands[0].buried, 0.6640847941296372, 1e-9));

  const lig = solveFitPlan(app.runtime, app.state, 'lig');
  assert.equal(lig.pocketOffset, 0);
  assert.ok(near(lig.ligandOffset, 0.8998214002021004, 1e-6));
  assert.ok(near(lig.stats.ligands[0].minClear, 0.20282526080701652, 1e-9));

  const half = solveFitPlan(app.runtime, app.state, 'half');
  assert.ok(near(half.pocketOffset, 0.44490057537509164, 1e-6));
  assert.ok(near(half.ligandOffset, 0.44490057537509164, 1e-6));
  assert.ok(near(half.stats.ligands[0].minClear, 0.200763158512135, 1e-9));
  const defaultMode = solveFitPlan(app.runtime, app.state);
  assert.ok(near(defaultMode.pocketOffset, half.pocketOffset, 1e-12));
  assert.ok(near(defaultMode.ligandOffset, half.ligandOffset, 1e-12));

  // solveFitPlan temporarily calls updateFit on the runtime; restore the state's fit
  updateFit(app.runtime, app.state);
  assert.equal(JSON.stringify(app.state.project.fit), snapshot);
  assert.equal(solveFitPlan(null, app.state, 'half'), null);
  assert.equal(solveFitPlan({ ligands: [] }, app.state, 'half'), null);
});

test('fit: actions.solveFit updates state and derived, resetFit restores raw fit', async () => {
  const app = await loadApp('single');
  const raw = app.derived.fit.minClear;
  const plan = app.actions.solveFit('half');
  assert.ok(plan);
  assert.ok(near(app.state.project.fit.pocketOffset, 0.44490057537509164, 1e-6));
  assert.ok(near(app.state.project.fit.ligands[0].offset, 0.44490057537509164, 1e-6));
  assert.ok(near(app.state.project.fit.ligands[0].scale, 1, 1e-12));
  assert.ok(near(app.derived.fit.minClear, 0.2, 0.02));
  app.actions.resetFit();
  assert.ok(near(app.derived.fit.minClear, raw, 1e-9));
});

test('fit: colorLigand / updateFit honour colorMode and derived caching', async () => {
  const app = await loadApp('single');
  const rec = app.runtime.receptor, L = app.runtime.ligands[0];
  const mono = COLORS.mono;
  // 'part': flat receptor base colour + ligand tint
  app.store.update(['view'], (s) => { s.view.colorMode = 'part'; });
  for (let i = 0; i < 30; i++) {
    assert.ok(near(rec.colors[3 * i], COLORS.rec.r, 1e-6));
    assert.ok(near(rec.colors[3 * i + 1], COLORS.rec.g, 1e-6));
    assert.ok(near(rec.colors[3 * i + 2], COLORS.rec.b, 1e-6));
    assert.ok(near(L.colors[3 * i], L.tint.r, 1e-6));
    assert.ok(near(L.colors[3 * i + 1], L.tint.g, 1e-6));
    assert.ok(near(L.colors[3 * i + 2], L.tint.b, 1e-6));
  }
  const statsPart = { ...app.derived.fit };
  // 'clearance': heat-map colours but the same fit statistics
  app.store.update(['view'], (s) => { s.view.colorMode = 'clearance'; });
  assert.ok(near(app.derived.fit.minClear, statsPart.minClear, 1e-12));
  let coloured = 0;
  for (let i = 0; i < 30; i++) {
    if (!near(L.colors[3 * i], L.tint.r, 1e-9) || !near(L.colors[3 * i + 1], L.tint.g, 1e-9)) coloured++;
  }
  assert.ok(coloured > 0);
  // 'mono': both sides use the neutral sculpt colour
  app.store.update(['view'], (s) => { s.view.colorMode = 'mono'; });
  assert.ok(near(rec.colors[0], mono.r, 1e-5) && near(rec.colors[1], mono.g, 1e-5));
  assert.ok(near(L.colors[0], mono.r, 1e-5) && near(L.colors[1], mono.g, 1e-5));

  // direct colorLigand accepts only string modes; invalid/missing falls back to clearance
  colorLigand(L, rec, 1, 0.2, 0, 'part');
  assert.ok(near(L.colors[0], L.tint.r, 1e-6));
  colorLigand(L, rec, 1, 0.2, 0, 'mono');
  assert.ok(near(L.colors[0], mono.r, 1e-5));

  // view-only changes reuse cached heavy results (stand plan and output metadata references)
  app.store.update(['view'], (s) => { s.view.colorMode = 'clearance'; });
  app.store.update(['stand'], (s) => { s.project.stand.enabled = true; });
  const standRef = app.derived.stand;
  const outputsRef = app.derived.outputs;
  assert.ok(standRef);
  app.store.update(['view'], (s) => { s.view.showBed = false; s.view.recOpacity = 0.5; s.view.colorMode = 'part'; });
  assert.equal(app.derived.stand, standRef);
  assert.equal(app.derived.outputs, outputsRef);
  assert.ok(near(rec.colors[0], COLORS.rec.r, 1e-6));
  // fit changes refresh the cached plan and output dims
  app.store.update(['fit'], (s) => { s.project.fit.scale = 1.5; });
  assert.notEqual(app.derived.stand, standRef);
  assert.notEqual(app.derived.outputs, outputsRef);
  assert.ok(near(app.derived.outputs.find((o) => o.id === 'receptor').dims[0], 75.86758041381836 * 1.5, 0.01));
});

test('fit: multi-ligand statistics are tracked per ligand and the worst is summarised', async () => {
  const app = await loadApp('multi');
  const f = app.derived.fit;
  assert.equal(f.ligands.length, 2);
  assert.ok(near(f.ligands[0].minClear, -0.6793003792211547, 1e-6));
  assert.ok(near(f.ligands[1].minClear, 1.4673894311680737, 1e-6));
  assert.ok(near(f.minClear, f.ligands[0].minClear, 1e-12));
  assert.ok(near(f.tight, 0.17529555646147574, 1e-6));
  assert.ok(near(f.contact, 0.6208724011414595, 1e-6));
  assert.ok(near(f.buried, 0.8777007745617611, 1e-6));
  app.actions.selectLigand(1);
  const f2 = app.derived.fit;
  assert.ok(near(f2.minClear, -0.6793003792211547, 1e-6)); // worst over all ligands
  assert.ok(near(f2.ligands[1].minClear, 1.4673894311680737, 1e-6));
  assert.equal(f2.tight, 0);
  assert.equal(f2.contact, 0);
  assert.ok(near(f2.buried, 0.09259259259259259, 1e-9));
});

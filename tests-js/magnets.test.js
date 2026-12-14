import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  hostLigand, magnetWorld, magnetUvAt, createMagnet, addMagnet, addPlanePair,
  removeMagnet, toggleMagnetPole, magnetDimensionsMm, hostSdf, magnetSamples,
  checkMagnet, magnetStatus, checkMagnets,
} from '../web/src/domain/connectors/magnets.js';
import { splitN, splitAnchor, planeBasis, splitCenter } from '../web/src/domain/split/split.js';
import { loadApp } from './_helpers.js';

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const nearVec = (a, b, tol = 1e-6) => a.length === b.length && a.every((v, i) => near(v, b[i], tol));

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
  throw new Error('no plane point found');
}

test('magnets: hostLigand parses ligand hosts', () => {
  assert.equal(hostLigand({ host: 'lig' }), 0);
  assert.equal(hostLigand({ host: 'lig:0' }), 0);
  assert.equal(hostLigand({ host: 'lig:2' }), 2);
  assert.equal(hostLigand({ host: 'lig:x' }), -1);
  assert.equal(hostLigand({ host: 'lig:-1' }), -1);
  assert.equal(hostLigand({ host: 'rec' }), -1);
  assert.equal(hostLigand({ host: 'A' }), -1);
  assert.equal(hostLigand({ host: 'B' }), -1);
  assert.equal(hostLigand(null), -1);
});

test('magnets: createMagnet / addMagnet / dimensions and defaults', () => {
  const state = {
    project: {
      fit: { scale: 2 },
      connectors: { magnet: { diameter: 5, thickness: 2, holeDepth: 2, holeGap: 0.15, holesEnabled: true }, magnets: [] },
    },
    session: { nextMagnetId: 1 },
  };
  const m0 = createMagnet(state, 1, 'rec', [1, 2, 3], [0, 0, 5]);
  assert.deepEqual(m0, {
    id: 1, host: 'rec', pos: [1, 2, 3], axis: [0, 0, 1], radius: 1.25, height: 1,
    pole: 1, uv: [0, 0], pair: null, outer: -1,
  });
  const m1 = createMagnet(state, 2, 'lig:1', { x: 4, y: 5, z: 6 }, [3, 4, 0], { diameter: 8, thickness: 3, pole: -1, pair: 7, outer: 1, uv: [1.5, 2.5] });
  assert.deepEqual(m1.pos, [4, 5, 6]);
  assert.ok(nearVec(m1.axis, [0.6, 0.8, 0], 1e-12));
  assert.equal(m1.radius, 2); // aa(diameter/2 = 4, scale 2)
  assert.equal(m1.height, 1.5); // aa(3, 2)
  assert.equal(m1.pole, -1);
  assert.equal(m1.pair, 7);
  assert.equal(m1.outer, 1);
  assert.deepEqual(m1.uv, [1.5, 2.5]);
  assert.deepEqual(magnetDimensionsMm(m1, 2), { diameter: 8, thickness: 3 });
  const m2 = createMagnet(state, 3, 'rec', [0, 0, 0], [0, 0, 1], { radius: 1, height: 0.5, pole: 2 });
  assert.equal(m2.radius, 1);
  assert.equal(m2.height, 0.5);
  assert.equal(m2.pole, 1);

  const added = addMagnet(state, 'rec', [0, 0, 0], [0, 0, 1]);
  assert.equal(added.id, 1);
  assert.equal(state.session.nextMagnetId, 2);
  assert.equal(state.project.connectors.magnets.length, 1);
  const explicit = addMagnet(state, 'A', [0, 0, 0], [1, 0, 0], { id: 5 });
  assert.equal(explicit.id, 5);
  assert.equal(state.session.nextMagnetId, 6);
  const nextAuto = addMagnet(state, 'A', [0, 0, 0], [1, 0, 0]);
  assert.equal(nextAuto.id, 6);
});

test('magnets: domain addPlanePair / removeMagnet / toggleMagnetPole semantics', async () => {
  const app = await loadApp('single');
  app.actions.setSplitPreset(0);
  const rndState = app.state;
  const point = findPlanePoint(app);
  const n = splitN(rndState.project.split);
  const pair = addPlanePair(rndState, app.runtime, point);
  const mags = rndState.project.connectors.magnets;
  assert.equal(pair.host, 'A');
  assert.equal(pair.pair, 2);
  assert.equal(pair.outer, 1);
  assert.equal(pair.id, 1);
  assert.equal(rndState.session.nextMagnetId, 3);
  assert.equal(mags.length, 2);
  const b = mags[1];
  assert.equal(b.host, 'B');
  assert.equal(b.pair, 1);
  assert.equal(b.outer, -1);
  assert.deepEqual(b.uv, pair.uv);
  assert.deepEqual(pair.axis, [n.x, n.y, n.z]);
  assert.ok(nearVec(pair.pos, point.toArray(), 1e-12));
  assert.ok(nearVec(magnetUvAt(point, rndState, app.runtime), pair.uv, 1e-12));

  // pairing/pole/refuse duplicates: toggle paired flips the partner, not the magnet itself
  const target = toggleMagnetPole(rndState, pair.id);
  assert.equal(target.id, b.id);
  assert.equal(pair.pole, 1);
  assert.equal(b.pole, -1);
  toggleMagnetPole(rndState, pair.id);
  assert.equal(b.pole, 1);
  toggleMagnetPole(rndState, b);
  assert.equal(pair.pole, -1);
  assert.equal(b.pole, 1);

  // unpaired magnet toggles itself
  const single = addMagnet(rndState, 'rec', [1, 1, 1], [0, 0, 1]);
  assert.equal(toggleMagnetPole(rndState, single).id, single.id);
  assert.equal(single.pole, -1);
  assert.equal(toggleMagnetPole(rndState, 999), null);

  // removing one of a pair removes both, missing ids return []
  const removed = removeMagnet(rndState, pair.id);
  assert.deepEqual(removed.sort(), [1, 2]);
  assert.equal(rndState.project.connectors.magnets.length, 1);
  assert.deepEqual(removeMagnet(rndState, 999), []);
  assert.deepEqual(removeMagnet(rndState, single.id), [single.id]);
  assert.equal(rndState.project.connectors.magnets.length, 0);
});

test('magnets: magnetWorld host transforms, seated/exploded B half and world checks', async () => {
  const app = await loadApp('single');
  app.actions.setSplitPreset(0);
  const st = app.state, rt = app.runtime;
  const out = { pos: new THREE.Vector3(), axis: new THREE.Vector3() };
  const n = splitN(st.project.split);

  // plane magnet world transform with anchor, offset and explode
  st.project.split.offset = 2;
  st.project.split.anchor = [1, 2, 3];
  const planeAnchor = splitAnchor(st.project.split, new THREE.Vector3());
  const [t1, t2] = planeBasis(n);
  const A = createMagnet(st, 1, 'A', [0, 0, 0], [0, 0, 1], { uv: [4, -3], height: 2 });
  A.outer = 1;
  const B = createMagnet(st, 2, 'B', [0, 0, 0], [0, 0, 1], { uv: [4, -3], height: 2 });
  B.outer = -1;

  magnetWorld(A, st, rt, out, false);
  const expectedA = planeAnchor.clone().addScaledVector(n, 2).addScaledVector(t1, 4).addScaledVector(t2, -3);
  assert.ok(nearVec(out.pos.toArray(), expectedA.toArray(), 1e-12));
  assert.ok(nearVec(out.axis.toArray(), n.toArray(), 1e-12));

  st.view.explode = 5;
  magnetWorld(B, st, rt, out, false);
  const expectedB = expectedA.clone().addScaledVector(n, 5);
  assert.ok(nearVec(out.pos.toArray(), expectedB.toArray(), 1e-12));
  magnetWorld(B, st, rt, out, true);
  assert.ok(nearVec(out.pos.toArray(), expectedA.toArray(), 1e-12));

  // receptor magnet: position / axis unchanged
  const R = createMagnet(st, 3, 'rec', [1, 2, 3], [0, 2, 0]);
  magnetWorld(R, st, rt, out, false);
  assert.ok(nearVec(out.pos.toArray(), [1, 2, 3], 1e-12));
  assert.ok(nearVec(out.axis.toArray(), [0, 1, 0], 1e-12));

  // ligand magnet follows scale, offset, corner and pose of the ligand
  st.project.fit.ligands[0] = { scale: 0.5, offset: 1, pose: { t: [2, 0, 0], r: [0, 0, 90] } };
  app.emit(['fit']);
  const c = rt.ligands[0].c;
  const Lm = createMagnet(st, 4, 'lig:0', [c.x, c.y, c.z], [0, 0, 1]);
  magnetWorld(Lm, st, rt, out, false);
  // local point = c; fitted = c + s*(c-c) - dL*axis (dL = aa(1,1)=1) => c + (0,0,-1); rotated by Rz90 stays (0,0,-1); + T(2,0,0)
  assert.ok(nearVec(out.pos.toArray(), [c.x + 2, c.y, c.z - 1], 1e-5));
  assert.ok(nearVec(out.axis.toArray(), [0, 0, 1], 1e-12));
});

test('magnets: magnet check values, status, derived entries and explode separation', async () => {
  const app = await loadApp('single');
  app.actions.setSplitPreset(0);
  const point = findPlanePoint(app);
  const pair = app.actions.addPlanePair(point);
  const derived = app.derived.magnets;
  assert.equal(derived.length, 2);
  const dA = derived[0], dB = derived[1];
  assert.equal(dA.id, pair.id);
  assert.equal(dA.host, 'A');
  assert.equal(dA.hostLigand, -1);
  assert.equal(dA.status, 'ok');
  assert.equal(dA.repel, false);
  assert.equal(dA.pairId, dB.id);
  assert.equal(dA.pole, 1);
  assert.ok(near(dA.check.lat, 6.134891258094927, 1e-6));
  assert.ok(near(dA.check.end, 6.931784754890534, 1e-6));
  assert.ok(near(dA.check.other, 8, 1e-12));
  assert.equal(dA.check.otherLig, 0);
  assert.equal(dA.check.embedded, 1);
  assert.ok(near(dB.check.lat, 5.431384286098122, 1e-6));
  assert.ok(near(dB.check.end, 5.614604122990576, 1e-6));
  assert.ok(nearVec(dA.worldPos, point.toArray(), 1e-6));
  assert.ok(nearVec(dA.worldAxis, app.derived.split.normal, 1e-9));
  // seatedPos/seatedAxis are the same world transform without explode; with explode 0 they equal worldPos
  assert.ok(nearVec(dA.seatedPos, point.toArray(), 1e-6));
  assert.ok(nearVec(dA.seatedAxis, app.derived.split.normal, 1e-9));
  assert.ok(nearVec(dB.seatedPos, dA.seatedPos, 1e-9)); // A and B share the same plane point when seated
  assert.ok(nearVec(dB.seatedAxis, dA.seatedAxis, 1e-9));
  assert.ok(nearVec(dB.worldPos, dB.seatedPos, 1e-9));

  // checkMagnets() domain result matches the derived entries
  const direct = checkMagnets(app.state, app.runtime);
  assert.equal(direct.length, 2);
  assert.ok(near(direct[0].check.lat, dA.check.lat, 1e-12));

  // view.explode moves the B magnet visually but not its seated transform or pocket check
  app.store.update(['view'], (s) => { s.view.explode = 5; });
  const dAfter = app.derived.magnets;
  const dA2 = dAfter[0], dB2 = dAfter[1];
  const expected = new THREE.Vector3(...dB.worldPos).addScaledVector(new THREE.Vector3(...app.derived.split.normal), 5);
  assert.ok(nearVec(dB2.worldPos, expected.toArray(), 1e-5));
  assert.ok(nearVec(dB2.seatedPos, dB.seatedPos, 1e-12));
  assert.ok(nearVec(dB2.seatedAxis, dB.seatedAxis, 1e-12));
  assert.ok(nearVec(dB2.worldAxis, dB2.seatedAxis, 1e-12));
  assert.ok(nearVec(dA2.worldPos, dA2.seatedPos, 1e-12));
  assert.ok(nearVec(dA2.seatedPos, dA.seatedPos, 1e-12));
  assert.ok(near(dB2.check.lat, dB.check.lat, 1e-12));

  // pole toggling marks the pair as repelling
  app.actions.toggleMagnetPole(pair.id);
  assert.equal(app.derived.magnets[0].repel, true);
  assert.equal(app.derived.magnets[1].repel, true);
  assert.equal(app.derived.magnets[0].pole, 1);
  assert.equal(app.derived.magnets[1].pole, -1);

  // remove through the action clears both magnets and derived entries
  const removed = app.actions.removeMagnet(pair.id);
  assert.deepEqual(removed.sort(), [1, 2]);
  assert.deepEqual(app.derived.magnets, []);
  assert.deepEqual(app.actions.removeMagnet(999), []);
  assert.equal(app.actions.toggleMagnetPole(999), null);
});

test('magnets: checkMagnet status rules and magnetSamples geometry', async () => {
  const app = await loadApp('single');
  const st = app.state, rt = app.runtime;
  const m = createMagnet(st, 1, 'A', [0, 0, 0], [0, 0, 1], { height: 2 });
  m.outer = 1;
  const world = { pos: new THREE.Vector3(10, 10, 10), axis: new THREE.Vector3(0, 0, 1) };
  const { pts, kinds } = magnetSamples(m, st, rt, world);
  assert.equal(pts.length, kinds.length);
  assert.equal(pts.length, 65);
  assert.equal(kinds.filter((k) => k === 0).length, 40);
  assert.equal(kinds.filter((k) => k === 1).length, 25);
  const check = { lat: 4, end: 4, other: 4, otherLig: -1, embedded: 1 };
  assert.equal(magnetStatus(m, st, check), 'ok');
  assert.equal(magnetStatus(m, st, { ...check, embedded: 0.5 }), 'bad');
  assert.equal(magnetStatus(m, st, { ...check, lat: 0.1 }), 'bad'); // < nozzle 0.4
  assert.equal(magnetStatus(m, st, { ...check, end: 0.1 }), 'bad');
  assert.equal(magnetStatus(m, st, { ...check, other: -1 }), 'bad'); // embedded into ligand
  assert.equal(magnetStatus(m, st, { ...check, lat: 1.0 }), 'warn'); // < 3*nozzle = 1.2
  assert.equal(magnetStatus(m, st, null), 'bad');
  const ligM = createMagnet(st, 2, 'lig:0', [0, 0, 0], [0, 0, 1]);
  assert.equal(magnetStatus(ligM, st, { ...check, other: -1 }), 'ok'); // ligands ignore the receptor-inside check
  assert.equal(magnetStatus(ligM, st, { ...check, other: -999, lat: 1.0 }), 'warn');
  assert.equal(hostSdf(m, st, rt, 1000, 1000, 1000), 8);
});

test('magnets: actions setMagnetPick / setPick and surface magnet', async () => {
  const app = await loadApp('single');
  assert.equal(app.actions.setMagnetPick('plane'), 'plane');
  assert.equal(app.state.session.pickMode, 'plane');
  assert.equal(app.actions.setMagnetPick('plane'), null);
  assert.equal(app.state.session.pickMode, null);

  assert.equal(app.actions.setPick('surface'), 'surface');
  assert.equal(app.state.session.pickMode, 'surface');
  assert.equal(app.actions.setPick('bogus'), null);
  assert.equal(app.state.session.pickMode, null);

  // surface pick on the receptor: axis points into the solid, centre is half a magnet below the hit
  const rt = app.runtime;
  const origin = new THREE.Vector3(...rt.receptor.center.toArray()).add(new THREE.Vector3(0, 0, 1).multiplyScalar(rt.receptor.radius + 20));
  const dir = new THREE.Vector3(0, 0, -1);
  const hit = app.march(origin, dir, 'rec');
  assert.ok(hit && hit.which === 'rec' && hit.k === 0);
  assert.equal(app.actions.addSurfaceMagnet(null), null);
  const entity = app.actions.addSurfaceMagnet(hit);
  assert.equal(entity.host, 'rec');
  assert.equal(entity.id, 1);
  assert.ok(nearVec(entity.axis, hit.n.clone().negate().toArray(), 1e-12));
  const expectedCenter = hit.p.clone().addScaledVector(hit.n.clone().negate(), 1); // thickness 2 mm / 2, scale 1
  assert.ok(nearVec(entity.pos, expectedCenter.toArray(), 1e-9));
  assert.equal(app.derived.magnets.length, 1);
  assert.equal(app.derived.magnets[0].host, 'rec');
  assert.equal(app.derived.magnets[0].worldPos.length, 3);
  assert.equal(app.derived.magnets[0].status, 'bad');

  // initial state has no magnets; a surface magnet can also be added on a ligand host
  const hit2 = { p: new THREE.Vector3(rt.ligands[0].c.x + 1, rt.ligands[0].c.y, rt.ligands[0].c.z), n: new THREE.Vector3(1, 0, 0), which: 'lig', k: 0 };
  const ligMag = app.actions.addSurfaceMagnet(hit2);
  assert.equal(ligMag.host, 'lig:0');
  assert.equal(app.derived.magnets.some((m) => m.host === 'lig:0' && m.hostLigand === 0), true);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialState, defaultLigandFit, PROJECT_FORMAT, PROJECT_VERSION, PROJECT_FILENAME } from '../web/src/app/state.js';
import { createStore } from '../web/src/app/store.js';

test('state: constants and createInitialState defaults match the contract', () => {
  assert.equal(PROJECT_FORMAT, 'asm-project');
  assert.equal(PROJECT_VERSION, 2);
  assert.equal(PROJECT_FILENAME, 'asm-project.json');
  assert.deepEqual(defaultLigandFit(), {
    scale: 1, offset: 0, pose: { t: [0, 0, 0], r: [0, 0, 0] },
    trim: { enabled: false, receptorShare: 0.5, fillet: 1.5 },
  });

  const s = createInitialState(0);
  assert.deepEqual(s.project.fit, {
    scale: 1.0, target: 0.2, pocketOffset: 0,
    ligands: [],
  });
  assert.equal('trim' in s.project.fit, false);
  assert.deepEqual(s.project.split, { enabled: false, az: 0, el: 0, offset: 0, anchor: null });
  assert.deepEqual(s.project.connectors.magnet, { diameter: 5, thickness: 2, holeDepth: 2, holeGap: 0.15, holesEnabled: true });
  assert.deepEqual(s.project.connectors.magnets, []);
  assert.deepEqual(s.project.connectors.dowel, {
    enabled: false, az: 0, el: 90, axis: 'com', offU: 0, offV: 0,
    diameter: 6, depth: 3, gap: 0.15, baseDiameter: 44, baseThickness: 3,
  });
  assert.deepEqual(s.project.stand, {
    enabled: false, az: 0, el: 90, axis: 'com', offU: 0, offV: 0,
    platFrac: 0.5, lift: 15, baseH: 3, baseR: 34, stemD: 14,
    supportR: 30, supportT: 3, clearance: 0.35, smooth: 2,
  });
  assert.deepEqual(s.project.manufacturing, { printer: 'a1mini', nozzle: 0.4, bed: [180, 180, 180], faceDown: true });
  assert.deepEqual(s.session, {
    selectedLigand: 0, panel: 'import', pickMode: null,
    gizmoMode: 'translate', showGizmo: true,
    imports: [], nextImportId: 1, nextMagnetId: 1,
  });
  assert.deepEqual(s.view, {
    recOpacity: 0.38, ligOpacity: 1,
    showRec: true, showLig: [], showCav: false, showMag: true,
    colorMode: 'clearance', projection: 'perspective', autoRotate: false,
    showBed: true, showAxes: true, wire: false,
    viewMode: 'assembly', explode: 0, showA: true, showB: true,
    highlightFragments: false,
  });
});

test('state: createInitialState seeds per-ligand arrays with independent objects', () => {
  const s = createInitialState(3);
  assert.equal(s.project.fit.ligands.length, 3);
  assert.deepEqual(s.view.showLig, [true, true, true]);
  s.project.fit.ligands[0].pose.t[0] = 4;
  s.project.fit.ligands[0].scale = 0.5;
  s.project.fit.ligands[0].trim.receptorShare = 0.7;
  s.project.fit.ligands[0].trim.enabled = true;
  assert.equal(s.project.fit.ligands[1].pose.t[0], 0);
  assert.equal(s.project.fit.ligands[1].scale, 1);
  assert.deepEqual(s.project.fit.ligands[1].trim, { enabled: false, receptorShare: 0.5, fillet: 1.5 });
  assert.notEqual(s.project.fit.ligands[0].pose, s.project.fit.ligands[1].pose);
  assert.notEqual(s.project.fit.ligands[0].trim, s.project.fit.ligands[1].trim);
  assert.equal('trim' in s.project.fit, false);
  const neg = createInitialState(-2);
  assert.deepEqual(neg.project.fit.ligands, []);
  assert.deepEqual(neg.view.showLig, []);
  const nan = createInitialState('x');
  assert.deepEqual(nan.project.fit.ligands, []);
});

test('store: getState / update / subscribe / unsubscribe / replace', () => {
  const initial = { project: { fit: { scale: 1 } }, view: { exploded: 0 } };
  const store = createStore(initial);
  assert.equal(store.getState(), initial);
  assert.equal(store.getState().project.fit.scale, 1);

  const calls = [];
  const unsub = store.subscribe((state, changed) => calls.push({ state, changed }));
  const returned = store.update(['fit'], (s) => { s.project.fit.scale = 1.5; });
  assert.equal(returned, initial);
  assert.equal(store.getState().project.fit.scale, 1.5);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].state, initial);
  assert.deepEqual(calls[0].changed, ['fit']);
  assert.notEqual(calls[0].changed, ['fit']);

  // a string slice name is normalised to a one-element array shared by all subscribers
  const seen = [];
  const unsub2 = store.subscribe((state, changed) => { seen.push(changed); });
  store.update('view', (s) => { s.view.exploded = 12; });
  assert.deepEqual(calls[1].changed, ['view']);
  assert.deepEqual(seen[0], ['view']);
  unsub();
  unsub2();

  // update(fn) defaults changed to ['all']
  const calls2 = [];
  const unsub3 = store.subscribe((state, changed) => calls2.push(changed));
  store.update((s) => { s.view.exploded = 3; });
  assert.deepEqual(calls2[0], ['all']);
  assert.throws(() => store.update(['x']), /requires a mutator function/);

  const next = { project: { fit: { scale: 2 } }, view: { exploded: 0 }, replaced: true };
  store.replace(next);
  assert.equal(store.getState(), next);
  assert.deepEqual(calls2[1], ['all']);
  const calls3 = [];
  store.subscribe((state, changed) => calls3.push(changed));
  store.replace(next, ['all', 'model']);
  assert.deepEqual(calls3[0], ['all', 'model']);
  unsub3();
});

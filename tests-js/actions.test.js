import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createApp } from '../web/src/app/app.js';
import { IMPORT_PALETTE } from '../web/src/app/actions.js';
import { encodeSTL } from '../web/src/domain/manufacturing/stl.js';
import { readFixture, loadApp } from './_helpers.js';

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

test('actions: loadBundle resets the session but keeps the manufacturing preference', async () => {
  const app = await loadApp('single');
  assert.equal(app.ready, true);
  assert.equal(app.model.receptor.name, '6W63');
  const st = app.state;
  // dirty every slice / session / view setting
  st.project.fit.pocketOffset = 0.5;
  st.project.fit.ligands[0].trim = { enabled: true, receptorShare: 0.3, fillet: 2.5 };
  st.project.fit.ligands[0].scale = 0.9;
  st.project.fit.ligands[0].offset = 0.2;
  st.project.fit.ligands[0].pose.t = [1, 2, 3];
  st.project.split.enabled = true;
  st.project.split.offset = 4;
  st.project.split.anchor = [1, 1, 1];
  st.project.connectors.magnets = [{ id: 9 }];
  st.project.connectors.dowel.enabled = true;
  st.project.connectors.dowel.az = 40;
  st.project.connectors.dowel.el = 55;
  st.project.connectors.dowel.axis = 'mid';
  st.project.connectors.dowel.offU = 12;
  st.project.connectors.dowel.offV = -9;
  st.project.stand.enabled = true;
  st.project.manufacturing.printer = 'ender3';
  st.project.manufacturing.nozzle = 0.6;
  st.project.manufacturing.bed = [220, 220, 250];
  st.project.manufacturing.faceDown = false;
  st.session.selectedLigand = 0;
  st.session.panel = 'output';
  st.session.pickMode = 'surface';
  st.session.imports = [{ id: 1 }];
  st.session.nextImportId = 5;
  st.session.nextMagnetId = 12;
  st.view.explode = 9;
  st.view.showA = false;
  st.view.colorMode = 'mono';
  st.view.projection = 'orthographic';
  st.view.autoRotate = true;
  st.view.recOpacity = 0.7;

  const model = await app.actions.loadBundle(readFixture('single'));
  assert.equal(model.receptor.name, '6W63');
  assert.equal(model.format, 'asm1');
  const next = app.state;
  assert.notEqual(next, st);
  assert.equal(next.project.fit.pocketOffset, 0);
  assert.equal('trim' in next.project.fit, false);
  assert.equal(next.project.fit.ligands.length, 1);
  assert.deepEqual(next.project.fit.ligands[0].trim, { enabled: false, receptorShare: 0.5, fillet: 1.5 });
  assert.equal(next.project.fit.ligands[0].scale, 1);
  assert.equal(next.project.fit.ligands[0].offset, 0);
  assert.deepEqual(next.project.fit.ligands[0].pose.t, [0, 0, 0]);
  assert.equal(next.project.split.enabled, false);
  assert.equal(next.project.split.offset, 0);
  assert.equal(next.project.split.anchor, null);
  const preset0 = app.model.splitPresets[0].n;
  const seeded = { az: Math.atan2(preset0[1], preset0[0]) * 180 / Math.PI, el: Math.asin(preset0[2]) * 180 / Math.PI };
  assert.ok(near(next.project.split.az, seeded.az, 1e-9));
  assert.ok(near(next.project.split.el, seeded.el, 1e-9));
  assert.deepEqual(next.project.connectors.magnets, []);
  assert.equal(next.project.connectors.dowel.enabled, false);
  assert.equal(next.project.connectors.dowel.az, 0);
  assert.equal(next.project.connectors.dowel.el, 90);
  assert.equal(next.project.connectors.dowel.axis, 'com');
  assert.equal(next.project.connectors.dowel.offU, 0);
  assert.equal(next.project.connectors.dowel.offV, 0);
  assert.equal(next.project.stand.enabled, false);
  // kept preference
  assert.equal(next.project.manufacturing.printer, 'ender3');
  assert.equal(next.project.manufacturing.nozzle, 0.6);
  assert.deepEqual(next.project.manufacturing.bed, [220, 220, 250]);
  assert.equal(next.project.manufacturing.faceDown, true); // reset to default
  // session/view reset
  assert.equal(next.session.panel, 'fit');
  assert.equal(next.session.pickMode, null);
  assert.deepEqual(next.session.imports, []);
  assert.equal(next.session.nextImportId, 1);
  assert.equal(next.session.nextMagnetId, 1);
  assert.equal(next.view.explode, 0);
  assert.equal(next.view.showA, true);
  assert.equal(next.view.colorMode, 'clearance');
  assert.equal(next.view.projection, 'perspective');
  assert.equal(next.view.autoRotate, false);
  assert.equal(next.view.recOpacity, 0.38);
  assert.ok(near(app.derived.fit.minClear, -0.6793003086776193, 1e-6));
  assert.equal(app.derived.magnets.length, 0);
  assert.equal(app.derived.stand, null);
  assert.equal(app.derived.dowel, null);

  // base64 input is accepted as well
  const b64 = readFixture('multi').toString('base64');
  const model2 = await app.actions.loadBundle(b64);
  assert.equal(model2.ligands.length, 2);
  assert.deepEqual(model2.ligands.map((l) => l.name), ['X77', 'SPH']);
  assert.deepEqual(app.state.view.showLig, [true, true]);
  assert.equal('trim' in app.state.project.fit, false);
  for (const ligFit of app.state.project.fit.ligands) {
    assert.deepEqual(ligFit.trim, { enabled: false, receptorShare: 0.5, fillet: 1.5 });
  }
});

test('actions: loadBundle rejects invalid bundles without clobbering a loaded model', async () => {
  const app = createApp();
  await assert.rejects(() => app.actions.loadBundle(new Uint8Array(0)), /没有嵌入模型数据/);
  assert.equal(app.ready, false);
  await app.actions.loadBundle(readFixture('single'));
  const before = app.model;
  await assert.rejects(() => app.actions.loadBundle(new Uint8Array([1, 2, 3])), /文件太短/);
  assert.equal(app.ready, true);
  assert.equal(app.model, before);
});

test('actions: exportProject / applyProjectDocument through the app API', async () => {
  const app = await loadApp('multi');
  app.actions.selectLigand(1);
  app.store.update(['fit'], (s) => {
    s.project.fit.ligands[1].pose.t = [1.5, 0, 0];
    s.project.fit.scale = 1.1;
    s.project.fit.pocketOffset = 0.3;
  });
  app.actions.setSplitPreset(0);
  app.actions.setPick('plane');
  const exported = app.actions.exportProject();
  assert.equal(exported.filename, 'asm-project.json');
  assert.equal(exported.mime, 'application/json');
  assert.equal(typeof exported.json, 'string');
  const parsed = JSON.parse(exported.json);
  assert.deepEqual(parsed, exported.document);
  assert.equal(await exported.blob.text(), exported.json);
  assert.equal(exported.blob.type, 'application/json');
  assert.equal(exported.document.format, 'asm-project');
  assert.equal(exported.document.version, 2);
  assert.equal(exported.document.fit.selected, 1);
  assert.deepEqual(exported.document.fit.ligands[1].pose.translate_mm, [1.5, 0, 0]);
  const rebuilt = app.actions.buildProjectDocument();
  assert.deepEqual({ ...rebuilt, created: exported.document.created }, exported.document);

  // mutate state, then apply the exported document back
  app.actions.selectLigand(0);
  app.store.update(['fit'], (s) => {
    s.project.fit.pocketOffset = 0;
    s.project.fit.ligands[1].pose.t = [0, 0, 0];
    s.project.fit.scale = 1;
  });
  const appliedState = app.actions.applyProjectDocument(parsed);
  assert.equal(appliedState, app.state);
  assert.equal(app.state.project.fit.scale, 1.1);
  assert.equal(app.state.project.fit.pocketOffset, 0.3);
  assert.equal(app.state.session.selectedLigand, 1);
  assert.deepEqual(app.state.project.fit.ligands[1].pose.t, [1.5, 0, 0]);
  assert.equal(app.state.session.pickMode, 'plane'); // preserved non-serialized field
  assert.equal(app.derived.split.normal.length, 3);

  const before = JSON.stringify(app.store.getState());
  assert.throws(() => app.actions.applyProjectDocument({ format: 'nope' }), /格式标记无效/);
  assert.equal(JSON.stringify(app.store.getState()), before);
});

test('actions: importFiles parses STL parts without DOM and records errors', async () => {
  const app = await loadApp('single');
  app.store.update(['fit'], (s) => { s.project.fit.scale = 2; });
  const tris = new Float64Array([0, 0, 0, 2, 0, 0, 0, 2, 0]);
  const buf = encodeSTL(tris, 1);
  const file = { name: 'tri.stl', arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
  const bad = { name: 'bad.xyz', arrayBuffer: async () => new ArrayBuffer(0) };
  const res = await app.actions.importFiles(file, bad);
  assert.equal(res.length, 2);
  assert.equal(res[0].ok, true);
  assert.equal(res[0].id, 1);
  assert.equal(res[0].name, 'tri.stl');
  assert.equal(res[0].import.id, 1);
  assert.equal(res[0].import.name, 'tri.stl');
  assert.equal(res[0].import.k, 0.5); // 1 / fit.scale
  assert.equal(res[0].import.visible, true);
  assert.deepEqual(res[0].import.t, [0, 0, 0]);
  assert.deepEqual(res[0].import.r, [0, 0, 0]);
  assert.ok(near(res[0].import.dims[0], 2, 1e-6) && near(res[0].import.dims[1], 2, 1e-6));
  assert.equal(res[0].import.volume, 0);
  assert.equal(res[0].import.color, IMPORT_PALETTE[0]);
  assert.equal(res[0].import.opacity, 1);
  assert.equal(res[0].import.wireframe, false);
  assert.equal(res[1].ok, false);
  assert.equal(res[1].name, 'bad.xyz');
  assert.equal(res[1].error, '不支持的格式');
  assert.equal(res[1].import, undefined);
  assert.equal(app.state.session.imports.length, 1);
  assert.equal(app.state.session.nextImportId, 2);
  // imports appear in derived? session.imports kept and preserved across project apply
  const doc = app.actions.buildProjectDocument();
  const next = app.actions.applyProjectDocument(doc);
  assert.equal(next.session.imports.length, 1);
  assert.equal(next.session.nextImportId, 2);
  assert.equal(next.session.imports[0].color, IMPORT_PALETTE[0]);
  assert.equal(next.session.imports[0].opacity, 1);
  assert.equal(next.session.imports[0].wireframe, false);
  // subsequent imports continue numbering and cycle the style palette
  const res2 = await app.actions.importFiles(null, [], file);
  assert.equal(res2.length, 1);
  assert.equal(res2[0].id, 2);
  assert.equal(res2[0].import.color, IMPORT_PALETTE[1]);
  assert.equal(res2[0].import.opacity, 1);
  assert.equal(res2[0].import.wireframe, false);
  assert.equal(app.state.session.nextImportId, 3);
});

test('actions: fragments and picking are available on the app facade', async () => {
  const app = await loadApp('single');
  app.actions.setSplitPreset(0);
  const A = app.fragments('A');
  assert.equal(app.halfFragments, app.fragments);
  assert.equal(A.pieces, 2);
  assert.equal(A.frags, 1);
  assert.equal(A.specks, 0);
  assert.ok(near(A.loose[0], 54.85846783877745, 1e-6));
  assert.ok(near(A.total, 18233.118004930082, 1e-4));
  const B = app.fragments('B');
  assert.equal(B.pieces, 2);
  assert.equal(B.frags, 1);
  assert.ok(near(B.loose[0], 14.617747636804562, 1e-6));
  assert.ok(near(B.total, 21476.845232529075, 1e-4));
  // cached result reused
  assert.equal(app.fragments('A'), A);
  // fragment cache invalidated by split changes
  app.store.update(['split'], (s) => { s.project.split.offset = 3; });
  const A2 = app.fragments('A');
  assert.notEqual(A2, A);
  app.actions.setSplitPreset(0);

  // picking: visibleRec follows split enablement and showA/showB
  assert.equal(app.visibleRec(0, 0, 0), true);
  app.actions.setSplitPreset('x');
  const plane = app.getSplitPlane();
  const pA = plane.anchor.clone().addScaledVector(plane.normal, -2);
  const pB = plane.anchor.clone().addScaledVector(plane.normal, 2);
  assert.equal(app.visibleRec(pA.x, pA.y, pA.z), true);
  assert.equal(app.visibleRec(pB.x, pB.y, pB.z), true);
  app.store.update(['view'], (s) => {
    s.view.showA = false;
    s.view.showB = false;
    s.view.explode = 4;
  });
  assert.equal(app.visibleRec(pA.x, pA.y, pA.z), false);
  assert.equal(app.visibleRec(pB.x, pB.y, pB.z), false);
  app.actions.setSplitPreset('x'); // re-anchor before ray march
  app.store.update(['view'], (s) => { s.view.showA = true; s.view.showB = true; s.view.explode = 0; });
  const rt = app.runtime;
  const origin = new THREE.Vector3(...rt.receptor.center.toArray()).add(new THREE.Vector3(0, 0, 1).multiplyScalar(rt.receptor.radius + 20));
  const hit = app.march(origin, new THREE.Vector3(0, 0, -1), 'rec');
  assert.ok(hit);
  assert.equal(hit.which, 'rec');
  assert.ok(hit.t > 0);
  assert.ok(near(hit.n.length(), 1, 1e-9));
  const lig = rt.ligands[0];
  const o2 = lig.c.clone().add(new THREE.Vector3(0, 0, 40));
  const dir2 = lig.c.clone().sub(o2).normalize();
  const ligHit = app.march(o2, dir2, 0);
  assert.ok(ligHit && ligHit.which === 'lig' && ligHit.k === 0);
  assert.ok(ligHit.n.length() > 0);
});

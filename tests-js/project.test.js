import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  buildProjectDocument, applyProjectDocument, migrateConfigV1,
} from '../web/src/app/project.js';
import { createInitialState, PROJECT_FORMAT, PROJECT_VERSION, PROJECT_FILENAME } from '../web/src/app/state.js';
import { addPlanePair, addMagnet, magnetWorld } from '../web/src/domain/connectors/magnets.js';
import { splitN, splitD, splitCenter, planeBasis, splitAnchor, normalAngles } from '../web/src/domain/split/split.js';
import { createApp } from '../web/src/app/app.js';
import { projectDoc } from './fixtures-doc.js';
import { loadApp, makeAsm2Fixture, buildBundle } from './_helpers.js';

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const nearVec = (a, b, tol = 1e-6) => a.length === b.length && a.every((v, i) => near(v, b[i], tol));

test('project: buildProjectDocument writes the v2 schema and per-entity magnet dimensions', async () => {
  const app = await loadApp('multi');
  const st = app.state;
  st.project.fit.scale = 1.2;
  st.project.fit.target = 0.25;
  st.project.fit.pocketOffset = 0.15;
  st.project.fit.ligands[0] = { scale: 0.9, offset: 0.2, pose: { t: [1, -2, 0.5], r: [0, 10, -20] }, trim: { enabled: true, receptorShare: 0.35, fillet: 2.2 } };
  st.project.fit.ligands[1] = { scale: 0.8, offset: 0.1, pose: { t: [0, 1, 0], r: [30, 0, 0] }, trim: { enabled: true, receptorShare: 0.6, fillet: 1.8 } };
  st.session.selectedLigand = 1;
  st.project.split.az = 30;
  st.project.split.el = -20;
  st.project.split.offset = 1.5;
  st.project.split.anchor = null;
  st.project.split.enabled = true;
  st.view.explode = 3;
  st.view.showA = false;
  st.view.showB = true;
  st.project.connectors.magnet = { diameter: 6, thickness: 2.5, holeDepth: 3, holeGap: 0.2, holesEnabled: false };
  st.project.connectors.dowel = { enabled: true, az: 35, el: 70, axis: 'mid', offU: 12, offV: -8, diameter: 8, depth: 4, gap: 0.2, baseDiameter: 50, baseThickness: 4 };
  st.project.connectors.magnets = [];
  st.project.stand = {
    enabled: true, az: 15, el: 80, axis: 'mid', offU: 1, offV: -2,
    platFrac: 0.4, lift: 20, baseH: 4, baseR: 40, stemD: 16,
    supportR: 32, supportT: 4, clearance: 0.3, smooth: 1.5,
  };
  st.project.manufacturing = { printer: 'ender3', nozzle: 0.6, bed: [220, 220, 250], faceDown: false };
  st.session.nextMagnetId = 1;

  // plane pair on the current plane, plus a receptor magnet with custom per-entity dimensions
  const n = splitN(st.project.split);
  const center = splitCenter(app.runtime, 1);
  const anchor = splitAnchor(st.project.split, center);
  const [t1, t2] = planeBasis(n);
  const point = anchor.clone().addScaledVector(n, 1.5 / 1.2).addScaledVector(t1, 4).addScaledVector(t2, 3);
  const pairA = addPlanePair(st, app.runtime, point);
  pairA.pole = -1;
  // change the connector defaults after the pair was placed so per-entity dimensions are distinguishable
  st.project.connectors.magnet.diameter = 5;
  st.project.connectors.magnet.thickness = 2;
  const recMag = addMagnet(st, 'rec', [10, 20, 30], [0, 0, 1], { diameter: 8, thickness: 3, pole: -1 });
  const ligMag = addMagnet(st, 'lig:1', [center.x + 1, center.y, center.z], [1, 0, 0], { diameter: 4, thickness: 1.5 });

  const doc = buildProjectDocument(st, app.runtime);
  assert.equal(doc.format, PROJECT_FORMAT);
  assert.equal(doc.version, PROJECT_VERSION);
  assert.equal(PROJECT_FILENAME, 'asm-project.json');
  assert.ok(!Number.isNaN(Date.parse(doc.created)));
  assert.deepEqual(doc.model, { receptor: 'RECEPTOR', ligands: ['X77', 'SPH'] });
  assert.equal(doc.fit.scale_mm_per_angstrom, 1.2);
  assert.equal(doc.fit.target_clearance_mm, 0.25);
  assert.equal(doc.fit.pocket_offset_mm, 0.15);
  assert.equal('trim' in doc.fit, false);
  assert.equal(doc.fit.selected, 1);
  assert.deepEqual(doc.fit.ligands, [
    { name: 'X77', scale: 0.9, offset_mm: 0.2, pose: { translate_mm: [1, -2, 0.5], rotate_deg: [0, 10, -20] }, trim: { enabled: true, receptor_share: 0.35, fillet_mm: 2.2 } },
    { name: 'SPH', scale: 0.8, offset_mm: 0.1, pose: { translate_mm: [0, 1, 0], rotate_deg: [30, 0, 0] }, trim: { enabled: true, receptor_share: 0.6, fillet_mm: 1.8 } },
  ]);
  assert.equal(doc.split.enabled, true);
  assert.ok(nearVec(doc.split.normal, n.toArray().map((v) => +v.toFixed(5)), 1e-6));
  const dExpected = splitD(st.project.split, center, 1.2);
  assert.ok(near(doc.split.d_mm, Math.round(dExpected * 1.2 * 1000) / 1000, 1e-6));
  assert.equal(doc.split.explode_mm, 3);
  assert.equal(doc.split.show_a, false);
  assert.equal(doc.split.show_b, true);
  assert.deepEqual(doc.connectors.magnet, {
    diameter_mm: 5, thickness_mm: 2, hole_depth_mm: 3, hole_gap_mm: 0.2, holes_enabled: false,
  });
  assert.deepEqual(doc.connectors.dowel, {
    enabled: true, az_deg: 35, el_deg: 70, axis: 'mid', offset_u_mm: 12, offset_v_mm: -8,
    diameter_mm: 8, depth_mm: 4, gap_mm: 0.2, base_diameter_mm: 50, base_thickness_mm: 4,
  });
  assert.deepEqual(doc.stand, {
    enabled: true, az_deg: 15, el_deg: 80, axis: 'mid', offset_u_mm: 1, offset_v_mm: -2,
    platform_frac: 0.4, lift_mm: 20, base_height_mm: 4, base_radius_mm: 40, stem_diameter_mm: 16,
    support_radius_mm: 32, support_thickness_mm: 4, clearance_mm: 0.3, smooth_mm: 1.5,
  });
  assert.deepEqual(doc.manufacturing, {
    printer: 'ender3', printer_model: 'Ender-3 系列', nozzle_mm: 0.6, bed_mm: [220, 220, 250], face_down: false,
  });

  assert.equal(doc.connectors.magnets.length, 4);
  const aDoc = doc.connectors.magnets.find((m) => m.host === 'A');
  const bDoc = doc.connectors.magnets.find((m) => m.host === 'B');
  const rDoc = doc.connectors.magnets.find((m) => m.host === 'rec');
  const lDoc = doc.connectors.magnets.find((m) => m.host === 'lig:1');
  assert.ok(aDoc && bDoc && rDoc && lDoc);
  assert.equal(aDoc.id, 1);
  assert.equal(aDoc.pole, -1);
  assert.equal(bDoc.pole, 1);
  // global defaults stay global; each magnet carries its own physical dimensions (mm -> rounded)
  assert.equal(aDoc.diameter_mm, 6); // placed while the connector default was 6 / 2.5 mm
  assert.equal(aDoc.thickness_mm, 2.5);
  assert.equal(rDoc.diameter_mm, 8);
  assert.equal(rDoc.thickness_mm, 3);
  assert.equal(lDoc.diameter_mm, 4);
  assert.equal(lDoc.thickness_mm, 1.5);
  assert.ok(nearVec(aDoc.uv_mm, [4 * 1.2, 3 * 1.2], 1e-5));
  assert.ok(nearVec(aDoc.center_mm, point.toArray().map((v) => v * 1.2), 2e-3));
  assert.ok(nearVec(rDoc.center_mm, [12, 24, 36], 1e-9));
  assert.ok(nearVec(rDoc.axis, [0, 0, 1], 1e-9));
});

test('project: applyProjectDocument round-trips a v2 document and preserves session/view', async () => {
  const app = await loadApp('multi');
  const st = app.state;
  st.project.fit.scale = 1.2;
  st.project.fit.target = 0.25;
  st.project.fit.pocketOffset = 0.15;
  st.project.fit.ligands[0] = { scale: 0.9, offset: 0.2, pose: { t: [1, -2, 0.5], r: [0, 10, -20] }, trim: { enabled: true, receptorShare: 0.35, fillet: 2.2 } };
  st.project.fit.ligands[1] = { scale: 0.8, offset: 0.1, pose: { t: [0, 1, 0], r: [30, 0, 0] }, trim: { enabled: true, receptorShare: 0.6, fillet: 1.8 } };
  st.session.selectedLigand = 1;
  st.project.split.az = 30;
  st.project.split.el = -20;
  st.project.split.offset = 1.5;
  st.project.split.anchor = null;
  st.project.split.enabled = true;
  st.view.explode = 0;
  st.view.showA = false;
  st.view.showB = true;
  st.project.connectors.magnet = { diameter: 6, thickness: 2.5, holeDepth: 3, holeGap: 0.2, holesEnabled: false };
  st.project.connectors.dowel = { enabled: true, az: 35, el: 70, axis: 'mid', offU: 12, offV: -8, diameter: 8, depth: 4, gap: 0.2, baseDiameter: 50, baseThickness: 4 };
  st.project.connectors.magnets = [];
  st.project.stand = {
    enabled: true, az: 15, el: 80, axis: 'mid', offU: 1, offV: -2,
    platFrac: 0.4, lift: 20, baseH: 4, baseR: 40, stemD: 16,
    supportR: 32, supportT: 4, clearance: 0.3, smooth: 1.5,
  };
  st.project.manufacturing = { printer: 'ender3', nozzle: 0.6, bed: [220, 220, 250], faceDown: false };
  st.session.nextMagnetId = 1;
  const n = splitN(st.project.split);
  const center = splitCenter(app.runtime, 1);
  const anchor = splitAnchor(st.project.split, center);
  const [t1, t2] = planeBasis(n);
  const point = anchor.clone().addScaledVector(n, 1.5 / 1.2).addScaledVector(t1, 4).addScaledVector(t2, 3);
  const pair = addPlanePair(st, app.runtime, point);
  st.project.connectors.magnet.diameter = 5;
  st.project.connectors.magnet.thickness = 2;
  const recMag = addMagnet(st, 'rec', [10, 20, 30], [0, 0, 1], { diameter: 8, thickness: 3, pole: -1 });
  const ligMag = addMagnet(st, 'lig:1', [center.x + 1, center.y, center.z], [1, 0, 0], { diameter: 4, thickness: 1.5 });
  const doc = buildProjectDocument(st, app.runtime);

  // non-serialized session/view fields on the target state must survive
  const prev = createInitialState(2);
  prev.session.panel = 'split';
  prev.session.pickMode = 'plane';
  prev.session.gizmoMode = 'rotate';
  prev.session.showGizmo = false;
  prev.session.imports = [{ id: 7, name: 'part.stl', color: '#123456', opacity: 0.5, wireframe: true }];
  prev.session.nextImportId = 8;
  prev.view.recOpacity = 0.5;
  prev.view.ligOpacity = 0.8;
  prev.view.showRec = false;
  prev.view.showCav = true;
  prev.view.showMag = false;
  prev.view.colorMode = 'mono';
  prev.view.projection = 'orthographic';
  prev.view.autoRotate = true;
  prev.view.showBed = false;
  prev.view.showAxes = false;
  prev.view.wire = true;
  prev.view.viewMode = 'halfA';
  prev.view.showLig = [true, false];
  prev.view.highlightFragments = true;
  const prevJson = JSON.stringify(prev);
  const next = applyProjectDocument(prev, app.runtime, doc);
  assert.notEqual(next, prev);
  assert.equal(JSON.stringify(prev), prevJson); // input state not mutated

  assert.equal(next.project.fit.scale, 1.2);
  assert.equal(next.project.fit.target, 0.25);
  assert.equal(next.project.fit.pocketOffset, 0.15);
  assert.equal('trim' in next.project.fit, false);
  assert.deepEqual(next.project.fit.ligands, st.project.fit.ligands);
  assert.equal(next.session.selectedLigand, 1);
  assert.equal(next.project.split.enabled, true);
  assert.equal(next.project.split.anchor, null);
  const nn = splitN(next.project.split);
  assert.ok(nearVec(nn.toArray(), doc.split.normal, 2e-4));
  assert.ok(near(next.project.split.offset, doc.split.d_mm - center.dot(nn) * 1.2, 1e-9));
  assert.equal(next.view.explode, 0);
  assert.equal(next.view.showA, false);
  assert.equal(next.view.showB, true);
  assert.deepEqual(next.project.connectors.magnet, {
    diameter: 5, thickness: 2, holeDepth: 3, holeGap: 0.2, holesEnabled: false,
  });
  assert.deepEqual(next.project.connectors.dowel, {
    enabled: true, az: 35, el: 70, axis: 'mid', offU: 12, offV: -8,
    diameter: 8, depth: 4, gap: 0.2, baseDiameter: 50, baseThickness: 4,
  });
  assert.deepEqual(next.project.stand, st.project.stand);
  assert.deepEqual(next.project.manufacturing, { printer: 'ender3', nozzle: 0.6, bed: [220, 220, 250], faceDown: false });

  // magnets: dimensions per entity, poles, uv, pairing and world coordinates
  const mags = next.project.connectors.magnets;
  assert.equal(mags.length, 4);
  const a = mags.find((m) => m.host === 'A');
  const b = mags.find((m) => m.host === 'B');
  const r = mags.find((m) => m.host === 'rec');
  const l = mags.find((m) => m.host === 'lig:1');
  assert.ok(a && b && r && l);
  assert.equal(a.id, pair.id);
  assert.equal(a.pair, b.id);
  assert.equal(b.pair, a.id);
  assert.equal(a.outer, 1);
  assert.equal(b.outer, -1);
  assert.equal(a.pole, 1);
  assert.ok(near(a.radius, 3 / 1.2, 1e-9));
  assert.ok(near(a.height, 2.5 / 1.2, 1e-9));
  assert.ok(nearVec(a.uv, [4, 3], 1e-2));
  assert.ok(nearVec(b.uv, a.uv, 1e-9));
  assert.equal(r.id, recMag.id);
  assert.equal(r.pole, -1);
  assert.ok(near(r.radius, 4 / 1.2, 1e-9));
  assert.ok(near(r.height, 3 / 1.2, 1e-9));
  assert.ok(nearVec(r.axis, [0, 0, 1], 1e-9));
  assert.ok(nearVec(r.pos, [10, 20, 30], 1e-2));
  assert.equal(l.host, 'lig:1');
  assert.equal(l.pair, null);
  assert.equal(next.session.nextMagnetId, 5);

  // preserved non-serialized fields
  assert.equal(next.session.panel, 'split');
  assert.equal(next.session.pickMode, 'plane');
  assert.equal(next.session.gizmoMode, 'rotate');
  assert.equal(next.session.showGizmo, false);
  assert.deepEqual(next.session.imports, [{ id: 7, name: 'part.stl', color: '#123456', opacity: 0.5, wireframe: true }]);
  assert.equal(next.session.nextImportId, 8);
  assert.equal(next.view.recOpacity, 0.5);
  assert.equal(next.view.ligOpacity, 0.8);
  assert.equal(next.view.showRec, false);
  assert.equal(next.view.showCav, true);
  assert.equal(next.view.showMag, false);
  assert.equal(next.view.colorMode, 'mono');
  assert.equal(next.view.projection, 'orthographic');
  assert.equal(next.view.autoRotate, true);
  assert.equal(next.view.showBed, false);
  assert.equal(next.view.showAxes, false);
  assert.equal(next.view.wire, true);
  assert.equal(next.view.viewMode, 'halfA');
  assert.deepEqual(next.view.showLig, [true, false]);
  assert.equal(next.view.highlightFragments, true);

  // applying through the app action updates derived state
  app.actions.applyProjectDocument(doc);
  assert.ok(near(app.derived.split.d, splitD(st.project.split, center, 1.2), 0.01));
  assert.equal(app.derived.magnets.length, 4);
  const recOut = app.derived.outputs.find((o) => o.id === 'receptor');
  const recExp = app.exportData('receptor');
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < recExp.triangles.length; i += 3) for (let a = 0; a < 3; a++) {
    const v = recExp.triangles[i + a]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v;
  }
  for (let a = 0; a < 3; a++) assert.ok(near(recOut.dims[a], hi[a] - lo[a], 1e-6));
  assert.ok(recOut.volume > 0);
});

test('project: frozen split anchor round-trips as absolute d_mm and keeps magnet world positions', async () => {
  const app = await loadApp('multi');
  app.actions.setSplitPreset(0);
  app.actions.selectLigand(1); // freezes the anchor at ligand 0 centroid
  app.store.update(['split'], (s) => { s.project.split.offset = 1.2; });
  const st = app.state;
  assert.ok(Array.isArray(st.project.split.anchor));
  const plane0 = app.getSplitPlane();
  const [t1, t2] = planeBasis(plane0.normal);
  const point = plane0.anchor.clone().addScaledVector(plane0.normal, 1.2).addScaledVector(t1, 4).addScaledVector(t2, 3);
  app.actions.addPlanePair(point);
  const world0 = app.derived.magnets.map((m) => m.worldPos.slice());

  const doc = buildProjectDocument(app.state, app.runtime);
  assert.ok(near(doc.split.d_mm, plane0.d, 5e-4));
  const next = app.actions.applyProjectDocument(doc);
  assert.equal(next.session.selectedLigand, 1);
  assert.equal(next.project.split.anchor, null);
  const plane1 = app.getSplitPlane();
  assert.ok(near(plane1.d, plane0.d, 0.01)); // absolute plane d is preserved (± document rounding)
  assert.ok(nearVec(plane1.normal.toArray(), plane0.normal.toArray(), 2e-4));

  const mags = app.derived.magnets;
  assert.equal(mags.length, 2);
  const a1 = mags.find((m) => m.host === 'A'), b1 = mags.find((m) => m.host === 'B');
  assert.equal(a1.pairId, b1.id);
  assert.equal(b1.pairId, a1.id);
  const a0 = world0[0], b0 = world0[1];
  assert.ok(nearVec(a1.worldPos, a0, 0.01));
  assert.ok(nearVec(b1.worldPos, b0, 0.01));
});

test('project: apply matches ligand entries by name then by index, clamps fields and validates', async () => {
  const app = await loadApp('multi');
  const doc = buildProjectDocument(app.state, app.runtime);
  // reverse ligand entries: name matching must still put them on the right ligands
  doc.fit.ligands = [
    { name: 'SPH', scale: 0.9, offset_mm: 0.4, pose: { translate_mm: [1, 2, 3], rotate_deg: [10, 20, 30] }, trim: { enabled: true, receptor_share: 5, fillet_mm: 99 } },
    { name: 'X77', scale: 0.8, offset_mm: 0.3, pose: { translate_mm: [-1, 0, 1], rotate_deg: [0, 0, 45] }, trim: { enabled: false, receptor_share: -2, fillet_mm: -1 } },
  ];
  doc.fit.selected = 99;
  doc.fit.scale_mm_per_angstrom = 99;
  doc.fit.target_clearance_mm = -5;
  doc.fit.pocket_offset_mm = 5;
  doc.split.explode_mm = 99;
  doc.connectors.magnet.diameter_mm = 99;
  doc.connectors.magnet.hole_depth_mm = 0;
  doc.connectors.dowel.diameter_mm = 99;
  doc.connectors.dowel.az_deg = 999;
  doc.connectors.dowel.el_deg = -999;
  doc.connectors.dowel.offset_u_mm = 99;
  doc.connectors.dowel.offset_v_mm = -99;
  doc.connectors.dowel.axis = 'weird';
  doc.stand.az_deg = 999;
  doc.stand.axis = 'weird';
  doc.stand.platform_frac = 5;
  doc.manufacturing.printer = 'unknown';
  doc.manufacturing.printer_model = 'A1 / P1S / X1C';
  doc.manufacturing.nozzle_mm = 0.9;
  const next = applyProjectDocument(app.state, app.runtime, doc);
  assert.equal(next.project.fit.ligands[0].scale, 0.8);
  assert.equal(next.project.fit.ligands[0].offset, 0.3);
  assert.deepEqual(next.project.fit.ligands[0].pose.t, [-1, 0, 1]);
  assert.deepEqual(next.project.fit.ligands[0].pose.r, [0, 0, 45]);
  assert.equal(next.project.fit.ligands[1].scale, 0.9);
  assert.equal(next.project.fit.ligands[1].offset, 0.4);
  assert.deepEqual(next.project.fit.ligands[1].pose.t, [1, 2, 3]);
  assert.deepEqual(next.project.fit.ligands[1].pose.r, [10, 20, 30]);
  assert.equal(next.session.selectedLigand, 1);
  assert.equal(next.project.fit.scale, 2.5);
  assert.equal(next.project.fit.target, 0.05);
  assert.equal(next.project.fit.pocketOffset, 2);
  assert.equal('trim' in next.project.fit, false);
  assert.deepEqual(next.project.fit.ligands[0].trim, { enabled: false, receptorShare: 0, fillet: 0 });
  assert.deepEqual(next.project.fit.ligands[1].trim, { enabled: true, receptorShare: 1, fillet: 5 });
  assert.equal(next.view.explode, 40);
  assert.equal(next.project.connectors.magnet.diameter, 12);
  assert.equal(next.project.connectors.magnet.holeDepth, 0.5);
  assert.equal(next.project.connectors.dowel.diameter, 12);
  assert.equal(next.project.connectors.dowel.az, 360);
  assert.equal(next.project.connectors.dowel.el, -90);
  assert.equal(next.project.connectors.dowel.offU, 60);
  assert.equal(next.project.connectors.dowel.offV, -60);
  assert.equal(next.project.connectors.dowel.axis, 'com');
  assert.equal(next.project.stand.az, 360);
  assert.equal(next.project.stand.axis, 'com');
  assert.equal(next.project.stand.platFrac, 1);
  assert.equal(next.project.manufacturing.printer, 'a1');
  assert.equal(next.project.manufacturing.nozzle, 0.4);
  // pose translation / rotation are clamped to ±5 mm / ±180°
  const clampedDoc = JSON.parse(JSON.stringify(doc));
  clampedDoc.fit.ligands[0].pose = { translate_mm: [99, -99, 12], rotate_deg: [200, -999, 999] };
  const poseClamped = applyProjectDocument(app.state, app.runtime, clampedDoc);
  // entry 0 is named SPH and belongs to ligand 1 (SPH)
  assert.deepEqual(poseClamped.project.fit.ligands[1].pose, { t: [5, -5, 5], r: [180, -180, 180] });
  assert.deepEqual(poseClamped.project.fit.ligands[0].pose, { t: [-1, 0, 1], r: [0, 0, 45] });
  // stand offsets allow ±60 mm (UI slider base ±40 expands dynamically): 50/-50 survives, 99 clamps to 60
  clampedDoc.stand.offset_u_mm = 50;
  clampedDoc.stand.offset_v_mm = -50;
  const offOk = applyProjectDocument(app.state, app.runtime, clampedDoc);
  assert.equal(offOk.project.stand.offU, 50);
  assert.equal(offOk.project.stand.offV, -50);
  clampedDoc.stand.offset_u_mm = 99;
  clampedDoc.stand.offset_v_mm = -99;
  const offClamped = applyProjectDocument(app.state, app.runtime, clampedDoc);
  assert.equal(offClamped.project.stand.offU, 60);
  assert.equal(offClamped.project.stand.offV, -60);
  // fallback by index when names are missing
  doc.fit.ligands = [{ scale: 0.7, offset_mm: 0.1 }, { scale: 0.75, offset_mm: 0.2 }];
  delete doc.fit.ligands[0].name; delete doc.fit.ligands[1].name;
  doc.fit.selected = -3;
  doc.manufacturing.printer_model = 'Nope';
  const next2 = applyProjectDocument(app.state, app.runtime, doc);
  assert.equal(next2.project.fit.ligands[0].scale, 0.7);
  assert.equal(next2.project.fit.ligands[0].offset, 0.1);
  assert.equal(next2.project.fit.ligands[1].scale, 0.75);
  for (const lf of next2.project.fit.ligands) {
    assert.deepEqual(lf.trim, { enabled: false, receptorShare: 0.5, fillet: 1.5 });
  }
  assert.equal('trim' in next2.project.fit, false);
  assert.equal(next2.session.selectedLigand, 0);
  assert.equal(next2.project.manufacturing.printer, 'custom');

  // validation errors are Chinese
  const e = (data, re) => assert.throws(() => applyProjectDocument(app.state, app.runtime, data), (err) => {
    assert.ok(err instanceof Error); assert.match(err.message, re); return true;
  });
  e(null, /不是装配检具工程文件/);
  e([], /不是装配检具工程文件/);
  e({}, /格式标记无效/);
  e({ format: 'asm-project', version: 2, connectors: [] }, /结构无效：connectors/);
  e({ format: 'asm-project', version: 1 }, /不支持的工程文件版本/);
  e({ format: 'asm-project', version: 2, fit: [] }, /结构无效：fit/);
  e({ format: 'asm-project', version: 2, split: null }, /结构无效：split/);
  const empty = (await import('../web/src/app/app.js')).createApp();
  assert.throws(() => applyProjectDocument(empty.state, empty.runtime, doc), /还没有载入模型/);
});

test('project: legacy v2 top-level fit.trim migrates to entries lacking per-ligand trim', async () => {
  const app = await loadApp('multi');
  const doc = buildProjectDocument(app.state, app.runtime);
  // strip per-ligand trim and use the old global trim shape
  for (const e of doc.fit.ligands) delete e.trim;
  doc.fit.trim = { enabled: true, receptor_share: 0.4, fillet_mm: 2.0 };
  const inherited = applyProjectDocument(app.state, app.runtime, doc);
  assert.equal('trim' in inherited.project.fit, false);
  for (const lf of inherited.project.fit.ligands) {
    assert.deepEqual(lf.trim, { enabled: true, receptorShare: 0.4, fillet: 2.0 });
  }
  // a present per-ligand trim wins over the legacy global trim
  doc.fit.ligands[0].trim = { enabled: true, receptor_share: 0.8, fillet_mm: 1.0 };
  const mixed = applyProjectDocument(app.state, app.runtime, doc);
  assert.deepEqual(mixed.project.fit.ligands[0].trim, { enabled: true, receptorShare: 0.8, fillet: 1.0 });
  assert.deepEqual(mixed.project.fit.ligands[1].trim, { enabled: true, receptorShare: 0.4, fillet: 2.0 });
  // legacy global clamps share 0..1 and fillet 0..5
  doc.fit.trim = { enabled: true, receptor_share: 9, fillet_mm: -3 };
  delete doc.fit.ligands[0].trim;
  delete doc.fit.ligands[1].trim;
  const clamped = applyProjectDocument(app.state, app.runtime, doc);
  for (const lf of clamped.project.fit.ligands) {
    assert.deepEqual(lf.trim, { enabled: true, receptorShare: 1, fillet: 0 });
  }
});

test('project: v2 ligand matching consumes entries for duplicate and unmatched names', async () => {
  const makeApp = async (modelNames) => {
    const { meta, sections } = makeAsm2Fixture();
    meta.model.ligands = meta.model.ligands.map((lig, k) => ({ ...lig, name: modelNames[k] }));
    const app = createApp();
    await app.actions.loadBundle(buildBundle({ magic: 'ASM2', meta, sections }));
    return app;
  };
  const baseDoc = (app) => {
    const doc = buildProjectDocument(app.state, app.runtime);
    doc.fit.ligands = [];
    return doc;
  };

  // duplicate names: each entry is consumed once and maps 1:1 in order (old code reused the first entry)
  let app = await makeApp(['DUP', 'DUP']);
  let doc = baseDoc(app);
  doc.fit.ligands = [
    { name: 'DUP', scale: 0.7, offset_mm: 0.11, pose: { translate_mm: [1, 0, 0], rotate_deg: [0, 0, 10] } },
    { name: 'DUP', scale: 0.8, offset_mm: 0.22, pose: { translate_mm: [0, 1, 0], rotate_deg: [0, 0, 20] } },
  ];
  let next = applyProjectDocument(app.state, app.runtime, doc);
  assert.deepEqual(next.project.fit.ligands.map((l) => [l.scale, l.offset, l.pose.t, l.pose.r]), [
    [0.7, 0.11, [1, 0, 0], [0, 0, 10]],
    [0.8, 0.22, [0, 1, 0], [0, 0, 20]],
  ]);

  // consumed tracking: entry k does not match, first unused same-name entry is consumed; no reuse afterwards
  app = await makeApp(['DUP', 'DUP']);
  doc = baseDoc(app);
  doc.fit.ligands = [
    { name: 'X', scale: 0.9, offset_mm: 0.3, pose: { translate_mm: [2, 0, 0], rotate_deg: [0, 0, 0] } },
    { name: 'DUP', scale: 0.75, offset_mm: 0.25, pose: { translate_mm: [0, 2, 0], rotate_deg: [0, 0, 15] } },
  ];
  next = applyProjectDocument(app.state, app.runtime, doc);
  assert.equal(next.project.fit.ligands[0].scale, 0.75);
  assert.equal(next.project.fit.ligands[0].offset, 0.25);
  assert.deepEqual(next.project.fit.ligands[0].pose.t, [0, 2, 0]);
  // the second ligand cannot reuse entry 1; fallback entry 1 is also consumed, so it keeps defaults
  assert.equal(next.project.fit.ligands[1].scale, 1);
  assert.equal(next.project.fit.ligands[1].offset, 0);
  assert.deepEqual(next.project.fit.ligands[1].pose.t, [0, 0, 0]);

  // unmatched names fall back to the unused entry at the same index (then defaults when none)
  app = await makeApp(['LIGA', 'LIGB']);
  doc = baseDoc(app);
  doc.fit.ligands = [
    { name: 'NOPE', scale: 0.8, offset_mm: 0.4, pose: { translate_mm: [1, 1, 0], rotate_deg: [0, 0, 5] } },
    { name: 'ALSO-NO', scale: 0.75, offset_mm: 0.2, pose: { translate_mm: [0, 1, 1], rotate_deg: [0, 0, 25] } },
  ];
  next = applyProjectDocument(app.state, app.runtime, doc);
  assert.deepEqual(next.project.fit.ligands.map((l) => [l.scale, l.offset, l.pose.t, l.pose.r]), [
    [0.8, 0.4, [1, 1, 0], [0, 0, 5]],
    [0.75, 0.2, [0, 1, 1], [0, 0, 25]],
  ]);
  // name matches still win over index order, with entries consumed
  app = await makeApp(['LIGA', 'LIGB']);
  doc = baseDoc(app);
  doc.fit.ligands = [
    { name: 'LIGB', scale: 0.9, offset_mm: 0.1, pose: { translate_mm: [0, 0, 1], rotate_deg: [0, 0, 0] } },
    { name: 'LIGA', scale: 0.7, offset_mm: 0.3, pose: { translate_mm: [0, 0, 2], rotate_deg: [0, 0, 0] } },
  ];
  next = applyProjectDocument(app.state, app.runtime, doc);
  assert.equal(next.project.fit.ligands[0].scale, 0.7);
  assert.equal(next.project.fit.ligands[1].scale, 0.9);
  assert.deepEqual(next.project.fit.ligands[0].pose.t, [0, 0, 2]);

  // single entry with an unmatched name is consumed by ligand 0; ligand 1 falls back to defaults
  app = await makeApp(['LIGA', 'LIGB']);
  doc = baseDoc(app);
  doc.fit.ligands = [{ name: 'ONLY-ONE', scale: 0.8, offset_mm: 0.3, pose: { translate_mm: [1, 0, 0], rotate_deg: [0, 0, 0] } }];
  next = applyProjectDocument(app.state, app.runtime, doc);
  assert.equal(next.project.fit.ligands[0].scale, 0.8);
  assert.equal(next.project.fit.ligands[1].scale, 1);
  assert.equal(next.project.fit.ligands[1].offset, 0);
});

test('project: magnet serialization uses seated transforms independent of view.explode', async () => {
  const app = await loadApp('multi');
  app.actions.setSplitPreset(0);
  const plane = app.getSplitPlane();
  const n = plane.normal.clone();
  const [t1, t2] = planeBasis(n);
  const point = plane.anchor.clone().addScaledVector(t1, 4).addScaledVector(t2, 3);
  app.actions.addPlanePair([point.x, point.y, point.z]);
  app.store.update(['view'], (s) => { s.view.explode = 5; });
  const mags0 = app.derived.magnets;
  const A0 = mags0.find((m) => m.host === 'A'), B0 = mags0.find((m) => m.host === 'B');
  assert.ok(A0 && B0);
  assert.ok(nearVec(A0.worldPos, A0.seatedPos, 1e-9));
  // display B is shifted by explode; seated A/B share the plane point
  assert.ok(nearVec(B0.worldPos, B0.seatedPos.map((v, i) => v + n.getComponent(i) * 5), 1e-6));
  assert.ok(nearVec(B0.seatedPos, A0.seatedPos, 1e-6));
  assert.ok(nearVec(B0.worldAxis, B0.seatedAxis, 1e-9));

  const doc = buildProjectDocument(app.state, app.runtime);
  assert.equal(doc.split.explode_mm, 5);
  const magDocA = doc.connectors.magnets.find((m) => m.host === 'A');
  const magDocB = doc.connectors.magnets.find((m) => m.host === 'B');
  assert.deepEqual(magDocB.center_mm, magDocA.center_mm); // B is serialized seated, not exploded
  assert.ok(nearVec(magDocA.center_mm, A0.seatedPos.map((v) => Math.round(v * 1000) / 1000), 1e-9));
  assert.deepEqual(magDocB.axis, magDocA.axis);
  const plainDoc = buildProjectDocument(app.state, app.runtime);
  assert.deepEqual(plainDoc.connectors.magnets.map((m) => m.center_mm), doc.connectors.magnets.map((m) => m.center_mm));
  app.store.update(['view'], (s) => { s.view.explode = 0; });
  const docNoExplode = buildProjectDocument(app.state, app.runtime);
  assert.equal(docNoExplode.split.explode_mm, 0);
  assert.deepEqual(docNoExplode.connectors.magnets.map((m) => m.center_mm), doc.connectors.magnets.map((m) => m.center_mm));
  app.store.update(['view'], (s) => { s.view.explode = 5; });

  // applying the document restores the display transform with exactly one explode offset
  app.actions.applyProjectDocument(doc);
  const mags1 = app.derived.magnets;
  const A1 = mags1.find((m) => m.host === 'A'), B1 = mags1.find((m) => m.host === 'B');
  assert.ok(A1 && B1);
  assert.ok(nearVec(A1.seatedPos, A0.seatedPos, 0.02));
  assert.ok(nearVec(B1.seatedPos, B0.seatedPos, 0.02));
  assert.ok(nearVec(A1.worldPos, A0.worldPos, 0.02));
  assert.ok(nearVec(B1.worldPos, B0.worldPos, 0.02));
  const n1 = app.derived.split.normal;
  assert.ok(nearVec(A1.worldPos, A1.seatedPos, 1e-9));
  assert.ok(nearVec(B1.worldPos, B1.seatedPos.map((v, i) => v + n1[i] * 5), 1e-6));
  const docRebuilt = buildProjectDocument(app.state, app.runtime);
  assert.deepEqual(docRebuilt.connectors.magnets.find((m) => m.host === 'B').center_mm, docRebuilt.connectors.magnets.find((m) => m.host === 'A').center_mm);
});

test('project: migrateConfigV1 maps post/dowel, stand, holes, printer and magnets', async () => {
  const { model } = await import('./_helpers.js').then((h) => h.loadModel('multi'));
  const v1 = projectDoc.v1;
  const mig = migrateConfigV1(v1, model);
  assert.equal(mig.format, 'asm-project');
  assert.equal(mig.version, 2);
  assert.deepEqual(mig.model, { receptor: 'RECEPTOR', ligands: ['X77', 'SPH'] });
  assert.equal(mig.fit.scale_mm_per_angstrom, 1);
  assert.equal(mig.fit.target_clearance_mm, 0.2);
  assert.equal(mig.fit.pocket_offset_mm, 0.4);
  assert.equal('trim' in mig.fit, false);
  assert.equal(mig.fit.selected, 0);
  assert.deepEqual(mig.fit.ligands, [
    { name: 'X77', scale: 0.9, offset_mm: 0.3, pose: { translate_mm: [1, 0, 0], rotate_deg: [0, 0, 30] }, trim: { enabled: false, receptor_share: 0.5, fillet_mm: 1.5 } },
    { name: 'SPH', scale: 1, offset_mm: 0, pose: { translate_mm: [0, 0, 0], rotate_deg: [0, 0, 0] }, trim: { enabled: false, receptor_share: 0.5, fillet_mm: 1.5 } },
  ]);
  assert.deepEqual(mig.split, { enabled: true, normal: [1, 0, 0], d_mm: 3.0418, explode_mm: 5, show_a: true, show_b: true });
  assert.deepEqual(mig.connectors.magnet, {
    diameter_mm: 6, thickness_mm: 3, hole_depth_mm: 3, hole_gap_mm: 0.2, holes_enabled: false,
  });
  assert.deepEqual(mig.connectors.dowel, {
    enabled: true, az_deg: 0, el_deg: 90, axis: 'com', offset_u_mm: 0, offset_v_mm: 0,
    diameter_mm: 8, depth_mm: 4, gap_mm: 0.2, base_diameter_mm: 50, base_thickness_mm: 4,
  });
  assert.equal(mig.stand.enabled, false); // post mode is not the display stand
  assert.deepEqual(mig.stand, {
    enabled: false, az_deg: 10, el_deg: 80, axis: 'mid', offset_u_mm: 2, offset_v_mm: 3,
    platform_frac: 0.4, lift_mm: 20, base_height_mm: 4, base_radius_mm: 40, stem_diameter_mm: 16,
    support_radius_mm: 32, support_thickness_mm: 4, clearance_mm: 0.3, smooth_mm: 1,
  });
  assert.deepEqual(mig.manufacturing, {
    printer: 'ender3', printer_model: 'Ender-3 系列', nozzle_mm: 0.6, bed_mm: [220, 220, 250], face_down: false,
  });
  assert.equal(mig.connectors.magnets.length, 4);
  const [a, b, rec, lig] = mig.connectors.magnets;
  assert.equal(a.id, 1); assert.equal(a.host, 'A'); assert.equal(a.pole, -1);
  assert.equal(a.diameter_mm, 6); assert.equal(a.thickness_mm, 3);
  assert.deepEqual(a.center_mm, [3.0418, 2.2191, 18.9278]);
  assert.deepEqual(a.axis, [1, 0, 0]);
  assert.ok(Math.abs(a.uv_mm[0]) < 0.01 && Math.abs(a.uv_mm[1]) < 0.01);
  assert.ok(nearVec(a.uv_mm, b.uv_mm, 1e-9));
  assert.equal(rec.host, 'rec'); assert.equal(rec.pole, 1); assert.equal(rec.uv_mm, undefined);
  assert.equal(lig.host, 'lig:1');
  assert.equal(lig.diameter_mm, 5); assert.equal(lig.thickness_mm, 2);

  // apply the v1 document through the public migration path
  const { loadApp } = await import('./_helpers.js');
  const app = await loadApp('multi');
  const next = app.actions.applyProjectDocument(v1);
  assert.equal(next.project.fit.pocketOffset, 0.4);
  assert.equal('trim' in next.project.fit, false);
  for (const lf of next.project.fit.ligands) {
    assert.deepEqual(lf.trim, { enabled: false, receptorShare: 0.5, fillet: 1.5 });
  }
  assert.equal(next.project.fit.ligands[0].scale, 0.9);
  assert.equal(next.project.fit.ligands[0].offset, 0.3);
  assert.deepEqual(next.project.fit.ligands[0].pose.t, [1, 0, 0]);
  assert.deepEqual(next.project.fit.ligands[0].pose.r, [0, 0, 30]);
  assert.equal(next.project.split.enabled, true);
  assert.ok(near(next.project.split.az, 0, 1e-9));
  assert.ok(near(next.project.split.el, 0, 1e-9));
  assert.equal(next.project.connectors.magnet.diameter, 6);
  assert.equal(next.project.connectors.magnet.thickness, 3);
  assert.equal(next.project.connectors.magnet.holeDepth, 3);
  assert.equal(next.project.connectors.magnet.holeGap, 0.2);
  assert.equal(next.project.connectors.magnet.holesEnabled, false);
  assert.equal(next.project.connectors.dowel.enabled, true);
  assert.equal(next.project.connectors.dowel.az, 0);
  assert.equal(next.project.connectors.dowel.el, 90);
  assert.equal(next.project.connectors.dowel.axis, 'com');
  assert.equal(next.project.connectors.dowel.offU, 0);
  assert.equal(next.project.connectors.dowel.offV, 0);
  assert.equal(next.project.connectors.dowel.diameter, 8);
  assert.equal(next.project.connectors.dowel.baseDiameter, 50);
  assert.equal(next.project.stand.enabled, false);
  assert.equal(next.project.stand.az, 10);
  assert.equal(next.project.stand.el, 80);
  assert.equal(next.project.stand.axis, 'mid');
  assert.equal(next.project.manufacturing.printer, 'ender3');
  assert.equal(next.project.manufacturing.nozzle, 0.6);
  assert.deepEqual(next.project.manufacturing.bed, [220, 220, 250]);
  assert.equal(next.project.manufacturing.faceDown, false);
  assert.equal(next.view.explode, 5);
  assert.equal(next.view.showA, true);
  assert.equal(next.view.showB, true);
  const mags = next.project.connectors.magnets;
  assert.equal(mags.length, 4);
  const a2 = mags.find((m) => m.host === 'A'), b2 = mags.find((m) => m.host === 'B');
  assert.ok(a2 && b2);
  assert.equal(a2.id, 1);
  assert.equal(a2.pair, 2);
  assert.equal(b2.pair, 1);
  assert.equal(a2.outer, 1);
  assert.equal(b2.outer, -1);
  assert.ok(near(a2.radius, 6 / 2, 1e-9));
  assert.ok(near(a2.height, 3, 1e-9));
  assert.equal(a2.pole, -1);
  assert.equal(b2.pole, 1);
  const rec2 = mags.find((m) => m.host === 'rec'), lig2 = mags.find((m) => m.host === 'lig:1');
  assert.ok(rec2 && lig2);
  assert.ok(near(rec2.radius, 2.5, 1e-9));
  assert.ok(near(lig2.radius, 2.5, 1e-9));
  // derived state was rebuilt from the migrated document
  assert.equal(app.derived.magnets.length, 4);
  assert.ok(app.derived.outputs.find((o) => o.id === 'dowelBase').available);
  assert.ok(app.derived.outputs.find((o) => o.id === 'stand').available === false);

  // shape stand migration and legacy top-level fit/pose fallback
  const shape = {
    format: 'asm-config-1',
    scale_mm_per_angstrom: 1.1,
    fit: { ligand_scale: 0.85, ligand_offset_mm: 0.25, pocket_offset_mm: 0.1 },
    pose: { translate_mm: [0.5, 0, 0], rotate_deg: [0, 0, 15] },
    stand: { enabled: true, type: 'shape', az_deg: 30, el_deg: 70, axis: 'low', post: { dia_mm: 7 } },
    holes: { depth_mm: 2.5, gap_mm: 0.1, enabled: true, face_down: true },
    printer: { model: 'Prusa MK4', bed_mm: [250, 210, 220], nozzle_mm: 0.4 },
  };
  const migShape = migrateConfigV1(shape, model);
  assert.equal(migShape.connectors.dowel.enabled, false);
  assert.equal(migShape.connectors.magnet.diameter_mm, 5);
  assert.equal(migShape.connectors.magnet.thickness_mm, 2);
  assert.equal(migShape.stand.enabled, true);
  assert.equal(migShape.fit.ligands[0].scale, 0.85);
  assert.equal(migShape.fit.ligands[0].offset_mm, 0.25);
  assert.deepEqual(migShape.fit.ligands[0].pose, { translate_mm: [0.5, 0, 0], rotate_deg: [0, 0, 15] });
  assert.equal(migShape.fit.ligands[1].scale, 1);
  assert.equal(migShape.manufacturing.printer, 'mk4');
  assert.equal(migShape.manufacturing.bed_mm.join(), '250,210,220');
  assert.throws(() => migrateConfigV1({ format: 'wrong' }, model), /不是装配检具导出的配置文件/);
  assert.equal(migrateConfigV1({ format: 'asm-config-1', ligands: [] }, model).fit.ligands.length, 2);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRINTERS, DEFAULT_PRINTER, NOZZLES, printerLabel, printerBed, printerKeyFromLabel, fitsBed,
} from '../web/src/domain/manufacturing/printers.js';
import { encodeSTL, writeSTL, trianglesFromGeometry } from '../web/src/domain/manufacturing/stl.js';
import { geometryFrom } from '../web/src/domain/model/geometry.js';
import { loadApp } from './_helpers.js';

test('printers: presets, labels, beds and fitsBed', () => {
  assert.equal(DEFAULT_PRINTER, 'a1mini');
  assert.deepEqual(NOZZLES, [0.2, 0.4, 0.6]);
  assert.deepEqual(Object.keys(PRINTERS), ['a1mini', 'a1', 'ender3', 'k1', 'mk4', 'custom']);
  assert.deepEqual(PRINTERS.a1mini, ['A1 mini', 180, 180, 180]);
  assert.equal(printerLabel('a1'), 'A1 / P1S / X1C');
  assert.equal(printerLabel('unknown'), 'A1 mini');
  assert.deepEqual(printerBed('mk4'), [250, 210, 220]);
  assert.deepEqual(printerBed('unknown'), [180, 180, 180]);
  assert.equal(printerKeyFromLabel('Ender-3 系列'), 'ender3');
  assert.equal(printerKeyFromLabel('Prusa MK4'), 'mk4');
  assert.equal(printerKeyFromLabel('nope'), null);

  assert.equal(fitsBed([100, 100, 100], [180, 180, 180]), true);
  assert.equal(fitsBed([181, 100, 100], [180, 180, 180]), false);
  assert.equal(fitsBed([180, 180, 180], [180, 180, 180]), true);
  // dims and bed are sorted largest-first before comparing
  assert.equal(fitsBed([50, 180, 100], [180, 180, 180]), true);
  assert.equal(fitsBed([50, 190, 100], [180, 180, 180]), false);
  assert.equal(fitsBed([100, 210, 250], [250, 210, 220]), true);
  assert.equal(fitsBed([260, 100, 100], [250, 210, 220]), false);
  assert.equal(fitsBed([100, 200, 240], [250, 210, 220]), true);
  // input arrays are not mutated
  const dims = [50, 180, 100], bed = [100, 180, 180];
  fitsBed(dims, bed);
  assert.deepEqual(dims, [50, 180, 100]);
  assert.deepEqual(bed, [100, 180, 180]);
});

test('stl: encodeSTL / writeSTL / trianglesFromGeometry', async () => {
  const tris = new Float64Array([
    0, 0, 0, 1, 0, 0, 0, 1, 0,
    1, 0, 0, 1, 1, 0, 0, 1, 0,
  ]);
  const bytes = encodeSTL(tris, 2);
  assert.ok(bytes instanceof Uint8Array);
  assert.equal(bytes.length, 84 + 2 * 50);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(dv.getUint32(80, true), 2);
  // header is zero-filled
  for (let i = 0; i < 80; i++) assert.equal(bytes[i], 0);
  // first triangle normal (0,0,1) and scaled vertices
  assert.ok(Math.abs(dv.getFloat32(84, true)) < 1e-6);
  assert.ok(Math.abs(dv.getFloat32(88, true)) < 1e-6);
  assert.ok(Math.abs(dv.getFloat32(92, true) - 1) < 1e-6);
  assert.equal(dv.getFloat32(96, true), 0);
  assert.equal(dv.getFloat32(100, true), 0);
  assert.equal(dv.getFloat32(104, true), 0);
  assert.equal(dv.getFloat32(108, true), 2);
  assert.equal(dv.getFloat32(112, true), 0);
  assert.equal(dv.getFloat32(116, true), 0);
  assert.equal(dv.getFloat32(120, true), 0);
  assert.equal(dv.getFloat32(124, true), 2);
  assert.equal(dv.getFloat32(128, true), 0);
  assert.equal(dv.getFloat32(132, true), 0);
  assert.equal(dv.getUint16(84 + 48, true), 0);
  // second triangle normal (0,0,1) with positive orientation
  assert.ok(Math.abs(dv.getFloat32(134 + 8, true) - 1) < 1e-6); // second triangle normal z
  // writeSTL returns a Blob with the exact bytes
  const blob = writeSTL(tris, 2);
  assert.equal(blob.type, 'model/stl');
  assert.equal(blob.size, bytes.length);
  const ab = new Uint8Array(await blob.arrayBuffer());
  assert.deepEqual(Array.from(ab.subarray(0, 16)), Array.from(bytes.subarray(0, 16)));
  // trianglesFromGeometry round-trips an indexed geometry (identity bbox -> same vertices)
  const geo = geometryFrom(new Uint16Array([0, 0, 0, 65535, 0, 0, 0, 65535, 0]), [[0, 0, 0], [1, 1, 0]], new Uint32Array([0, 1, 2]));
  assert.equal(geo.index.count, 3);
  const out = trianglesFromGeometry(geo);
  assert.ok(out instanceof Float64Array);
  assert.equal(out.length, 9);
  assert.deepEqual(Array.from(out), [0, 0, 0, 1, 0, 0, 0, 1, 0]);

  // runtime geometry export produces the expected triangle count
  const app = await loadApp('single');
  const ligTris = trianglesFromGeometry(app.runtime.ligands[0].geo);
  assert.equal(ligTris.length / 9, 4902);
  const recTris = trianglesFromGeometry(app.runtime.receptor.geo);
  assert.equal(recTris.length / 9, 148316);
});

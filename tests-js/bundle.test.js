import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../web/src/app/app.js';
import { decodeBundle } from '../web/src/domain/model/bundle.js';
import {
  ROOT, readFixture, makeAsm2Fixture, buildBundle, buildAsm2, DTYPE,
} from './_helpers.js';

test('decodeBundle: ASM1 fixture names, sections, bbox, ligands, presets, extra', async () => {
  const input = readFixture('single');
  const { model, sections } = await decodeBundle(input);
  assert.equal(model.format, 'asm1');
  assert.equal(model.units, 'angstrom');
  assert.equal(model.receptor.name, '6W63');
  assert.equal(model.receptor.pos, 'rec_pos');
  assert.equal(model.receptor.idx, 'rec_idx');
  assert.equal(model.receptor.nVerts, 74153);
  assert.equal(model.receptor.nTris, 148316);
  assert.deepEqual(model.receptor.bbox, [[-20.077473, -28.693243, -16.175705], [55.790108, 25.848179, 29.303459]]);
  assert.deepEqual(model.receptor.size, [75.867581, 54.541422, 45.479164]);
  assert.equal(model.receptor.volume, 39709.987895169026);
  assert.equal(model.receptor.area, 12393.344717515582);
  assert.deepEqual(model.receptor.sdf, {
    origin: model.receptor.sdf.origin, h: 0.5, dims: model.receptor.sdf.dims, range: 8.0, section: 'rec_sdf',
  });
  assert.ok(Array.isArray(model.receptor.sdf.origin) && model.receptor.sdf.origin.length === 3);

  assert.equal(model.ligands.length, 1);
  const lig = model.ligands[0];
  assert.equal(lig.name, 'X77');
  assert.equal(lig.role, '');
  assert.equal(lig.pos, 'lig0_pos');
  assert.equal(lig.idx, 'lig0_idx');
  assert.equal(lig.nVerts, 2453);
  assert.equal(lig.nTris, 4902);
  assert.deepEqual(lig.size, [14.169052512604107, 11.974018833255327, 11.849371913012277]);
  assert.equal(lig.alignment.found, true);
  assert.equal(lig.fit.ligand_min_clearance, -0.6791251995082139);
  assert.equal(lig.sdf.section, 'lig0_sdf');

  assert.ok(model.cavity);
  assert.equal(model.cavity.name, 'cavity');
  assert.equal(model.cavity.pos, 'cav_pos');
  assert.equal(model.cavity.idx, 'cav_idx');
  assert.equal(model.cavity.nVerts, 527);
  assert.equal(model.cavity.nTris, 1050);
  assert.equal(model.cavity.sdf, undefined);

  assert.equal(model.splitPresets.length, 4);
  const p0 = model.splitPresets[0];
  assert.deepEqual(p0.n, [0.7087008050975317, 0.36910920654206164, 0.6012500000000001]);
  assert.equal(p0.d, 14.355157522302346);
  assert.equal(p0.fracA, 0.4595050477077616);
  assert.equal(p0.feasible, true);
  assert.deepEqual(p0.cut, []);
  assert.deepEqual(p0.blocked, []);
  // ASM1 without worst_all falls back to worst (Python schema parity)
  assert.equal(p0.worst, -0.2491157432392277);
  assert.equal(p0.worstAll, p0.worst);
  assert.deepEqual(model.extra, []);

  assert.deepEqual(Object.keys(sections).sort(), ['cav_idx', 'cav_pos', 'lig0_idx', 'lig0_pos', 'lig0_sdf', 'rec_idx', 'rec_pos', 'rec_sdf']);
  assert.ok(sections.rec_pos instanceof Uint16Array);
  assert.equal(sections.rec_pos.length, 74153 * 3);
  assert.ok(sections.rec_idx instanceof Uint32Array);
  assert.equal(sections.rec_idx.length, 148316 * 3);
  assert.ok(sections.rec_sdf instanceof Int8Array);
  assert.equal(sections.lig0_pos.length, 2453 * 3);
  const ld = model.ligands[0].sdf.dims;
  assert.equal(sections.lig0_sdf.length, ld[0] * ld[1] * ld[2]);
});

test('decodeBundle: multi-ligand ASM1 fixture normalizes roles and per-ligand metadata', async () => {
  const { model, sections } = await decodeBundle(readFixture('multi'));
  assert.equal(model.ligands.length, 2);
  assert.deepEqual(model.ligands.map((l) => l.name), ['X77', 'SPH']);
  assert.deepEqual(model.ligands.map((l) => l.role), ['配体', '辅因子']);
  assert.deepEqual(model.ligands.map((l) => l.pos), ['lig0_pos', 'lig1_pos']);
  assert.deepEqual(model.ligands.map((l) => l.idx), ['lig0_idx', 'lig1_idx']);
  assert.deepEqual(model.ligands.map((l) => l.sdf.section), ['lig0_sdf', 'lig1_sdf']);
  assert.equal(model.ligands[1].nVerts, 162);
  assert.equal(model.ligands[1].nTris, 320);
  assert.equal(model.ligands[1].fit.ligand_min_clearance, 1.4647806586090624);
  assert.equal(model.ligands[1].alignment.found, true);
  assert.equal(model.cavity, null);
  assert.equal(model.splitPresets.length, 4);
  assert.ok(sections.lig1_pos && sections.lig1_idx && sections.lig1_sdf);
});

test('decodeBundle accepts base64 text, ArrayBuffer and typed views', async () => {
  const input = readFixture('single');
  const expected = await decodeBundle(input);
  const b64 = await decodeBundle(input.toString('base64'));
  assert.equal(b64.model.receptor.nVerts, expected.model.receptor.nVerts);
  assert.equal(b64.model.ligands[0].name, 'X77');
  const ab = input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength);
  const fromAb = await decodeBundle(ab);
  assert.equal(fromAb.model.receptor.nTris, expected.model.receptor.nTris);
  const view = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  const fromView = await decodeBundle(view);
  assert.equal(fromView.model.format, 'asm1');
});

test('decodeBundle: synthetic ASM2 canonical decode (with cavity + gzip)', async () => {
  const { meta, sections } = makeAsm2Fixture({ withCavity: true });
  const bytes = buildBundle({ magic: 'ASM2', meta, sections, gzip: true });
  const { model, sections: out } = await decodeBundle(bytes);
  assert.equal(model.format, 'asm2');
  assert.equal(model.units, 'angstrom');
  assert.equal(model.receptor.name, 'SYNTH');
  assert.equal(model.receptor.pos, 'rec_pos');
  assert.equal(model.receptor.idx, 'rec_idx');
  assert.equal(model.receptor.volume, 2.5);
  assert.equal(model.receptor.area, 7.5);
  assert.deepEqual(model.receptor.edges, { open: 0, nonManifold: 0 });
  assert.equal(model.receptor.sdf.section, 'rec_sdf');
  assert.equal(model.ligands.length, 2);
  assert.equal(model.ligands[0].name, 'LIGA');
  assert.equal(model.ligands[0].role, '药物');
  assert.equal(model.ligands[0].pos, 'lig0_pos');
  assert.equal(model.ligands[0].alignment.found, true);
  assert.equal(model.ligands[0].alignment.rmsd, 0.1);
  assert.deepEqual(model.ligands[0].fit, { ligand_min_clearance: -0.5 });
  assert.equal(model.ligands[1].name, 'LIGB');
  assert.equal(model.ligands[1].pos, 'lig1_pos');
  assert.deepEqual(model.ligands[1].alignment, { found: false });
  assert.equal(model.ligands[1].fit, null);
  assert.equal(model.cavity.name, 'cavity');
  assert.equal(model.cavity.pos, 'cav_pos');
  assert.equal(model.cavity.nVerts, 4);
  assert.equal(model.splitPresets.length, 1);
  const p = model.splitPresets[0];
  assert.deepEqual(p.n, [1, 0, 0]);
  assert.equal(p.d, 1.0);
  assert.equal(p.fracA, 0.6);
  assert.equal(p.worstAll, -0.2);
  assert.deepEqual(p.cut, [0]);
  assert.deepEqual(p.blocked, [1]);
  assert.deepEqual(model.extra, [{ name: 'removed', nVerts: 4 }]);
  assert.ok(out.rec_pos instanceof Uint16Array);
  assert.ok(out.rec_sdf instanceof Int8Array);
  assert.equal(out.rec_pos.length, 12);
  assert.equal(out.rec_idx.length, 12);
  assert.equal(out.lig1_sdf.length, 8);
  assert.equal(out.cav_pos.length, 12);
});

test('decodeBundle: ASM2 uses analysis.extra and rejects incomplete metadata like Python', async () => {
  // analysis.extra is the canonical source; a legacy meta.extra is ignored for ASM2
  const { meta, sections } = makeAsm2Fixture();
  meta.extra = [{ kind: 'meta-extra' }];
  meta.analysis.extra = [{ kind: 'analysis-extra' }];
  const { model } = await decodeBundle(buildBundle({ magic: 'ASM2', meta, sections }));
  assert.deepEqual(model.extra, [{ kind: 'analysis-extra' }]);
  const noAnalysisExtra = makeAsm2Fixture();
  delete noAnalysisExtra.meta.analysis.extra;
  noAnalysisExtra.meta.extra = [{ kind: 'meta-extra' }];
  const decoded = await decodeBundle(buildBundle({ magic: 'ASM2', meta: noAnalysisExtra.meta, sections: noAnalysisExtra.sections }));
  assert.deepEqual(decoded.model.extra, []);

  // omitted geometry keys / alignments / fits are rejected (previously lenient defaults)
  const reject = (input, re) => assert.rejects(() => decodeBundle(input), (err) => {
    assert.ok(err instanceof Error); assert.match(err.message, re); assert.match(err.message, /[\u4e00-\u9fff]/); return true;
  });
  const withoutVolume = makeAsm2Fixture();
  delete withoutVolume.meta.model.ligands[1].geometry.volume;
  await reject(buildBundle({ magic: 'ASM2', meta: withoutVolume.meta, sections: withoutVolume.sections }), /几何缺少必需字段 volume/);
  const withoutAlignments = makeAsm2Fixture();
  delete withoutAlignments.meta.analysis.alignments;
  await reject(buildBundle({ magic: 'ASM2', meta: withoutAlignments.meta, sections: withoutAlignments.sections }), /analysis.alignments 数量必须与配体一致/);
  const withoutFits = makeAsm2Fixture();
  delete withoutFits.meta.analysis.fits;
  await reject(buildBundle({ magic: 'ASM2', meta: withoutFits.meta, sections: withoutFits.sections }), /analysis.fits 数量必须与配体一致/);
});

test('decodeBundle: throws Chinese errors for malformed input and validation failures', async () => {
  const reject = (input, re) => assert.rejects(() => decodeBundle(input), (err) => {
    assert.ok(err instanceof Error);
    assert.match(err.message, re);
    assert.match(err.message, /[\u4e00-\u9fff]/);
    return true;
  });
  await reject(new Uint8Array(0), /没有嵌入模型数据/);
  await reject('not**base64', /base64/);
  await reject(new Uint8Array([1, 2, 3]), /文件太短/);
  await reject(new Uint8Array([0x58, 0x58, 0x58, 0x58, 0, 0, 0, 0]), /缺少 ASM1\/ASM2 标记/);

  const base = makeAsm2Fixture();
  const good = buildBundle({ magic: 'ASM2', meta: base.meta, sections: base.sections });
  // invalid gzip stream
  await reject(new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 1, 2, 3, 4]), /无法解压/);
  // metadata length invalid
  const badLen = new Uint8Array(good);
  new DataView(badLen.buffer).setUint32(4, 0xffff, true);
  await reject(badLen, /元数据长度无效/);
  // metadata JSON unparsable
  const badJson = new Uint8Array(8 + 8);
  badJson.set([0x41, 0x53, 0x4d, 0x32], 0);
  new DataView(badJson.buffer).setUint32(4, 8, true);
  badJson.set(new TextEncoder().encode('{broken}'), 8);
  await reject(badJson, /元数据无法解析/);
  const nullJson = new Uint8Array(8 + 8);
  nullJson.set([0x41, 0x53, 0x4d, 0x32], 0);
  new DataView(nullJson.buffer).setUint32(4, 8, true);
  nullJson.set(new TextEncoder().encode('null    '), 8);
  await reject(nullJson, /元数据无法解析/);
  // missing sections table
  await reject(buildBundle({ magic: 'ASM2', meta: base.meta, sections: base.sections, attachSections: false }), /缺少数据段表/);

  // meta format/version/units checks
  await reject(buildBundle({ magic: 'ASM2', meta: { ...base.meta, format: 'asm1' }, sections: base.sections }), /格式标记不是 asm2/);
  await reject(buildAsm2({ version: 3 }), /不支持的模型数据版本/);
  await reject(buildAsm2({ units: 'mm' }), /单位不受支持/);
  await reject(buildBundle({ magic: 'ASM2', meta: { ...base.meta, model: null }, sections: base.sections }), /缺少模型描述/);
  await reject(buildAsm2({ model: { receptor: { name: 'X' } } }), /缺少受体几何/);
  await reject(buildAsm2({ analysis: { sdf: { receptor: null, ligands: base.meta.analysis.sdf.ligands } } }), /缺少受体距离场/);
  await reject(buildAsm2({ model: { ligands: [] } }), /缺少配体几何/);
  await reject(buildAsm2({ analysis: { sdf: { receptor: base.meta.analysis.sdf.receptor, ligands: [] } }, model: { ligands: [{ name: 'L', geometry: { pos: 'lig0_pos', idx: 'lig0_idx', bbox: [[0, 0, 0], [1, 1, 1]] } }] } }), /缺少配体 1距离场/);

  // invalid descriptor dtype / out-of-range / misaligned section
  const rawWithDescriptor = (descriptorOverride) => {
    const { meta, sections } = makeAsm2Fixture();
    const bytes = buildBundle({ magic: 'ASM2', meta, sections });
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const jsonLen = dv.getUint32(4, true);
    const metaObj = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + jsonLen)));
    descriptorOverride(metaObj.sections);
    const json = Buffer.from(JSON.stringify(metaObj), 'utf8');
    const padLen = (8 - (json.length % 8)) % 8;
    const metaPadded = Buffer.concat([json, Buffer.alloc(padLen, 0x20)]);
    const out = new Uint8Array(8 + metaPadded.length + (bytes.length - (8 + jsonLen)));
    const header = Buffer.alloc(8);
    header.write('ASM2', 0, 'latin1');
    header.writeUInt32LE(metaPadded.length, 4);
    out.set(header, 0);
    out.set(metaPadded, 8);
    out.set(bytes.subarray(8 + jsonLen), 8 + metaPadded.length);
    return out;
  };
  await reject(rawWithDescriptor((secs) => { secs[0].dtype = 'float64'; }), /不支持的数据类型/);
  await reject(rawWithDescriptor((secs) => { secs[0].offset = 999999; }), /越界/);
  await reject(rawWithDescriptor((secs) => { secs[0].offset += 1; }), /未对齐/);
  await reject(rawWithDescriptor((secs) => { secs[0] = { name: 5 }; }), /数据段描述无效/);
});

test('decodeBundle: ASM2 structural validation matches the Python schema', async () => {
  const reject = (input, re) => assert.rejects(() => decodeBundle(input), (err) => {
    assert.ok(err instanceof Error);
    assert.match(err.message, re);
    assert.match(err.message, /[\u4e00-\u9fff]/);
    return true;
  });
  const mutated = (mutator) => {
    const { meta, sections } = makeAsm2Fixture();
    mutator(meta, sections);
    return buildBundle({ magic: 'ASM2', meta, sections });
  };
  const sec = (sections, name) => sections.find((s) => s.name === name);

  // geometry counts vs section lengths
  await reject(mutated((meta) => { meta.model.receptor.geometry.nVerts = 5; }), /顶点数据长度与 nVerts 不一致/);
  await reject(mutated((meta) => { meta.model.receptor.geometry.nVerts = 2.5; }), /顶点数量 nVerts 无效/);
  await reject(mutated((meta) => { meta.model.receptor.geometry.nVerts = -1; }), /顶点数量 nVerts 无效/);
  await reject(mutated((meta) => { meta.model.receptor.geometry.nTris = 5; }), /索引数据长度与 nTris 不一致/);
  await reject(mutated((meta) => { meta.model.receptor.geometry.nTris = 1.5; }), /三角数量 nTris 无效/);
  await reject(mutated((meta, sections) => { sec(sections, 'rec_pos').data = new Uint16Array([0, 0, 0, 1, 2]); }), /顶点数据长度无效/);
  await reject(mutated((meta, sections) => {
    delete meta.model.receptor.geometry.nTris;
    sec(sections, 'rec_idx').data = new Uint32Array([0, 1, 2, 0, 1]);
  }), /索引数据长度无效/);
  // triangle index out of range
  await reject(mutated((meta, sections) => {
    sec(sections, 'rec_idx').data = new Uint32Array([0, 1, 2, 0, 1, 3, 0, 2, 4, 1, 2, 3]);
  }), /三角索引越界/);
  await reject(mutated((meta, sections) => {
    sec(sections, 'lig0_idx').data = new Uint32Array([0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 9]);
  }), /三角索引越界/);

  // bbox shape
  await reject(mutated((meta) => { meta.model.receptor.geometry.bbox = [[0, 0, 0], [2, 2]]; }), /包围盒\(bbox\)无效/);
  await reject(mutated((meta) => { meta.model.receptor.geometry.bbox = [[0, 0, 0]]; }), /包围盒\(bbox\)无效/);
  await reject(mutated((meta) => { meta.model.receptor.geometry.bbox = [[0, 0, 0], [2, 2, null]]; }), /包围盒\(bbox\)无效/);

  // SDF descriptor and data validation
  await reject(mutated((meta, sections) => { sec(sections, 'rec_sdf').data = new Int8Array(4); }), /距离场数据长度与 dims 不一致/);
  await reject(mutated((meta, sections) => { sec(sections, 'lig0_sdf').data = new Int8Array(9); }), /距离场数据长度与 dims 不一致/);
  await reject(mutated((meta) => { meta.analysis.sdf.receptor.origin = [0, 0]; }), /origin 无效/);
  await reject(mutated((meta) => { meta.analysis.sdf.receptor.origin = [0, 0, 'x']; }), /origin 无效/);
  await reject(mutated((meta) => { meta.analysis.sdf.receptor.h = 0; }), /h 无效/);
  await reject(mutated((meta) => { meta.analysis.sdf.receptor.h = -0.5; }), /h 无效/);
  await reject(mutated((meta) => { meta.analysis.sdf.receptor.h = '0.5'; }), /h 无效/);
  await reject(mutated((meta) => { meta.analysis.sdf.receptor.dims = [2, 2, 0]; }), /dims 无效/);
  await reject(mutated((meta) => { meta.analysis.sdf.receptor.dims = [2, 2, 2.5]; }), /dims 无效/);
  await reject(mutated((meta) => { meta.analysis.sdf.receptor.dims = [2, 2]; }), /dims 无效/);
  await reject(mutated((meta) => { meta.analysis.sdf.receptor.range = 0; }), /range 无效/);
  await reject(mutated((meta) => { meta.analysis.sdf.receptor.range = -8; }), /range 无效/);
  await reject(mutated((meta) => { meta.analysis.sdf.ligands[0].section = ''; }), /缺少配体 1距离场/);

  // the unmodified fixture still decodes
  const good = await decodeBundle(mutated(() => {}));
  assert.equal(good.model.receptor.nVerts, 4);
  assert.equal(good.model.ligands.length, 2);
});

test('decodeBundle: real tiny ASM2 fixture written by Python asmfit decodes identically', async () => {
  const file = path.join(ROOT, 'tests-js', 'fixtures', 'tiny-asm2.blob');
  const bytes = fs.readFileSync(file);
  const { model, sections } = await decodeBundle(bytes);
  assert.equal(model.format, 'asm2');
  assert.equal(model.units, 'angstrom');
  assert.equal(model.receptor.name, 'TINYREC');
  assert.equal(model.receptor.pos, 'rec_pos');
  assert.equal(model.receptor.idx, 'rec_idx');
  assert.deepEqual(model.receptor.bbox, [[0, 0, 0], [4, 4, 4]]);
  assert.equal(model.receptor.nVerts, 4);
  assert.equal(model.receptor.nTris, 4);
  assert.deepEqual(model.receptor.size, [4, 4, 4]);
  assert.deepEqual(model.receptor.centroid, [1, 1, 1]);
  assert.equal(model.receptor.volume, 2.5);
  assert.equal(model.receptor.area, 7.5);
  assert.deepEqual(model.receptor.edges, { open: 0, nonManifold: 0 });
  assert.deepEqual(model.receptor.sdf, { origin: [0, 0, 0], h: 1, dims: [2, 2, 2], range: 8, section: 'rec_sdf' });
  assert.equal(model.cavity, null);
  assert.equal(model.ligands.length, 1);
  const lig = model.ligands[0];
  assert.equal(lig.name, 'TINYLIG');
  assert.equal(lig.role, '药物');
  assert.equal(lig.pos, 'lig0_pos');
  assert.equal(lig.idx, 'lig0_idx');
  assert.deepEqual(lig.bbox, [[1, 1, 1], [3, 3, 3]]);
  assert.equal(lig.nVerts, 4);
  assert.equal(lig.nTris, 4);
  assert.deepEqual(lig.size, [2, 2, 2]);
  assert.deepEqual(lig.centroid, [2, 2, 2]);
  assert.equal(lig.volume, 0.5);
  assert.equal(lig.area, 2);
  assert.deepEqual(lig.alignment, { found: false, R: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0], rmsd: 0, rotation_deg: 0 });
  assert.deepEqual(lig.fit, { ligand_min_clearance: -0.25, target_clearance: 0.2 });
  assert.deepEqual(lig.sdf, { origin: [1, 1, 1], h: 0.5, dims: [2, 2, 2], range: 4, section: 'lig0_sdf' });
  assert.deepEqual(model.splitPresets, [
    { n: [1, 0, 0], d: 2, worst: -0.25, fracA: 0.5, feasible: true, cut: [], blocked: [], worstAll: -0.25 },
  ]);
  assert.deepEqual(model.extra, [{ name: 'removed', nVerts: 4 }]);

  // canonical section names and Python-written binary values
  assert.deepEqual(Object.keys(sections).sort(), ['lig0_idx', 'lig0_pos', 'lig0_sdf', 'rec_idx', 'rec_pos', 'rec_sdf']);
  assert.deepEqual(Array.from(sections.rec_pos), [0, 0, 0, 65535, 0, 0, 0, 65535, 0, 0, 0, 65535]);
  assert.deepEqual(Array.from(sections.lig0_pos), [100, 200, 300, 65535, 200, 300, 100, 65535, 300, 100, 200, 65535]);
  assert.deepEqual(Array.from(sections.rec_idx), [0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3]);
  assert.deepEqual(Array.from(sections.lig0_idx), [0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3]);
  assert.deepEqual(Array.from(sections.rec_sdf), [-100, -50, -20, 10, 0, 30, 60, 100]);
  assert.deepEqual(Array.from(sections.lig0_sdf), [-90, -40, -10, 20, 10, 40, 70, 110]);
  assert.ok(sections.rec_pos instanceof Uint16Array);
  assert.ok(sections.rec_idx instanceof Uint32Array);
  assert.ok(sections.rec_sdf instanceof Int8Array);

  // the Python-written bundle also loads through the app/runtime layer
  const app = createApp();
  await app.actions.loadBundle(bytes);
  assert.equal(app.ready, true);
  assert.equal(app.model.format, 'asm2');
  assert.equal(app.runtime.receptor.name, 'TINYREC');
  assert.equal(app.runtime.ligands.length, 1);
  assert.equal(app.runtime.ligands[0].n, 4);
});

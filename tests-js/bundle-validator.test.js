import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeBundle } from '../web/src/domain/model/bundle.js';
import { makeAsm2Fixture, buildBundle } from './_helpers.js';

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
// Re-encode a bundle with mutated section descriptors (same binary payload), used for container-level validation.
const rawWithDescriptors = (descriptorMutator) => {
  const { meta, sections } = makeAsm2Fixture();
  const bytes = buildBundle({ magic: 'ASM2', meta, sections });
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLen = dv.getUint32(4, true);
  const metaObj = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + jsonLen)));
  descriptorMutator(metaObj.sections, metaObj);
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

test('bundle parity: container, magic/format and section descriptor validation', async () => {
  // magic and meta.format must agree and format must be known
  const { meta, sections } = makeAsm2Fixture();
  await reject(buildBundle({ magic: 'ASM1', meta, sections }), /格式标记不是 asm1/);
  await reject(buildBundle({ magic: 'ASM2', meta: { ...meta, format: 'asm1' }, sections }), /格式标记不是 asm2/);
  await reject(buildBundle({ magic: 'ASM2', meta: { ...meta, format: 'what' }, sections }), /格式标记无效/);
  // meta.analysis is required on ASM2
  await reject(mutated((m) => { delete m.analysis; }), /缺少分析数据/);
  // ASM2 version must be exactly the number 2
  for (const version of [undefined, null, 1, 3, 2.5, '2', true]) {
    const m2 = JSON.parse(JSON.stringify(meta));
    if (version === undefined) delete m2.version; else m2.version = version;
    await reject(buildBundle({ magic: 'ASM2', meta: m2, sections }), /不支持的模型数据版本/);
  }
  // descriptor must be a plain object with a unique non-empty string name
  await reject(rawWithDescriptors((secs) => { secs[0] = null; }), /数据段描述无效（第 0 项不是对象）/);
  await reject(rawWithDescriptors((secs) => { secs[0] = []; }), /数据段描述无效（第 0 项不是对象）/);
  await reject(rawWithDescriptors((secs) => { delete secs[0].name; }), /name 名称缺失或无效/);
  await reject(rawWithDescriptors((secs) => { secs[0].name = ''; }), /name 名称缺失或无效/);
  await reject(rawWithDescriptors((secs) => { secs.push({ ...secs[0] }); }), /数据段名称重复/);
  // dtype must be supported
  await reject(rawWithDescriptors((secs) => { secs[0].dtype = 'float32'; }), /不支持的数据类型/);
  await reject(rawWithDescriptors((secs) => { secs[0].dtype = 'uint8'; }), /不支持的数据类型/);
  // shape must be an array of non-negative integers
  await reject(rawWithDescriptors((secs) => { delete secs[0].shape; }), /shape 无效/);
  await reject(rawWithDescriptors((secs) => { secs[0].shape = [4, 2.5]; }), /shape 无效/);
  await reject(rawWithDescriptors((secs) => { secs[0].shape = [4, -1]; }), /shape 无效/);
  await reject(rawWithDescriptors((secs) => { secs[0].shape = '4x3'; }), /shape 无效/);
  // offset/length must be non-negative integers, aligned to 8 bytes, in bounds and match shape*dtype
  await reject(rawWithDescriptors((secs) => { secs[0].offset = -8; }), /offset 无效/);
  await reject(rawWithDescriptors((secs) => { secs[0].offset = 1.5; }), /offset 无效/);
  await reject(rawWithDescriptors((secs) => { secs[0].offset = '0'; }), /offset 无效/);
  await reject(rawWithDescriptors((secs) => { secs[0].offset = 4; }), /未对齐/);
  await reject(rawWithDescriptors((secs) => { secs[0].length = -2; }), /length 无效/);
  await reject(rawWithDescriptors((secs) => { secs[0].length = 1.5; }), /length 无效/);
  await reject(rawWithDescriptors((secs) => { secs[0].length -= 2; }), /长度 length 22 与 shape\/dtype 不一致/);
  await reject(rawWithDescriptors((secs) => { secs[0].offset = 99999; }), /越界/);
});

test('bundle parity: geometry metadata, dtypes, shapes, index range and SDF checks', async () => {
  // required geometry keys (formerly lenient defaults)
  await reject(mutated((m) => { delete m.model.receptor.geometry.volume; }), /几何缺少必需字段 volume/);
  await reject(mutated((m) => { delete m.model.receptor.geometry.size; }), /几何缺少必需字段 size/);
  await reject(mutated((m) => { delete m.model.receptor.geometry.centroid; }), /几何缺少必需字段 centroid/);
  await reject(mutated((m) => { delete m.model.receptor.geometry.area; }), /几何缺少必需字段 area/);
  await reject(mutated((m) => { delete m.model.receptor.geometry.nVerts; }), /几何缺少 nVerts/);
  await reject(mutated((m) => { delete m.model.receptor.geometry.nTris; }), /几何缺少 nTris/);
  await reject(mutated((m) => { delete m.model.ligands[1].geometry.edges; }), /几何缺少必需字段 edges/);
  // missing geometry objects
  await reject(mutated((m) => { m.model.receptor = null; }), /缺少受体几何/);
  await reject(mutated((m) => { delete m.model.receptor.geometry; }), /缺少受体几何/);
  await reject(mutated((m) => { m.model.ligands[0].geometry = null; }), /缺少配体 1几何/);
  await reject(mutated((m) => { m.model.cavity = { name: 'cavity' }; }), /缺少空腔几何/);
  // geometry value/type validation
  await reject(mutated((m) => { m.model.receptor.geometry.edges = null; }), /edges 无效（必须为对象）/);
  await reject(mutated((m) => { m.model.receptor.geometry.edges = { open: -1, nonManifold: 0 }; }), /edges\.open 无效/);
  await reject(mutated((m) => { m.model.receptor.geometry.edges = { open: 0, nonManifold: 1.5 }; }), /edges\.nonManifold 无效/);
  await reject(mutated((m) => { m.model.receptor.geometry.size = [1, 2]; }), /size 无效/);
  await reject(mutated((m) => { m.model.receptor.geometry.centroid = ['x', 0, 0]; }), /centroid 无效/);
  await reject(mutated((m) => { m.model.receptor.geometry.volume = 'big'; }), /volume 无效/);
  await reject(mutated((m) => { m.model.receptor.geometry.area = 'wide'; }), /area 无效/);
  await reject(mutated((m) => { m.model.receptor.geometry.edges = { boundary: 1, nonmanifold: 2 }; m.model.receptor.geometry.edges = { open: 0, nonManifold: 'x' }; }), /edges\.nonManifold 无效/);
  // names/roles must be strings when present
  await reject(mutated((m) => { m.model.receptor.name = 5; }), /受体名称 必须为字符串/);
  await reject(mutated((m) => { m.model.ligands[0].name = 5; }), /配体 1名称 必须为字符串/);
  await reject(mutated((m) => { m.model.ligands[0].role = 5; }), /配体 1角色 必须为字符串/);
  // role-specific section dtypes: pos uint16, idx uint32, sdf int8
  await reject(mutated((m, s) => {
    const x = sec(s, 'rec_pos'); x.dtype = 'uint32'; x.data = new Uint32Array([0, 0, 0, 65535, 0, 0, 0, 65535, 0, 0, 0, 65535]);
  }), /数据类型 dtype 必须为 uint16/);
  await reject(mutated((m, s) => {
    const x = sec(s, 'rec_idx'); x.dtype = 'uint16'; x.data = new Uint16Array([0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3]);
  }), /数据类型 dtype 必须为 uint32/);
  await reject(mutated((m, s) => {
    const x = sec(s, 'rec_sdf'); x.dtype = 'uint16'; x.data = new Uint16Array([0, 1, 2, 3, 4, 5, 6, 7]);
  }), /数据类型 dtype 必须为 int8/);
  await reject(mutated((m, s) => {
    const x = sec(s, 'lig0_idx'); x.dtype = 'uint16'; x.data = new Uint16Array([0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3]);
  }), /数据类型 dtype 必须为 uint32/);
  // descriptor shape must be [nVerts,3] / [nTris,3] and match section lengths
  await reject(mutated((m, s) => {
    const x = sec(s, 'rec_pos'); x.shape = [6, 2]; x.data = new Uint16Array(12);
  }), /shape 与 nVerts 不一致/);
  await reject(mutated((m, s) => {
    const x = sec(s, 'rec_idx'); x.shape = [6, 2]; x.data = new Uint32Array(12);
  }), /shape 与 nTris 不一致/);
  await reject(mutated((m) => { m.model.receptor.geometry.nVerts = 5; }), /顶点数据长度与 nVerts 不一致/);
  await reject(mutated((m) => { m.model.receptor.geometry.nTris = 5; }), /索引数据长度与 nTris 不一致/);
  await reject(mutated((m) => { m.model.receptor.geometry.nVerts = -1; }), /顶点数量 nVerts 无效/);
  await reject(mutated((m) => { m.model.receptor.geometry.nTris = 2.5; }), /三角数量 nTris 无效/);
  await reject(mutated((m, s) => {
    sec(s, 'rec_idx').data = new Uint32Array([0, 1, 2, 0, 1, 3, 0, 2, 4, 1, 2, 3]);
  }), /三角索引越界/);
  // SDF section length must equal dims product (even if the descriptor itself is consistent)
  await reject(mutated((m) => { m.analysis.sdf.receptor.dims = [2, 2, 3]; }), /距离场数据长度与 dims 不一致/);
  await reject(mutated((m) => { m.analysis.sdf.ligands[0].dims = [2, 1, 5]; }), /距离场数据长度与 dims 不一致/);
});

test('bundle parity: canonical section names, analysis keys and per-ligand alignments/fits', async () => {
  // canonical ASM2 geometry/SDF section names are enforced
  await reject(mutated((m) => { m.model.receptor.geometry.pos = 'r_pos'; }), /数据段名称无效/);
  await reject(mutated((m) => { m.model.receptor.geometry.idx = 'r_idx'; }), /数据段名称无效/);
  await reject(mutated((m) => { m.model.ligands[0].geometry.pos = 'lig_pos'; }), /数据段名称无效/);
  await reject(mutated((m) => { m.model.ligands[1].geometry.idx = 'lig_idx'; }), /数据段名称无效/);
  await reject(mutated((m) => { m.model.cavity = { name: 'c', geometry: { ...m.model.receptor.geometry, pos: 'cav_pos_wrong', idx: 'cav_idx' } }; }), /缺少空腔几何|数据段名称无效/);
  await reject(mutated((m) => { m.analysis.sdf.receptor.section = 'rc_sdf'; }), /section 必须为 "rec_sdf"/);
  await reject(mutated((m) => { m.analysis.sdf.ligands[0].section = 'lig_sdf'; }), /距离场 section 必须为/);
  await reject(mutated((m) => { m.analysis.sdf.ligands[0].section = ''; }), /缺少配体 1距离场/);
  // analysis.sdf and its receptor/ligand entries are required
  await reject(mutated((m) => { delete m.analysis.sdf; }), /缺少距离场分析数据/);
  await reject(mutated((m) => { delete m.analysis.sdf.receptor; }), /缺少受体距离场/);
  await reject(mutated((m) => { m.analysis.sdf.ligands.pop(); }), /缺少配体 2距离场（analysis.sdf.ligands 数量必须与配体一致）/);
  await reject(mutated((m) => { m.analysis.sdf.ligands = []; }), /缺少配体 1距离场/);
  // one alignment and fit entry per ligand
  await reject(mutated((m) => { delete m.analysis.alignments; }), /analysis.alignments 数量必须与配体一致/);
  await reject(mutated((m) => { m.analysis.alignments = [m.analysis.alignments[0]]; }), /analysis.alignments 数量必须与配体一致/);
  await reject(mutated((m) => { delete m.analysis.fits; }), /analysis.fits 数量必须与配体一致/);
  await reject(mutated((m) => { m.analysis.fits = []; }), /analysis.fits 数量必须与配体一致/);
  await reject(mutated((m) => { m.analysis.alignments[0] = 'x'; }), /alignment 对齐信息必须为对象/);
  await reject(mutated((m) => { m.analysis.fits[0] = 'x'; }), /fit 拟合信息必须为对象或 null/);
  // a null fit entry is allowed and preserved as null
  const nullFit = mutated((m) => { m.analysis.fits[0] = null; });
  const decoded = await decodeBundle(nullFit);
  assert.equal(decoded.model.ligands[0].fit, null);
  // empty alignment object gets found:false
  const emptyAlign = mutated((m) => { m.analysis.alignments[0] = {}; });
  const dec2 = await decodeBundle(emptyAlign);
  assert.deepEqual(dec2.model.ligands[0].alignment, { found: false });
});

test('bundle parity: split presets, extra and worst_all/worstAll normalization', async () => {
  await reject(mutated((m) => { m.analysis.split_presets = 'nope'; }), /analysis.split_presets 必须为列表/);
  await reject(mutated((m) => { m.analysis.split_presets = [null]; }), /analysis.split_presets\[0\] 必须为对象/);
  await reject(mutated((m) => { m.analysis.split_presets = [{}]; }), /缺少必需字段 n/);
  await reject(mutated((m) => { delete m.analysis.split_presets[0].worst; }), /缺少必需字段 worst/);
  await reject(mutated((m) => { delete m.analysis.split_presets[0].feasible; }), /缺少必需字段 feasible/);
  await reject(mutated((m) => { m.analysis.split_presets[0].feasible = 'yes'; }), /feasible 必须为布尔值/);
  await reject(mutated((m) => { m.analysis.split_presets[0].cut = 'x'; }), /cut 必须为列表/);
  await reject(mutated((m) => { m.analysis.split_presets[0].cut = [1.5]; }), /必须为配体索引整数/);
  await reject(mutated((m) => { m.analysis.split_presets[0].blocked = [true]; }), /必须为配体索引整数/);
  await reject(mutated((m) => { m.analysis.split_presets[0].n = [1, 0]; }), /n 必须为 3 个有限数值/);
  await reject(mutated((m) => { m.analysis.split_presets[0].d = 'x'; }), /d 必须为有限数值/);
  await reject(mutated((m) => { m.analysis.split_presets[0].worst = 'x'; }), /worst 必须为有限数值/);
  await reject(mutated((m) => { m.analysis.split_presets[0].fracA = null; }), /fracA 必须为有限数值/);
  await reject(mutated((m) => { m.analysis.split_presets[0].worst_all = 'x'; }), /worst_all 必须为有限数值/);
  await reject(mutated((m) => { m.analysis.extra = 'x'; }), /analysis.extra 必须为列表/);
  await reject(mutated((m) => { m.analysis.extra = [1]; }), /analysis.extra\[0\] 必须为对象/);

  const bytes = mutated((m) => {
    m.analysis.split_presets = [
      { n: [1, 0, 0], d: 1, worst: -0.2, fracA: 0.5, feasible: true, cut: [0], blocked: [], worst_all: -0.5 },
      { n: [0, 1, 0], d: 2, worst: -0.3, fracA: 0.6, feasible: false },
      { n: [0, 0, 1], d: 3, worst: -0.4, fracA: 0.7, feasible: true, worstAll: -0.6 },
    ];
  });
  const { model } = await decodeBundle(bytes);
  assert.equal(model.splitPresets.length, 3);
  assert.equal(model.splitPresets[0].worstAll, -0.5);
  assert.equal(model.splitPresets[0].cut[0], 0);
  assert.equal(model.splitPresets[1].worstAll, -0.3); // missing worst_all falls back to worst
  assert.deepEqual(model.splitPresets[1].cut, []);
  assert.equal(model.splitPresets[2].worstAll, -0.6); // camelCase fallback accepted by JS reader
});

test('bundle parity: ASM1 legacy normalization (old keys, fallbacks, edges and worst_all)', async () => {
  const tet = [0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3];
  const geom = { bbox: [[0, 0, 0], [2, 2, 2]], nVerts: 4, nTris: 4, size: [2, 2, 2], centroid: [1, 1, 1], volume: 1.5, area: 3.5 };
  const sections = [
    { name: 'r_pos', dtype: 'uint16', shape: [4, 3], data: new Uint16Array([0, 0, 0, 65535, 0, 0, 0, 65535, 0, 0, 0, 65535]) },
    { name: 'r_idx', dtype: 'uint32', shape: [4, 3], data: new Uint32Array(tet) },
    { name: 's_r', dtype: 'int8', shape: [2, 2, 2], data: new Int8Array([-1, 0, 1, 2, 3, 4, 5, 6]) },
    { name: 'l_pos', dtype: 'uint16', shape: [4, 3], data: new Uint16Array([100, 100, 100, 65535, 100, 100, 100, 65535, 100, 100, 100, 65535]) },
    { name: 'l_idx', dtype: 'uint32', shape: [4, 3], data: new Uint32Array(tet) },
    { name: 's_l', dtype: 'int8', shape: [2, 2, 2], data: new Int8Array([-2, 0, 1, 2, 3, 4, 5, 6]) },
  ];
  const makeLegacy = (extraMeta) => ({
    format: 'asm1', units: 'angstrom',
    receptor: { name: 'LEG', pos: 'r_pos', idx: 'r_idx', ...geom, edges: { boundary: 1, nonmanifold: 2 } },
    ligand: { name: 'LIG', pos: 'l_pos', idx: 'l_idx', ...geom, edges: { boundary: 0, nonmanifold: 0 } },
    sdf: {
      receptor: { origin: [0, 0, 0], h: 1, dims: [2, 2, 2], range: 8, section: 's_r' },
      ligand: { origin: [0, 0, 0], h: 1, dims: [2, 2, 2], range: 8, section: 's_l' },
    },
    split_presets: [
      { n: [1, 0, 0], d: 1, worst: -0.2, fracA: 0.5, feasible: true },
      { n: [0, 1, 0], d: 2, worst: -0.3, fracA: 0.6, feasible: true, worst_all: -0.55 },
    ],
    extra: [{ name: 'dropped' }],
    licorice: { ignored: true },
    ...extraMeta,
  });
  // legacy top-level alignment/fit/ligand fallbacks and custom section names
  const legacy = makeLegacy({
    alignment: { found: true, R: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0], rmsd: 0.25, rotation_deg: 0 },
    fit: { ligand_min_clearance: -0.3 },
  });
  const { model, sections: out } = await decodeBundle(buildBundle({ magic: 'ASM1', meta: legacy, sections }));
  assert.equal(model.format, 'asm1');
  assert.equal(model.receptor.name, 'LEG');
  assert.equal(model.receptor.pos, 'rec_pos');
  assert.equal(model.receptor.idx, 'rec_idx');
  assert.deepEqual(model.receptor.edges, { open: 1, nonManifold: 2 });
  assert.equal(model.receptor.sdf.section, 'rec_sdf');
  assert.equal(model.ligands.length, 1);
  assert.equal(model.ligands[0].name, 'LIG');
  assert.equal(model.ligands[0].role, '');
  assert.equal(model.ligands[0].pos, 'lig0_pos');
  assert.equal(model.ligands[0].idx, 'lig0_idx');
  assert.equal(model.ligands[0].sdf.section, 'lig0_sdf');
  assert.deepEqual(model.ligands[0].edges, { open: 0, nonManifold: 0 });
  assert.deepEqual(model.ligands[0].alignment, { found: true, R: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0], rmsd: 0.25, rotation_deg: 0 });
  assert.deepEqual(model.ligands[0].fit, { ligand_min_clearance: -0.3 });
  assert.equal(model.splitPresets[0].worstAll, -0.2); // worst_all absent -> worst (Python parity)
  assert.equal(model.splitPresets[1].worstAll, -0.55);
  assert.deepEqual(model.extra, [{ name: 'dropped' }]);
  assert.equal(model.cavity, null);
  assert.deepEqual(Object.keys(out).sort(), ['lig0_idx', 'lig0_pos', 'lig0_sdf', 'rec_idx', 'rec_pos', 'rec_sdf']);
  assert.deepEqual(Array.from(out.rec_pos), [0, 0, 0, 65535, 0, 0, 0, 65535, 0, 0, 0, 65535]);
  assert.deepEqual(Array.from(out.lig0_sdf), [-2, 0, 1, 2, 3, 4, 5, 6]);

  // without alignment/fit the default alignment object is used and fit is null
  const bare = makeLegacy({});
  const dec = await decodeBundle(buildBundle({ magic: 'ASM1', meta: bare, sections }));
  assert.deepEqual(dec.model.ligands[0].alignment, {
    found: false, R: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0], rmsd: null, rotation_deg: 0,
  });
  assert.equal(dec.model.ligands[0].fit, null);
});

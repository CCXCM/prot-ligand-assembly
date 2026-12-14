// Model bundle reader for ASM1 and ASM2.
//
// Container: gzip( b'ASM1'|'ASM2' | uint32 LE jsonLen | JSON meta padded with spaces | binary sections ).
// decodeBundle() accepts a base64 string, an ArrayBuffer or a TypedArray view and returns the
// canonical flattened model asset:
//   { model: { format, units, receptor, ligands[], cavity, splitPresets[], extra }, sections }
// where part.pos / part.idx / part.sdf.section are canonical section names in `sections`
// (rec_pos, rec_idx, rec_sdf, lig{k}_pos, lig{k}_idx, lig{k}_sdf, cav_pos, cav_idx).
// ASM1 legacy keys (meta.ligand, meta.sdf.ligand, lig_pos, sdf_lig, licorice) are normalised/ignored.
// Validation mirrors asmfit/bundle/codec.py + asmfit/bundle/schema.py (errors are Chinese).
const MAGIC_ASM1 = 'ASM1';
const MAGIC_ASM2 = 'ASM2';
const SECTION_TYPES = { uint16: Uint16Array, uint32: Uint32Array, int8: Int8Array };
const SECTION_ITEMSIZE = { uint16: 2, uint32: 4, int8: 1 };
const FIT_KEYS = [
  'ligand_min_clearance', 'ligand_p5', 'ligand_median', 'interference_area_frac',
  'tight_area_frac_0.5', 'buried_area_frac_2.0', 'pocket_verts', 'pocket_min_clearance',
  'target_clearance', 'suggest_ligand_scale', 'suggest_pocket_offset',
];
const ALIGNMENT_KEYS = ['found', 'R', 't', 'rmsd', 'rotation_deg'];

function fail(message) { throw new Error(message); }
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function toBytes(input) {
  if (typeof input === 'string') {
    const text = input.trim();
    if (!text) return new Uint8Array(0);
    let bin;
    try { bin = atob(text); } catch (err) { fail('模型数据不是有效的 base64 文本。'); }
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  fail('无法识别的模型数据：需要 base64 字符串、ArrayBuffer 或 Uint8Array。');
}

async function gunzip(bytes) {
  if (typeof DecompressionStream === 'undefined') fail('当前环境不支持解压模型数据（DecompressionStream 不可用）。');
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (err) {
    fail('无法解压模型数据：文件可能已损坏。');
  }
}

function sectionHint(name) {
  if (/_pos$/.test(name)) return '顶点数据长度无效';
  if (/_idx$/.test(name)) return '索引数据长度无效';
  if (/_sdf$/.test(name)) return '距离场数据长度与 dims 不一致';
  return '';
}

function rawSections(raw, jsonLen, meta) {
  if (!Array.isArray(meta.sections)) fail('模型数据不完整：缺少数据段表。');
  const base = 8 + jsonLen, binaryLen = raw.length - base, out = new Map();
  for (let position = 0; position < meta.sections.length; position++) {
    const s = meta.sections[position];
    if (!isPlainObject(s)) fail('模型数据损坏：数据段描述无效（第 ' + position + ' 项不是对象）。');
    const name = s.name;
    if (typeof name !== 'string' || !name) {
      fail('模型数据损坏：数据段描述无效（第 ' + position + ' 项数据段 name 名称缺失或无效）。');
    }
    if (out.has(name)) fail('模型数据损坏：数据段名称重复（duplicate section name）' + name + '。');
    const Ctor = typeof s.dtype === 'string' && has(SECTION_TYPES, s.dtype) ? SECTION_TYPES[s.dtype] : null;
    if (!Ctor) fail('模型数据损坏：数据段 ' + name + ' 不支持的数据类型 ' + s.dtype + '。');
    const dtype = s.dtype, itemsize = SECTION_ITEMSIZE[dtype];
    const shape = s.shape;
    if (!Array.isArray(shape) || !shape.every((d) => Number.isInteger(d) && d >= 0)) {
      fail('模型数据损坏：数据段 ' + name + ' 的 shape 无效。');
    }
    let count = 1;
    for (const dim of shape) count *= dim;
    const offset = s.offset, length = s.length;
    if (!Number.isInteger(offset) || offset < 0) fail('模型数据损坏：数据段 ' + name + ' 的 offset 无效。');
    if (!Number.isInteger(length) || length < 0) fail('模型数据损坏：数据段 ' + name + ' 的 length 无效。');
    if (offset + length > binaryLen) fail('模型数据损坏：数据段 ' + name + ' 越界。');
    if (offset % 8 !== 0) fail('模型数据损坏：数据段 ' + name + ' 的 offset 未对齐（必须 8 字节对齐）。');
    const expected = count * itemsize;
    if (length !== expected) {
      const hint = sectionHint(name);
      fail('模型数据损坏：数据段 ' + name + ' 的长度 length ' + length + ' 与 shape/dtype 不一致（应为 ' + expected + ' 字节）' + (hint ? '（' + hint + '）' : '') + '。');
    }
    const abs = raw.byteOffset + base + offset;
    let data = null;
    if (abs % itemsize === 0) {
      try { data = new Ctor(raw.buffer, abs, count); } catch (err) { data = null; }
    }
    if (!data) {
      const copy = new ArrayBuffer(length);
      new Uint8Array(copy).set(raw.subarray(base + offset, base + offset + length));
      data = new Ctor(copy, 0, count);
    }
    out.set(name, { name, dtype, shape: shape.slice(), offset, length, data });
  }
  return out;
}

function pickSection(rawSec, canonical, candidates, label) {
  const tried = [];
  for (const rawName of candidates) {
    if (typeof rawName !== 'string' || !rawName || tried.includes(rawName)) continue;
    tried.push(rawName);
    if (rawSec.has(rawName)) return { source: rawName, entry: rawSec.get(rawName) };
  }
  fail('模型数据不完整：缺少' + label + '（数据段 ' + canonical + (tried.length ? '，尝试：' + tried.join('/') : '') + '）。');
}

function readName(value, label, fallback = '') {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'string') fail('模型数据损坏：' + label + ' 必须为字符串。');
  return value;
}

function normalizeEdges(edges, label) {
  if (!isPlainObject(edges)) fail('模型数据损坏：' + label + ' edges 无效（必须为对象）。');
  let openValue, nonManifoldValue;
  if (has(edges, 'open') || has(edges, 'nonManifold')) {
    openValue = has(edges, 'open') ? edges.open : 0;
    nonManifoldValue = has(edges, 'nonManifold') ? edges.nonManifold : 0;
  } else {
    openValue = has(edges, 'boundary') ? edges.boundary : 0;
    nonManifoldValue = has(edges, 'nonmanifold') ? edges.nonmanifold : 0;
  }
  if (!Number.isInteger(openValue) || openValue < 0) fail('模型数据损坏：' + label + ' edges.open 无效。');
  if (!Number.isInteger(nonManifoldValue) || nonManifoldValue < 0) fail('模型数据损坏：' + label + ' edges.nonManifold 无效。');
  return { open: openValue, nonManifold: nonManifoldValue };
}

function normalizeAlignment(raw, label) {
  let source = raw;
  if (source === null || source === undefined) source = {};
  if (!isPlainObject(source)) fail('模型数据损坏：' + label + ' alignment 对齐信息必须为对象。');
  const result = {};
  for (const key of ALIGNMENT_KEYS) if (has(source, key)) result[key] = source[key];
  if (!has(result, 'found')) result.found = false;
  for (const [key, value] of Object.entries(source)) if (!has(result, key)) result[key] = value;
  return result;
}

function defaultAlignment() {
  return {
    found: false,
    R: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    t: [0, 0, 0],
    rmsd: null,
    rotation_deg: 0,
  };
}

function normalizeFit(raw, label) {
  if (raw === null || raw === undefined) return null;
  if (!isPlainObject(raw)) fail('模型数据损坏：' + label + ' fit 拟合信息必须为对象或 null。');
  const result = {};
  for (const key of FIT_KEYS) if (has(raw, key)) result[key] = raw[key];
  for (const [key, value] of Object.entries(raw)) if (!has(result, key)) result[key] = value;
  return result;
}

function normalizeSdf(info, sectionName, label) {
  if (!isPlainObject(info)) fail('模型数据损坏：' + label + '距离场描述无效（必须为对象）。');
  if (!Array.isArray(info.origin) || info.origin.length !== 3 || !info.origin.every(isNum)) {
    fail('模型数据损坏：' + label + ' origin 无效。');
  }
  if (!isNum(info.h) || info.h <= 0) fail('模型数据损坏：' + label + ' h 无效。');
  if (!Array.isArray(info.dims) || info.dims.length !== 3 || !info.dims.every((v) => Number.isInteger(v) && v > 0)) {
    fail('模型数据损坏：' + label + ' dims 无效。');
  }
  if (!isNum(info.range) || info.range <= 0) fail('模型数据损坏：' + label + ' range 无效。');
  const result = {
    origin: info.origin.slice(), h: info.h, dims: info.dims.slice(), range: info.range, section: sectionName,
  };
  for (const [key, value] of Object.entries(info)) if (!has(result, key)) result[key] = value;
  return result;
}

function bindSdf(pick, dims, label) {
  const entry = pick.entry;
  if (entry.dtype !== 'int8') {
    fail('模型数据损坏：数据段 ' + pick.source + ' 的数据类型 dtype 必须为 int8，实际为 ' + entry.dtype + '。');
  }
  const expected = dims[0] * dims[1] * dims[2];
  if (entry.data.length !== expected) {
    fail('模型数据损坏：' + label + '距离场数据长度与 dims 不一致（实际 ' + entry.data.length + '，期望 ' + expected + '）。');
  }
  return entry.data;
}

function normalizeGeometry(source, opts) {
  const label = opts.label;
  if (!isPlainObject(source)) fail('模型数据损坏：' + label + '几何必须为对象。');
  for (const key of ['bbox', 'nVerts', 'nTris', 'size', 'centroid', 'volume', 'area', 'edges']) {
    if (!has(source, key)) {
      if (key === 'nVerts') fail('模型数据损坏：' + label + '几何缺少 nVerts（顶点数据长度无效）。');
      if (key === 'nTris') fail('模型数据损坏：' + label + '几何缺少 nTris（索引数据长度无效）。');
      fail('模型数据损坏：' + label + '几何缺少必需字段 ' + key + '。');
    }
  }
  if (!Array.isArray(source.bbox) || source.bbox.length !== 2
    || !source.bbox.every((row) => Array.isArray(row) && row.length === 3 && row.every(isNum))) {
    fail('模型数据损坏：' + label + '包围盒(bbox)无效。');
  }
  const bbox = source.bbox.map((row) => row.slice());
  if (!Number.isInteger(source.nVerts) || source.nVerts < 0) fail('模型数据损坏：' + label + '顶点数量 nVerts 无效。');
  if (!Number.isInteger(source.nTris) || source.nTris < 0) fail('模型数据损坏：' + label + '三角数量 nTris 无效。');
  for (const key of ['size', 'centroid']) {
    const value = source[key];
    if (!Array.isArray(value) || value.length !== 3 || !value.every(isNum)) {
      fail('模型数据损坏：' + label + ' ' + key + ' 无效（需 3 个有限数值）。');
    }
  }
  if (!isNum(source.volume)) fail('模型数据损坏：' + label + ' volume 无效。');
  if (!isNum(source.area)) fail('模型数据损坏：' + label + ' area 无效。');
  const edges = normalizeEdges(source.edges, label);
  const nVerts = source.nVerts, nTris = source.nTris;
  const posEntry = opts.posPick.entry, idxEntry = opts.idxPick.entry;
  if (posEntry.dtype !== 'uint16') {
    fail('模型数据损坏：数据段 ' + opts.posPick.source + ' 的数据类型 dtype 必须为 uint16，实际为 ' + posEntry.dtype + '。');
  }
  if (idxEntry.dtype !== 'uint32') {
    fail('模型数据损坏：数据段 ' + opts.idxPick.source + ' 的数据类型 dtype 必须为 uint32，实际为 ' + idxEntry.dtype + '。');
  }
  const posData = posEntry.data, idxData = idxEntry.data;
  if (posData.length !== nVerts * 3) {
    fail('模型数据损坏：' + label + '顶点数据长度与 nVerts 不一致（数据段 shape 与 nVerts 不匹配）。');
  }
  if (idxData.length !== nTris * 3) {
    fail('模型数据损坏：' + label + '索引数据长度与 nTris 不一致（数据段 shape 与 nTris 不匹配）。');
  }
  const posShape = posEntry.shape, idxShape = idxEntry.shape;
  if (!Array.isArray(posShape) || posShape.length !== 2 || posShape[0] !== nVerts || posShape[1] !== 3) {
    fail('模型数据损坏：数据段 ' + opts.posPick.source + ' 的 shape 与 nVerts 不一致（必须为 [' + nVerts + ', 3]）。');
  }
  if (!Array.isArray(idxShape) || idxShape.length !== 2 || idxShape[0] !== nTris || idxShape[1] !== 3) {
    fail('模型数据损坏：数据段 ' + opts.idxPick.source + ' 的 shape 与 nTris 不一致（必须为 [' + nTris + ', 3]）。');
  }
  for (let i = 0; i < idxData.length; i++) {
    if (idxData[i] < 0 || idxData[i] >= nVerts) fail('模型数据损坏：' + label + '三角索引越界。');
  }
  return {
    geometry: {
      pos: opts.posName, idx: opts.idxName, bbox, nVerts, nTris,
      size: source.size.slice(), centroid: source.centroid.slice(),
      volume: source.volume, area: source.area, edges,
    },
    posData, idxData,
  };
}

function normalizePresets(raw, label) {
  const list = raw || [];
  if (!Array.isArray(list)) fail('模型数据损坏：' + label + ' 必须为列表。');
  const out = [];
  for (let index = 0; index < list.length; index++) {
    const item = list[index];
    const itemLabel = label + '[' + index + ']';
    if (!isPlainObject(item)) fail('模型数据损坏：' + itemLabel + ' 必须为对象。');
    for (const key of ['n', 'd', 'worst', 'fracA', 'feasible']) {
      if (!has(item, key)) fail('模型数据损坏：' + itemLabel + ' 缺少必需字段 ' + key + '。');
    }
    if (typeof item.feasible !== 'boolean') fail('模型数据损坏：' + itemLabel + '.feasible 必须为布尔值。');
    for (const key of ['cut', 'blocked']) {
      if (!has(item, key)) continue;
      const arr = item[key];
      if (!Array.isArray(arr)) fail('模型数据损坏：' + itemLabel + '.' + key + ' 必须为列表。');
      if (!arr.every((entry) => Number.isInteger(entry))) fail('模型数据损坏：' + itemLabel + '.' + key + ' 必须为配体索引整数。');
    }
    const n = item.n;
    if (!Array.isArray(n) || n.length !== 3 || !n.every(isNum)) fail('模型数据损坏：' + itemLabel + '.n 必须为 3 个有限数值。');
    if (!isNum(item.d)) fail('模型数据损坏：' + itemLabel + '.d 必须为有限数值。');
    if (!isNum(item.worst)) fail('模型数据损坏：' + itemLabel + '.worst 必须为有限数值。');
    if (!isNum(item.fracA)) fail('模型数据损坏：' + itemLabel + '.fracA 必须为有限数值。');
    const worstAll = has(item, 'worst_all') ? item.worst_all : (has(item, 'worstAll') ? item.worstAll : item.worst);
    if (!isNum(worstAll)) fail('模型数据损坏：' + itemLabel + '.worst_all 必须为有限数值。');
    out.push({
      n: n.slice(), d: item.d, worst: item.worst, fracA: item.fracA, feasible: item.feasible,
      cut: has(item, 'cut') ? item.cut.slice() : [],
      blocked: has(item, 'blocked') ? item.blocked.slice() : [],
      worstAll,
    });
  }
  return out;
}

function normalizeExtra(raw, label) {
  if (raw === null || raw === undefined) return [];
  if (!Array.isArray(raw)) fail('模型数据损坏：' + label + ' 必须为列表。');
  return raw.map((entry, index) => {
    if (!isPlainObject(entry)) fail('模型数据损坏：' + label + '[' + index + '] 必须为对象。');
    return { ...entry };
  });
}

function checkUnits(meta) {
  if (meta.units !== null && meta.units !== undefined && meta.units !== 'angstrom') {
    fail('模型数据单位不受支持：' + meta.units + '。');
  }
  return meta.units || 'angstrom';
}

function decodeAsm1(meta, rawSec) {
  const units = checkUnits(meta);
  const sections = {};
  const oldRec = meta.receptor;
  if (!isPlainObject(oldRec)) fail('模型数据不完整：缺少受体几何。');
  const recName = readName(oldRec.name, '受体名称');
  const recPosPick = pickSection(rawSec, 'rec_pos', [oldRec.pos, 'rec_pos'], '受体几何');
  const recIdxPick = pickSection(rawSec, 'rec_idx', [oldRec.idx, 'rec_idx'], '受体几何');
  const recNorm = normalizeGeometry(oldRec, {
    label: '受体', posName: 'rec_pos', idxName: 'rec_idx', posPick: recPosPick, idxPick: recIdxPick,
  });
  const sdfMeta = meta.sdf;
  if (!isPlainObject(sdfMeta)) fail('模型数据不完整：缺少距离场信息（sdf）。');
  const oldRecSdf = sdfMeta.receptor;
  if (!isPlainObject(oldRecSdf)) fail('模型数据不完整：缺少受体距离场。');
  const recSdfPick = pickSection(rawSec, 'rec_sdf', [oldRecSdf.section, 'sdf_rec', 'rec_sdf'], '受体距离场');
  const recSdf = normalizeSdf(oldRecSdf, 'rec_sdf', '受体距离场');
  sections.rec_pos = recNorm.posData;
  sections.rec_idx = recNorm.idxData;
  sections.rec_sdf = bindSdf(recSdfPick, recSdf.dims, '受体');
  const rec = { name: recName, ...recNorm.geometry, sdf: recSdf };

  let cavity = null;
  if (meta.cavity !== undefined && meta.cavity !== null) {
    const oldCav = meta.cavity;
    if (!isPlainObject(oldCav)) fail('模型数据损坏：空腔描述无效（cavity 必须为对象或 null）。');
    let cavName = readName(oldCav.name, '空腔名称', 'cavity');
    if (!cavName) cavName = 'cavity';
    const cavPosPick = pickSection(rawSec, 'cav_pos', [oldCav.pos, 'cav_pos'], '空腔几何');
    const cavIdxPick = pickSection(rawSec, 'cav_idx', [oldCav.idx, 'cav_idx'], '空腔几何');
    const cavNorm = normalizeGeometry(oldCav, {
      label: '空腔', posName: 'cav_pos', idxName: 'cav_idx', posPick: cavPosPick, idxPick: cavIdxPick,
    });
    sections.cav_pos = cavNorm.posData;
    sections.cav_idx = cavNorm.idxData;
    cavity = { name: cavName, ...cavNorm.geometry };
  }

  let entries;
  if (Array.isArray(meta.ligands) && meta.ligands.length) {
    entries = meta.ligands;
  } else {
    const oldLigand = meta.ligand;
    if (!isPlainObject(oldLigand)) fail('模型数据不完整：缺少配体几何。');
    entries = [{
      ...oldLigand,
      alignment: has(oldLigand, 'alignment') ? oldLigand.alignment : meta.alignment,
      fit: has(oldLigand, 'fit') ? oldLigand.fit : meta.fit,
      sdf: has(oldLigand, 'sdf') ? oldLigand.sdf : sdfMeta.ligand,
    }];
  }
  const ligands = entries.map((entry, index) => {
    const label = '配体 ' + (index + 1);
    if (!isPlainObject(entry)) fail('模型数据损坏：' + label + ' 描述必须为对象。');
    const ligName = readName(entry.name, label + '名称');
    const ligRole = readName(entry.role, label + '角色');
    const posCandidates = [entry.pos, 'lig' + index + '_pos'];
    if (index === 0) posCandidates.push('lig_pos', 'lig0_pos');
    const idxCandidates = [entry.idx, 'lig' + index + '_idx'];
    if (index === 0) idxCandidates.push('lig_idx', 'lig0_idx');
    const posName = 'lig' + index + '_pos', idxName = 'lig' + index + '_idx', sdfName = 'lig' + index + '_sdf';
    const posPick = pickSection(rawSec, posName, posCandidates, label + '几何');
    const idxPick = pickSection(rawSec, idxName, idxCandidates, label + '几何');
    const geom = normalizeGeometry(entry, { label, posName, idxName, posPick, idxPick });
    let sdfDesc = entry.sdf;
    if (!isPlainObject(sdfDesc)) {
      const fallback = sdfMeta.ligands;
      if (index === 0 && isPlainObject(sdfMeta.ligand)) sdfDesc = sdfMeta.ligand;
      else if (Array.isArray(fallback) && index < fallback.length) sdfDesc = fallback[index];
    }
    if (!isPlainObject(sdfDesc)) fail('模型数据不完整：缺少配体 ' + (index + 1) + '距离场。');
    const sdfCandidates = [sdfDesc.section, sdfName, 'sdf_lig' + index];
    if (index === 0) sdfCandidates.push('sdf_lig', 'sdf_ligand');
    const sdfPick = pickSection(rawSec, sdfName, sdfCandidates, label + '距离场');
    const sdf = normalizeSdf(sdfDesc, sdfName, label + '距离场');
    let alignmentRaw = has(entry, 'alignment') ? entry.alignment : undefined;
    if ((alignmentRaw === null || alignmentRaw === undefined) && index === 0) alignmentRaw = meta.alignment;
    const alignment = (alignmentRaw === null || alignmentRaw === undefined)
      ? defaultAlignment() : normalizeAlignment(alignmentRaw, label);
    let fitRaw = has(entry, 'fit') ? entry.fit : undefined;
    if ((fitRaw === null || fitRaw === undefined) && index === 0) fitRaw = meta.fit;
    const fit = normalizeFit(fitRaw, label);
    sections[posName] = geom.posData;
    sections[idxName] = geom.idxData;
    sections[sdfName] = bindSdf(sdfPick, sdf.dims, label);
    return { name: ligName, role: ligRole, ...geom.geometry, sdf, alignment, fit };
  });
  return {
    model: {
      format: 'asm1', units, receptor: rec, ligands, cavity,
      splitPresets: normalizePresets(meta.split_presets, 'split_presets'),
      extra: normalizeExtra(meta.extra, 'extra'),
    },
    sections,
  };
}

function decodeAsm2(meta, rawSec) {
  if (meta.version !== 2) fail('不支持的模型数据版本：' + meta.version + '。');
  const units = checkUnits(meta);
  const model = meta.model;
  if (!isPlainObject(model)) fail('模型数据不完整：缺少模型描述。');
  const analysis = meta.analysis;
  if (!isPlainObject(analysis)) fail('模型数据不完整：缺少分析数据（analysis）。');
  const sections = {};

  const recMeta = model.receptor;
  if (!isPlainObject(recMeta)) fail('模型数据不完整：缺少受体几何。');
  const recGeom = recMeta.geometry;
  if (!isPlainObject(recGeom)) fail('模型数据不完整：缺少受体几何。');
  const recName = readName(recMeta.name, '受体名称');
  if (recGeom.pos !== 'rec_pos') fail('模型数据损坏：受体几何数据段名称无效（pos 必须为 rec_pos，实际为 ' + recGeom.pos + '）。');
  if (recGeom.idx !== 'rec_idx') fail('模型数据损坏：受体几何数据段名称无效（idx 必须为 rec_idx，实际为 ' + recGeom.idx + '）。');
  const recPosPick = pickSection(rawSec, 'rec_pos', ['rec_pos'], '受体几何');
  const recIdxPick = pickSection(rawSec, 'rec_idx', ['rec_idx'], '受体几何');
  const recNorm = normalizeGeometry(recGeom, {
    label: '受体', posName: 'rec_pos', idxName: 'rec_idx', posPick: recPosPick, idxPick: recIdxPick,
  });
  sections.rec_pos = recNorm.posData;
  sections.rec_idx = recNorm.idxData;

  if (!Array.isArray(model.ligands) || !model.ligands.length) fail('模型数据不完整：缺少配体几何。');
  const sdfBlock = analysis.sdf;
  if (!isPlainObject(sdfBlock)) fail('模型数据不完整：缺少距离场分析数据（analysis.sdf）。');
  const rawRecSdf = sdfBlock.receptor;
  if (!isPlainObject(rawRecSdf)) fail('模型数据不完整：缺少受体距离场。');
  if (rawRecSdf.section !== 'rec_sdf') {
    fail('模型数据损坏：受体距离场 section 必须为 "rec_sdf"，实际为 ' + rawRecSdf.section + '。');
  }
  const recSdf = normalizeSdf(rawRecSdf, 'rec_sdf', '受体距离场');
  const recSdfPick = pickSection(rawSec, 'rec_sdf', ['rec_sdf'], '受体距离场');
  sections.rec_sdf = bindSdf(recSdfPick, recSdf.dims, '受体');
  const rec = { name: recName, ...recNorm.geometry, sdf: recSdf };

  const rawLigandSdfs = sdfBlock.ligands;
  if (!Array.isArray(rawLigandSdfs) || rawLigandSdfs.length !== model.ligands.length) {
    const missing = (Array.isArray(rawLigandSdfs) ? rawLigandSdfs.length : 0) + 1;
    fail('模型数据不完整：缺少配体 ' + missing + '距离场（analysis.sdf.ligands 数量必须与配体一致）。');
  }
  const rawAlignments = analysis.alignments;
  if (!Array.isArray(rawAlignments) || rawAlignments.length !== model.ligands.length) {
    fail('模型数据不完整：analysis.alignments 数量必须与配体一致（每位配体一项）。');
  }
  const rawFits = analysis.fits;
  if (!Array.isArray(rawFits) || rawFits.length !== model.ligands.length) {
    fail('模型数据不完整：analysis.fits 数量必须与配体一致（每位配体一项）。');
  }

  const ligands = model.ligands.map((partMeta, index) => {
    const label = '配体 ' + (index + 1);
    if (!isPlainObject(partMeta)) fail('模型数据损坏：' + label + ' 描述必须为对象。');
    const geom = partMeta.geometry;
    if (!isPlainObject(geom)) fail('模型数据不完整：缺少' + label + '几何。');
    const posName = 'lig' + index + '_pos', idxName = 'lig' + index + '_idx', sdfName = 'lig' + index + '_sdf';
    if (geom.pos !== posName) fail('模型数据损坏：' + label + '几何数据段名称无效（pos 必须为 ' + posName + '，实际为 ' + geom.pos + '）。');
    if (geom.idx !== idxName) fail('模型数据损坏：' + label + '几何数据段名称无效（idx 必须为 ' + idxName + '，实际为 ' + geom.idx + '）。');
    const ligName = readName(partMeta.name, label + '名称');
    const ligRole = readName(partMeta.role, label + '角色');
    const posPick = pickSection(rawSec, posName, [posName], label + '几何');
    const idxPick = pickSection(rawSec, idxName, [idxName], label + '几何');
    const geomNorm = normalizeGeometry(geom, { label, posName, idxName, posPick, idxPick });
    sections[posName] = geomNorm.posData;
    sections[idxName] = geomNorm.idxData;
    const sdfInfo = rawLigandSdfs[index];
    if (!isPlainObject(sdfInfo)) fail('模型数据不完整：缺少' + label + '距离场。');
    if (!sdfInfo.section) fail('模型数据不完整：缺少配体 ' + (index + 1) + '距离场。');
    if (sdfInfo.section !== sdfName) {
      fail('模型数据损坏：' + label + ' 距离场 section 必须为 "' + sdfName + '"，实际为 ' + sdfInfo.section + '。');
    }
    const sdf = normalizeSdf(sdfInfo, sdfName, label + '距离场');
    const sdfPick = pickSection(rawSec, sdfName, [sdfName], label + '距离场');
    sections[sdfName] = bindSdf(sdfPick, sdf.dims, label);
    const alignment = normalizeAlignment(rawAlignments[index], label);
    const fit = normalizeFit(rawFits[index], label);
    return { name: ligName, role: ligRole, ...geomNorm.geometry, sdf, alignment, fit };
  });

  let cavity = null;
  if (model.cavity !== undefined && model.cavity !== null) {
    const cavMeta = model.cavity;
    if (!isPlainObject(cavMeta)) fail('模型数据损坏：空腔描述无效（cavity 必须为对象或 null）。');
    const cavGeom = cavMeta.geometry;
    if (!isPlainObject(cavGeom)) fail('模型数据不完整：缺少空腔几何。');
    let cavName = readName(cavMeta.name, '空腔名称', 'cavity');
    if (!cavName) cavName = 'cavity';
    if (cavGeom.pos !== 'cav_pos') fail('模型数据损坏：空腔几何数据段名称无效（pos 必须为 cav_pos，实际为 ' + cavGeom.pos + '）。');
    if (cavGeom.idx !== 'cav_idx') fail('模型数据损坏：空腔几何数据段名称无效（idx 必须为 cav_idx，实际为 ' + cavGeom.idx + '）。');
    const cavPosPick = pickSection(rawSec, 'cav_pos', ['cav_pos'], '空腔几何');
    const cavIdxPick = pickSection(rawSec, 'cav_idx', ['cav_idx'], '空腔几何');
    const cavNorm = normalizeGeometry(cavGeom, {
      label: '空腔', posName: 'cav_pos', idxName: 'cav_idx', posPick: cavPosPick, idxPick: cavIdxPick,
    });
    sections.cav_pos = cavNorm.posData;
    sections.cav_idx = cavNorm.idxData;
    cavity = { name: cavName, ...cavNorm.geometry };
  }
  return {
    model: {
      format: 'asm2', units, receptor: rec, ligands, cavity,
      splitPresets: normalizePresets(analysis.split_presets, 'analysis.split_presets'),
      extra: normalizeExtra(analysis.extra, 'analysis.extra'),
    },
    sections,
  };
}

/**
 * Decode an ASM1/ASM2 model bundle with structural validation matching asmfit's codec/schema.
 * @param {string|ArrayBuffer|ArrayBufferView} input base64 text or raw/gzip bytes
 * @returns {Promise<{model: object, sections: Object<string, TypedArray>}>}
 */
export async function decodeBundle(input) {
  const bytes = toBytes(input);
  if (!bytes.length) fail('没有嵌入模型数据：请导入 .blob 模型文件。');
  let raw = bytes;
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) raw = await gunzip(bytes);
  if (raw.length < 8) fail('不是装配检具模型数据（文件太短）。');
  const magic = String.fromCharCode(raw[0], raw[1], raw[2], raw[3]);
  if (magic !== MAGIC_ASM1 && magic !== MAGIC_ASM2) fail('不是装配检具模型数据（缺少 ASM1/ASM2 标记）。');
  const expectedFormat = magic === MAGIC_ASM1 ? 'asm1' : 'asm2';
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const jsonLen = dv.getUint32(4, true);
  if (jsonLen === 0 || 8 + jsonLen > raw.length) fail('模型数据损坏：元数据长度无效。');
  let meta;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(raw.subarray(8, 8 + jsonLen));
    meta = JSON.parse(text);
  } catch (err) { fail('模型数据损坏：元数据无法解析。'); }
  if (!isPlainObject(meta)) fail('模型数据损坏：元数据无法解析。');
  if (meta.format !== 'asm1' && meta.format !== 'asm2') fail('不是装配检具模型数据（格式标记无效）。');
  if (meta.format !== expectedFormat) fail('不是装配检具模型数据（格式标记不是 ' + expectedFormat + '）。');
  const rawSec = rawSections(raw, jsonLen, meta);
  return expectedFormat === 'asm1' ? decodeAsm1(meta, rawSec) : decodeAsm2(meta, rawSec);
}

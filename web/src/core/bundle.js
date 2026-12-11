// Model bundle reader: gzip( b'ASM1' | uint32 LE jsonLen | JSON meta padded with spaces | binary sections ).
// decodeBundle() accepts a base64 string, an ArrayBuffer or a Uint8Array and validates it.
const MAGIC = 'ASM1';
const SECTION_TYPES = { uint16: Uint16Array, uint32: Uint32Array, int8: Int8Array };

function fail(message) { throw new Error(message); }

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
  if (typeof DecompressionStream === 'undefined') fail('浏览器不支持解压模型数据（DecompressionStream 不可用）。');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function validateMeta(meta) {
  if (!meta || typeof meta !== 'object') fail('模型数据损坏：元数据无法解析。');
  if (meta.format !== 'asm1') fail('不是装配检具模型数据（格式标记不是 asm1）。');
  if (!Array.isArray(meta.sections)) fail('模型数据不完整：缺少数据段表。');
  const rec = meta.receptor;
  if (!rec || !rec.pos || !rec.idx || !Array.isArray(rec.bbox) || rec.bbox.length !== 2) fail('模型数据不完整：缺少受体几何。');
  if (!meta.sdf || !meta.sdf.receptor) fail('模型数据不完整：缺少距离场。');
  const names = new Set(meta.sections.map((s) => s && s.name));
  const needed = [rec.pos, rec.idx, meta.sdf.receptor.section];
  // One or several ligands. Every ligand is a full part: geometry, distance field, stick model, alignment.
  // A bundle with a single ligand carries them in meta.ligand / meta.sdf.ligand / meta.licorice / meta.alignment.
  const ligs = Array.isArray(meta.ligands) && meta.ligands.length ? meta.ligands : [meta.ligand];
  ligs.forEach((part, k) => {
    const label = '配体 ' + (k + 1);
    if (!part || !part.pos || !part.idx || !Array.isArray(part.bbox) || part.bbox.length !== 2) fail('模型数据不完整：缺少' + label + '几何。');
    if (!part.sdf && k === 0) part.sdf = meta.sdf.ligand;
    if (!part.sdf || !part.sdf.section) fail('模型数据不完整：缺少' + label + '距离场。');
    if (!Array.isArray(part.licorice)) part.licorice = k === 0 && Array.isArray(meta.licorice) ? meta.licorice : [];
    if (!part.alignment || typeof part.alignment !== 'object') part.alignment = k === 0 && meta.alignment && typeof meta.alignment === 'object' ? meta.alignment : { found: false };
    if (!part.fit && k === 0) part.fit = meta.fit || null;
    if (typeof part.role !== 'string') part.role = '';
    needed.push(part.pos, part.idx, part.sdf.section);
  });
  meta.ligands = ligs;
  if (meta.cavity) needed.push(meta.cavity.pos, meta.cavity.idx);
  if (needed.some((name) => !names.has(name))) fail('模型数据不完整：几何数据段缺失。');
}

export async function decodeBundle(input) {
  const bytes = toBytes(input);
  if (!bytes.length) fail('没有嵌入模型数据：请导入 .blob 模型文件。');
  let raw = bytes;
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try { raw = await gunzip(bytes); } catch (err) { fail('无法解压模型数据：文件可能已损坏。'); }
  }
  if (raw.length < 8) fail('不是装配检具模型数据（文件太短）。');
  const magic = String.fromCharCode(raw[0], raw[1], raw[2], raw[3]);
  if (magic !== MAGIC) fail('不是装配检具模型数据（缺少 ASM1 标记）。');
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const jsonLen = dv.getUint32(4, true);
  if (jsonLen < 2 || 8 + jsonLen > raw.length) fail('模型数据损坏：元数据长度无效。');
  let meta;
  try { meta = JSON.parse(new TextDecoder().decode(raw.subarray(8, 8 + jsonLen))); } catch (err) { fail('模型数据损坏：元数据无法解析。'); }
  validateMeta(meta);
  const base = 8 + jsonLen, sec = {};
  for (const s of meta.sections) {
    const Ctor = SECTION_TYPES[s.dtype];
    if (!Ctor) fail('模型数据损坏：不支持的数据类型 ' + s.dtype + '。');
    if (!(s.length >= 0) || base + s.offset + s.length > raw.length) fail('模型数据损坏：数据段 ' + s.name + ' 越界。');
    try {
      sec[s.name] = new Ctor(raw.buffer, raw.byteOffset + base + s.offset, s.length / Ctor.BYTES_PER_ELEMENT);
    } catch (err) {
      fail('模型数据损坏：数据段 ' + s.name + ' 未对齐。');
    }
  }
  return { meta, sec };
}
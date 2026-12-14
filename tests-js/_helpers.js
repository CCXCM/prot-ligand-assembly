// Shared helpers for tests-js (not a test file itself).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createApp } from '../web/src/app/app.js';
import { decodeBundle } from '../web/src/domain/model/bundle.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURE_SINGLE = path.join(ROOT, 'tests/fixtures/6w63-x77.blob');
export const FIXTURE_MULTI = path.join(ROOT, 'tests/fixtures/multiligand.blob');
export const DTYPE = { uint16: Uint16Array, uint32: Uint32Array, int8: Int8Array };

export const readFixture = (which = 'single') => fs.readFileSync(which === 'multi' ? FIXTURE_MULTI : FIXTURE_SINGLE);

export async function loadApp(which = 'single') {
  const app = createApp();
  await app.actions.loadBundle(readFixture(which));
  return app;
}

export async function loadModel(which = 'single') {
  return decodeBundle(readFixture(which));
}

export function makeTetraSection(prefix, posName, idxName, values = [0, 0, 0, 65535, 0, 0, 0, 65535, 0, 0, 0, 65535]) {
  return [
    { name: posName, dtype: 'uint16', shape: [4, 3], data: new Uint16Array(values) },
    { name: idxName, dtype: 'uint32', shape: [4, 3], data: new Uint32Array([0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3]) },
  ];
}

export function makeAsm2Fixture(opts = {}) {
  const { withCavity = false, extra = [{ name: 'removed', nVerts: 4 }], sections: extraSections = [] } = opts;
  const sections = [
    ...makeTetraSection('rec', 'rec_pos', 'rec_idx'),
    { name: 'rec_sdf', dtype: 'int8', shape: [2, 2, 2], data: new Int8Array([-100, -50, -20, 10, 0, 30, 60, 100]) },
    ...makeTetraSection('lig0', 'lig0_pos', 'lig0_idx'),
    { name: 'lig0_sdf', dtype: 'int8', shape: [2, 2, 2], data: new Int8Array([-90, -40, -10, 20, 10, 40, 70, 110]) },
    ...makeTetraSection('lig1', 'lig1_pos', 'lig1_idx', [100, 100, 100, 65635 % 65536, 100, 100, 100, 65635 % 65536, 100, 100, 100, 65635 % 65536]),
    { name: 'lig1_sdf', dtype: 'int8', shape: [2, 2, 2], data: new Int8Array([-80, -30, 0, 30, 20, 50, 80, 120]) },
    ...extraSections,
  ];
  if (withCavity) {
    sections.push(...makeTetraSection('cav', 'cav_pos', 'cav_idx'));
  }
  const geometry = (pos, idx, extraGeom = {}) => ({
    pos, idx, bbox: [[0, 0, 0], [2, 2, 2]], nVerts: 4, nTris: 4, size: [2, 2, 2], centroid: [1, 1, 1],
    volume: 1.25, area: 3.5, edges: { open: 0, nonManifold: 0 }, ...extraGeom,
  });
  const sdf = (section) => ({ origin: [0, 0, 0], h: 1, dims: [2, 2, 2], range: 8, section });
  const meta = {
    format: 'asm2', version: 2, units: 'angstrom',
    model: {
      receptor: { name: 'SYNTH', geometry: geometry('rec_pos', 'rec_idx', { volume: 2.5, area: 7.5 }) },
      cavity: withCavity ? { name: 'cavity', geometry: geometry('cav_pos', 'cav_idx') } : null,
      ligands: [
        { name: 'LIGA', role: '药物', geometry: geometry('lig0_pos', 'lig0_idx') },
        { name: 'LIGB', role: '', geometry: geometry('lig1_pos', 'lig1_idx') },
      ],
    },
    analysis: {
      sdf: { receptor: sdf('rec_sdf'), ligands: [sdf('lig0_sdf'), sdf('lig1_sdf')] },
      alignments: [
        { found: true, R: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0], rmsd: 0.1, rotation_deg: 0 },
        { found: false },
      ],
      fits: [{ ligand_min_clearance: -0.5 }, null],
      split_presets: [{ n: [1, 0, 0], d: 1.0, worst: -0.1, fracA: 0.6, feasible: true, cut: [0], blocked: [1], worst_all: -0.2 }],
      extra,
    },
  };
  return { meta, sections };
}

/** Serialise a bundle container; returns a fresh Uint8Array with byteOffset 0. */
export function buildBundle({ magic = 'ASM2', meta, sections = [], gzip = false, attachSections = true }) {
  const chunks = [];
  let binLen = 0;
  const descriptors = [];
  for (const s of sections) {
    const pad = (8 - (binLen % 8)) % 8;
    if (pad) { chunks.push(new Uint8Array(pad)); binLen += pad; }
    const arr = DTYPE[s.dtype].from(s.data);
    descriptors.push({ name: s.name, offset: binLen, length: arr.byteLength, dtype: s.dtype, shape: s.shape });
    chunks.push(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength));
    binLen += arr.byteLength;
  }
  const fullMeta = attachSections ? { ...meta, sections: descriptors } : meta;
  const json = Buffer.from(JSON.stringify(fullMeta), 'utf8');
  const padLen = (8 - (json.length % 8)) % 8;
  const metaPadded = Buffer.concat([json, Buffer.alloc(padLen, 0x20)]);
  const header = Buffer.alloc(8);
  header.write(magic, 0, 'latin1');
  header.writeUInt32LE(metaPadded.length, 4);
  const raw = Buffer.concat([header, metaPadded, ...chunks.map((c) => Buffer.from(c))]);
  const out = new Uint8Array(raw.length);
  out.set(raw);
  return gzip ? new Uint8Array(gzipSync(out, { mtime: 0 })) : out;
}

export function buildAsm2(metaOverrides = {}, opts = {}) {
  const { meta, sections } = makeAsm2Fixture(opts);
  const merged = { ...meta, ...metaOverrides };
  if (metaOverrides.analysis) merged.analysis = { ...meta.analysis, ...metaOverrides.analysis };
  if (metaOverrides.model) merged.model = { ...meta.model, ...metaOverrides.model };
  return buildBundle({ magic: 'ASM2', meta: merged, sections, gzip: opts.gzip });
}

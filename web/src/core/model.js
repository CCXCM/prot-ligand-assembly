import { S, resetState } from './state.js';
import { V3 } from './util.js';
import { hooks, scene, setModelCtx } from './ctx.js';
import { SDF } from './sdf.js';
import { decodeBundle } from './bundle.js';
import { setSplitNormal } from './split.js';
import { buildReceptor, buildLigand, buildSkel, buildCavity, disposeParts } from '../scene/parts.js';
import { resetView } from '../scene/renderer.js';
import { refreshBed } from '../scene/bed.js';

// Every voxel centre inside the receptor solid, sampled on a 3 A grid. Used for the volume fraction.
function insideSamples(s) {
  const out = [], st = 3;
  for (let i = 0; i < s.nx; i += st) for (let j = 0; j < s.ny; j += st) for (let k = 0; k < s.nz; k += st) {
    if (s.lut[s.v[i * s.strideX + j * s.nz + k] + 128] < 0) out.push(s.o[0] + i * s.h, s.o[1] + j * s.h, s.o[2] + k * s.h);
  }
  return new Float32Array(out);
}

// Drop the objects that belong to the previous model, then put S back to its defaults.
function clearSession() {
  for (const m of S.magnets) if (m.group) scene.remove(m.group);
  for (const im of S.imports) {
    if (!im.obj) continue;
    scene.remove(im.obj);
    im.obj.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  }
  resetState();
  hooks.sessionReset();
  hooks.syncPickUi();
}

// Replace the model and rebuild every scene object that depends on it.
export function setModel(meta, sec) {
  disposeParts();
  clearSession();
  const sdfr = new SDF(sec[meta.sdf.receptor.section], meta.sdf.receptor);
  const sdfl = new SDF(sec[meta.sdf.ligand.section], meta.sdf.ligand);
  setModelCtx(meta, sdfr, sdfl, insideSamples(sdfr));
  buildReceptor(sec);
  buildLigand(sec);
  buildSkel();
  buildCavity(sec);
  refreshBed(true);
  if (meta.split_presets && meta.split_presets[0]) setSplitNormal(V3(...meta.split_presets[0].n));
  hooks.syncNames();
  resetView();
  hooks.refresh();
  return meta;
}

// Validate and load a bundle given as base64 string, ArrayBuffer or Uint8Array.
export async function loadBundle(input) {
  const { meta, sec } = await decodeBundle(input);
  return setModel(meta, sec);
}
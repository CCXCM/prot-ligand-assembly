import * as THREE from 'three';
import { SDF } from '../domain/model/sdf.js';
import { geometryFrom } from '../domain/model/geometry.js';
import { COLORS } from '../domain/palette.js';

// Every voxel centre inside the receptor solid, sampled on a 3 A grid. Used for the volume fraction.
function insideSamples(s) {
  const out = [], st = 3;
  for (let i = 0; i < s.nx; i += st) for (let j = 0; j < s.ny; j += st) for (let k = 0; k < s.nz; k += st) {
    if (s.lut[s.v[i * s.strideX + j * s.nz + k] + 128] < 0) out.push(s.o[0] + i * s.h, s.o[1] + j * s.h, s.o[2] + k * s.h);
  }
  return new Float32Array(out);
}

/**
 * Build the typed runtime objects for a decoded model asset and its canonical sections:
 * receptor/ligand SDFs, BufferGeometry (position/normal/color/index), mutable base/normal/position/color
 * arrays, insideSamples and ligand pose state. `positions` is the same array as geo.attributes.position.array.
 */
export function createRuntime(model, sections) {
  const rm = model.receptor;
  const rgeo = geometryFrom(sections[rm.pos], rm.bbox, sections[rm.idx]);
  const rbase = Float32Array.from(rgeo.attributes.position.array);
  const rnormals = Float32Array.from(rgeo.attributes.normal.array);
  const rpositions = rgeo.attributes.position.array;
  const rcolors = new Float32Array(rm.nVerts * 3);
  rgeo.setAttribute('color', new THREE.BufferAttribute(rcolors, 3));
  const lo = new THREE.Vector3(...rm.bbox[0]), hi = new THREE.Vector3(...rm.bbox[1]);
  const center = lo.clone().add(hi).multiplyScalar(0.5);
  const radius = hi.clone().sub(lo).length() * 0.5;
  const rsdf = new SDF(sections[rm.sdf.section], rm.sdf);
  rgeo.boundingSphere = new THREE.Sphere(center.clone(), radius + 6);
  const receptor = {
    name: rm.name, meta: rm, geo: rgeo, base: rbase, normals: rnormals, positions: rpositions,
    colors: rcolors, sdf: rsdf, lo, hi, center, radius, n: rm.nVerts, volume: rm.volume,
  };

  const ligands = model.ligands.map((lm, k) => {
    const geo = geometryFrom(sections[lm.pos], lm.bbox, sections[lm.idx]);
    const base = Float32Array.from(geo.attributes.position.array);
    const normals = Float32Array.from(geo.attributes.normal.array);
    const positions = geo.attributes.position.array;
    const colors = new Float32Array(lm.nVerts * 3);
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return {
      meta: lm, name: lm.name, role: lm.role || '', k, geo, base, normals, positions, colors,
      clearance: new Float32Array(lm.nVerts), n: lm.nVerts, c: new THREE.Vector3(...lm.centroid),
      poseR: [1, 0, 0, 0, 1, 0, 0, 0, 1], poseT: [0, 0, 0], poseQ: new THREE.Quaternion(),
      volume: lm.volume, sdf: new SDF(sections[lm.sdf.section], lm.sdf), tint: COLORS.ligs[k % COLORS.ligs.length],
    };
  });

  let cavity = null;
  if (model.cavity) {
    const cm = model.cavity;
    const geo = geometryFrom(sections[cm.pos], cm.bbox, sections[cm.idx]);
    cavity = { meta: cm, name: cm.name, geo, positions: geo.attributes.position.array, n: cm.nVerts, volume: cm.volume, base: Float32Array.from(geo.attributes.position.array) };
  }
  return { model, sections, receptor, ligands, cavity, insideSamples: insideSamples(rsdf) };
}

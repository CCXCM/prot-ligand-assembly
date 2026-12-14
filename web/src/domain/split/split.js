import { AX, DEG, V3, aa, clamp } from '../units.js';

// Split plane math and volume fraction. The offset is measured from the plane anchor: the selected
// ligand's centroid, or a frozen anchor point captured when the selection last changed.

export function splitN(split) {
  const a = split.az * DEG, e = split.el * DEG;
  return V3(Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e));
}

// Selected ligand centre in receptor coordinates (angstrom). Returns a fresh vector.
export function splitCenter(runtime, selectedLigand = 0) {
  const L = runtime && runtime.ligands ? runtime.ligands[selectedLigand] : null;
  return L && L.c ? V3(L.c.x, L.c.y, L.c.z) : V3(0, 0, 0);
}

export function splitAnchor(split, center) {
  const a = split.anchor;
  if (a) return V3(a[0], a[1], a[2]);
  const c = center && typeof center.x === 'number' ? center : { x: center ? center[0] : 0, y: center ? center[1] : 0, z: center ? center[2] : 0 };
  return V3(c.x, c.y, c.z);
}

/** Plane constant d in angstrom: normal . x = d, A side is normal . x <= d. */
export function splitD(split, center, scale) {
  const n = splitN(split), a = splitAnchor(split, center);
  return a.x * n.x + a.y * n.y + a.z * n.z + aa(split.offset, scale);
}

export function planeBasis(n) {
  const t1 = V3().crossVectors(n, Math.abs(n.z) < 0.9 ? AX.Z : AX.X).normalize();
  return [t1, V3().crossVectors(n, t1)];
}

// share of the receptor volume on the A side (n.x <= d)
export function volumeFraction(insideSamples, n, d) {
  if (!insideSamples || !insideSamples.length) return 0.5;
  let c = 0;
  for (let i = 0; i < insideSamples.length; i += 3) if (insideSamples[i] * n.x + insideSamples[i + 1] * n.y + insideSamples[i + 2] * n.z <= d) c++;
  return c / (insideSamples.length / 3);
}

/**
 * Effective split-half visibility shared by scene views and picking.
 * When split is disabled the whole model is shown (splitOn=false, both halves true).
 * With split enabled: viewMode 'halfA' shows only A, 'halfB' only B, otherwise the
 * split tab visibility flags (showA/showB, default true) decide.
 * @returns {{splitOn:boolean, showA:boolean, showB:boolean}}
 */
export function effectiveHalfVisibility(state) {
  const split = state && state.project && state.project.split;
  const splitOn = !!(split && split.enabled);
  if (!splitOn) return { splitOn: false, showA: true, showB: true };
  const view = (state && state.view) || {};
  const mode = view.viewMode || 'assembly';
  if (mode === 'halfA') return { splitOn: true, showA: true, showB: false };
  if (mode === 'halfB') return { splitOn: true, showA: false, showB: true };
  return { splitOn: true, showA: view.showA !== false, showB: view.showB !== false };
}

/** Convert a plane normal to az/el degrees (same convention as splitN). */
export function normalAngles(n) {
  return { az: Math.atan2(n.y, n.x) / DEG, el: Math.asin(clamp(n.z, -1, 1)) / DEG };
}
// Functional version of the old setSplitNormal(): returns { az, el } without mutating state.
export function setSplitNormal(n) { return normalAngles(n); }

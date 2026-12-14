import { V3, aa } from './units.js';
import { splitN, splitD, splitCenter, effectiveHalfVisibility } from './split/split.js';
import { ligSdfAt } from './fit/fit.js';

// Ray-marching picking against the receptor SDF and ligand SDFs (pure domain logic).
// Receptor geometry when split is enabled is A clipped s <= d plus B clipped original s >= d and
// translated by e*n (e = aa(view.explode, scale)); in world coordinates the exploded B half occupies
// s >= d + e. The approximate combined SDF is min(max(sdf(x), s-d), max(sdf(x-e*n), d+e-s)); its
// zero set matches the rendered halves (including the exploded B translation), and normals are taken
// from the original SDF at x for A or at x-e*n for B so translated surfaces get their true normals.
function planeState(state, runtime) {
  const split = state.project.split, scale = state.project.fit.scale;
  const n = splitN(split);
  const center = splitCenter(runtime, state.session ? state.session.selectedLigand : 0);
  const d = splitD(split, center, scale);
  const e = aa(state.view ? state.view.explode : 0, scale);
  return { n, d, e };
}

export function visibleRec(state, runtime, x, y, z) {
  const { splitOn, showA, showB } = effectiveHalfVisibility(state);
  if (!splitOn) return true;
  const { n, d, e } = planeState(state, runtime);
  const s = x * n.x + y * n.y + z * n.z;
  return (showA && s <= d) || (showB && s >= d + e);
}

// First hit of the ray with the receptor ('rec') or with ligand number k (0-based).
export function march(state, runtime, o, dir, which) {
  const isLig = which !== 'rec', k = isLig ? which : 0, L = isLig ? runtime.ligands[k] : null;
  if (isLig && !L) return null;
  const step = 0.35, scale = state.project.fit.scale, fit = state.project.fit;
  const dR = aa(fit.pocketOffset, scale);
  const rec = runtime.receptor, sdfR = rec.sdf;
  const splitOn = !!state.project.split.enabled;
  const eff = effectiveHalfVisibility(state);
  const plane = splitOn ? planeState(state, runtime) : null;
  const ex = plane ? plane.e * plane.n.x : 0, ey = plane ? plane.e * plane.n.y : 0, ez = plane ? plane.e * plane.n.z : 0;
  const visible = isLig ? () => true : splitOn
    ? (x, y, z) => {
      const s = x * plane.n.x + y * plane.n.y + z * plane.n.z;
      return (eff.showA && s <= plane.d) || (eff.showB && s >= plane.d + plane.e);
    }
    : () => true;
  let f;
  if (isLig) f = (x, y, z) => ligSdfAt(L, fit.ligands[k], scale, x, y, z);
  else if (!splitOn) f = (x, y, z) => sdfR.at(x, y, z) + dR;
  else f = (x, y, z) => {
    const s = x * plane.n.x + y * plane.n.y + z * plane.n.z;
    const fa = Math.max(sdfR.at(x, y, z) + dR, s - plane.d);
    const fb = Math.max(sdfR.at(x - ex, y - ey, z - ez) + dR, (plane.d + plane.e) - s);
    return Math.min(fa, fb);
  };
  const at = (t) => [o.x + dir.x * t, o.y + dir.y * t, o.z + dir.z * t];
  let prev = null, prevT = 0, prevVis = true;
  for (let t = 0; t < 1500; t += step) {
    const [x, y, z] = at(t);
    const v = f(x, y, z), vis = visible(x, y, z);
    if (!vis) {
      if (prevVis && prev !== null && prev > 0 && v < 0) return null;      // the ray ran into a cut face
      prev = null;
      prevVis = false;
      continue;
    }
    if (!prevVis && v < 0) return null;      // came out of a hidden region straight into the solid: cut face seen from behind
    if (v <= 0 && prev !== null && prev > 0) {
      let a = prevT, b = t;
      for (let i = 0; i < 12; i++) { const m = 0.5 * (a + b), q = at(m); if (f(q[0], q[1], q[2]) > 0) a = m; else b = m; }
      const q = at(b), nrm = V3();
      if (isLig) {
        const e = L.sdf.h * 0.5;
        nrm.set(f(q[0] + e, q[1], q[2]) - f(q[0] - e, q[1], q[2]), f(q[0], q[1] + e, q[2]) - f(q[0], q[1] - e, q[2]), f(q[0], q[1], q[2] + e) - f(q[0], q[1], q[2] - e)).normalize();
      } else if (splitOn) {
        const s = q[0] * plane.n.x + q[1] * plane.n.y + q[2] * plane.n.z;
        const fa = Math.max(sdfR.at(q[0], q[1], q[2]) + dR, s - plane.d);
        const fb = Math.max(sdfR.at(q[0] - ex, q[1] - ey, q[2] - ez) + dR, (plane.d + plane.e) - s);
        if (fb < fa) sdfR.grad(q[0] - ex, q[1] - ey, q[2] - ez, nrm);
        else sdfR.grad(q[0], q[1], q[2], nrm);
      } else {
        sdfR.grad(q[0], q[1], q[2], nrm);
      }
      return { t: b, p: V3(o.x + dir.x * b, o.y + dir.y * b, o.z + dir.z * b), n: nrm, which: isLig ? 'lig' : 'rec', k };
    }
    prev = v; prevT = t; prevVis = true;
  }
  return null;
}

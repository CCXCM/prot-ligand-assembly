import { S } from './state.js';
import { V3, aa } from './util.js';
import { LIGS, SDFR } from './ctx.js';
import { ligSdfAt } from './fit.js';
import { splitN, splitD } from './split.js';

// ------------------------------------------------------------------ picking (ray marching)
export function visibleRec(x, y, z) {
  const sp = S.split;
  if (!sp.on) return true;
  const n = splitN(), s = x * n.x + y * n.y + z * n.z, d = splitD(), e = aa(sp.explode);
  return (sp.showA && s <= d) || (sp.showB && s >= d + e);
}

// First hit of the ray with the receptor ('rec') or with ligand number k (0-based). The ligand is tested at
// its current position on screen (travel slider included).
export function march(o, dir, which) {
  const isLig = which !== 'rec', k = isLig ? which : 0, L = isLig ? LIGS[k] : null;
  if (isLig && !L) return null;
  const step = 0.35, shift = isLig ? L.mesh.position : null, dR = aa(S.pocketOffset);
  const f = isLig ? (x, y, z) => ligSdfAt(x, y, z, k) : (x, y, z) => SDFR.at(x, y, z) + dR;
  const at = (t) => {
    let x = o.x + dir.x * t, y = o.y + dir.y * t, z = o.z + dir.z * t;
    if (shift) { x -= shift.x; y -= shift.y; z -= shift.z; }
    return [x, y, z];
  };
  let prev = null, prevT = 0, prevVis = true;
  for (let t = 0; t < 1500; t += step) {
    const [x, y, z] = at(t);
    const v = f(x, y, z), vis = isLig || visibleRec(x, y, z);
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
      } else {
        SDFR.grad(q[0], q[1], q[2], nrm);
      }
      return { t: b, p: V3(o.x + dir.x * b, o.y + dir.y * b, o.z + dir.z * b), n: nrm, which: isLig ? 'lig' : 'rec', k };
    }
    prev = v; prevT = t; prevVis = true;
  }
  return null;
}
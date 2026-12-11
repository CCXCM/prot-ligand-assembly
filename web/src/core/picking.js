import { S } from './state.js';
import { V3, aa } from './util.js';
import { LIG, SDFR, SDFL } from './ctx.js';
import { ligSdfAt } from './fit.js';
import { splitN, splitD } from './split.js';

// ------------------------------------------------------------------ picking (ray marching)
export function visibleRec(x, y, z) {
  const sp = S.split;
  if (!sp.on) return true;
  const n = splitN(), s = x * n.x + y * n.y + z * n.z, d = splitD(), e = aa(sp.explode);
  return (sp.showA && s <= d) || (sp.showB && s >= d + e);
}

export function march(o, dir, which) {
  const step = 0.35, shift = which === 'lig' ? LIG.mesh.position : null, dR = aa(S.pocketOffset);
  const f = which === 'lig' ? ligSdfAt : (x, y, z) => SDFR.at(x, y, z) + dR;
  const at = (t) => {
    let x = o.x + dir.x * t, y = o.y + dir.y * t, z = o.z + dir.z * t;
    if (shift) { x -= shift.x; y -= shift.y; z -= shift.z; }
    return [x, y, z];
  };
  let prev = null, prevT = 0, prevVis = true;
  for (let t = 0; t < 1500; t += step) {
    const [x, y, z] = at(t);
    const v = f(x, y, z), vis = which !== 'rec' || visibleRec(x, y, z);
    if (!vis) {
      if (prevVis && prev !== null && prev > 0 && v < 0) return null;      // the ray ran into a cut face
      prev = null;
      prevVis = false;
      continue;
    }
    if (!prevVis && v < 0) return null;      // came out of a hidden region straight into the solid: cut face seen from behind
    if (v <= 0 && prev !== null && prev > 0) {
      let a = prevT, b = t;
      for (let k = 0; k < 12; k++) { const m = 0.5 * (a + b), q = at(m); if (f(q[0], q[1], q[2]) > 0) a = m; else b = m; }
      const q = at(b), nrm = V3();
      if (which === 'lig') {
        const e = SDFL.h * 0.5;
        nrm.set(ligSdfAt(q[0] + e, q[1], q[2]) - ligSdfAt(q[0] - e, q[1], q[2]), ligSdfAt(q[0], q[1] + e, q[2]) - ligSdfAt(q[0], q[1] - e, q[2]), ligSdfAt(q[0], q[1], q[2] + e) - ligSdfAt(q[0], q[1], q[2] - e)).normalize();
      } else {
        SDFR.grad(q[0], q[1], q[2], nrm);
      }
      return { t: b, p: V3(o.x + dir.x * b, o.y + dir.y * b, o.z + dir.z * b), n: nrm, which };
    }
    prev = v; prevT = t; prevVis = true;
  }
  return null;
}
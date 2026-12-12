import { S } from './state.js';
import { V3, AX, DEG, aa, clamp } from './util.js';
import { LIG, INS } from './ctx.js';

// ------------------------------------------------------------------ split plane
export function splitN() {
  const a = S.split.az * DEG, e = S.split.el * DEG;
  return V3(Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e));
}
// The point the plane's offset is measured from: the selected ligand's centre, or the centre that was
// selected when the selection last changed. Freezing it there means that switching ligands never moves the
// plane or the magnets on it; presets re-anchor it (anchor = null).
const anchor = V3();
export function splitAnchor() {
  const a = S.split.anchor;
  return a ? anchor.set(a[0], a[1], a[2]) : anchor.copy(LIG.c);
}
export function splitD() {
  const n = splitN(), a = splitAnchor();
  return a.x * n.x + a.y * n.y + a.z * n.z + aa(S.split.off);
}
export function planeBasis(n) {
  const t1 = V3().crossVectors(n, Math.abs(n.z) < 0.9 ? AX.Z : AX.X).normalize();
  return [t1, V3().crossVectors(n, t1)];
}
// share of the receptor volume on the A side (n.x <= d)
export function volumeFraction(n, d) {
  let c = 0;
  for (let i = 0; i < INS.length; i += 3) if (INS[i] * n.x + INS[i + 1] * n.y + INS[i + 2] * n.z <= d) c++;
  return c / (INS.length / 3);
}

export function setSplitNormal(n) {
  S.split.az = Math.atan2(n.y, n.x) / DEG;
  S.split.el = Math.asin(clamp(n.z, -1, 1)) / DEG;
}
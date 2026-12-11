import { S, stats } from './state.js';
import { V3, AX, DEG, aa, clamp } from './util.js';
import { LIG, LIGS, SDFR, INS } from './ctx.js';

// ------------------------------------------------------------------ split plane
export function splitN() {
  const a = S.split.az * DEG, e = S.split.el * DEG;
  return V3(Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e));
}
// The point the plane's offset is measured from: the selected ligand's centre, or the centre that was
// selected when the selection last changed. Freezing it there means that switching ligands never moves the
// plane or the magnets on it; presets and the automatic search re-anchor it (anchor = null).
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
export function volumeFraction(n, d) {
  let c = 0;
  for (let i = 0; i < INS.length; i += 3) if (INS[i] * n.x + INS[i + 1] * n.y + INS[i + 2] * n.z <= d) c++;
  return c / (INS.length / 3);
}

// Worst clearance (angstrom) while the ligand vertices that lie inside their half are pulled out along that
// half's outward normal (sign = +1 for A along +n, -1 for B along -n), and the resting clearance of those
// vertices. Vertices already beyond the plane are unconstrained.
function pullOut(lp, count, n, d, sign, dR, step) {
  let bound = Infinity, worst = Infinity;
  for (let i = 0; i < count; i++) {
    const x = lp[3 * i], y = lp[3 * i + 1], z = lp[3 * i + 2], s = x * n.x + y * n.y + z * n.z;
    const tExit = sign > 0 ? d - s : s - d;
    if (tExit <= 0) continue;
    let w = SDFR.at(x, y, z) + dR;
    if (w < bound) bound = w;
    const K = Math.ceil(tExit / step);
    for (let k = 1; k <= K; k++) {
      const t = Math.min(k * step, tExit);
      const cl = SDFR.at(x + sign * n.x * t, y + sign * n.y * t, z + sign * n.z * t) + dR;
      if (cl < w) w = cl;
    }
    if (w < worst) worst = w;
  }
  return { bound, worst };
}

// Can every ligand be put into its half? A ligand belongs to the half that holds its centre and is pulled
// out along that half's outward normal; it is insertable when the path is not worse than the resting pose.
export function pathCheck() {
  const sp = S.split;
  if (!sp.on) {
    stats.path = stats.bound = null; stats.fracA = 0.5;
    for (const o of stats.lig) { o.path = o.bound = null; o.insertable = null; o.cut = false; }
    return;
  }
  const n = splitN(), d = splitD(), dR = aa(S.pocketOffset), step = 0.25;
  for (let k = 0; k < LIGS.length; k++) {
    const L = LIGS[k], lp = L.geo.attributes.position.array, o = stats.lig[k] || (stats.lig[k] = {});
    const inA = L.c.x * n.x + L.c.y * n.y + L.c.z * n.z <= d, { bound, worst } = pullOut(lp, L.n, n, d, inA ? 1 : -1, dR, step);
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < L.n; i++) { const s = lp[3 * i] * n.x + lp[3 * i + 1] * n.y + lp[3 * i + 2] * n.z - d; if (s < lo) lo = s; if (s > hi) hi = s; }
    o.side = inA ? 'A' : 'B';
    o.path = worst === Infinity ? null : worst * S.scale;
    o.bound = bound === Infinity ? null : bound * S.scale;
    o.insertable = o.path === null || !(o.path < -0.005 && o.path < o.bound - 0.05 * S.scale);
    o.cut = lo < -0.3 && hi > 0.3;          // the plane passes through the ligand
  }
  const sel = stats.lig[S.sel];
  stats.path = sel ? sel.path : null; stats.bound = sel ? sel.bound : null;
  stats.fracA = volumeFraction(n, d);
}

// Best direction for a plane through the selected ligand's centre. Other ligands that cannot be put into
// their half cost 30 points each; a ligand the plane passes through costs nothing.
export function searchSplit() {
  const N = 480, step = 0.5, dR = aa(S.pocketOffset), c = LIG.c, nv = V3(0, 0, 0);
  const ref = LIG.geo.attributes.position.array, others = LIGS.filter((L, k) => k !== S.sel);
  let best = null;
  for (let q = 0; q < N; q++) {
    const z = 1 - 2 * (q + 0.5) / N, r = Math.sqrt(Math.max(0, 1 - z * z)), ph = q * 2.399963229728653;
    const n = nv.set(r * Math.cos(ph), r * Math.sin(ph), z), d = c.x * n.x + c.y * n.y + c.z * n.z;
    const a = pullOut(ref, LIG.n, n, d, 1, dR, step);
    if (a.worst === Infinity) continue;
    const frac = volumeFraction(n, d), feasible = a.worst >= a.bound - 0.05;
    let blocked = 0;
    for (const L of others) {
      const inA = L.c.x * n.x + L.c.y * n.y + L.c.z * n.z <= d, b = pullOut(L.geo.attributes.position.array, L.n, n, d, inA ? 1 : -1, dR, step);
      if (b.worst < b.bound - 0.05) blocked++;
    }
    const score = (feasible ? 100 : 0) + Math.min(a.worst, 1) - 0.6 * Math.abs(frac - 0.5) - 30 * blocked;
    if (!best || score > best.score) best = { score, nx: n.x, ny: n.y, nz: n.z, worst: a.worst, frac, feasible, blocked };
  }
  return best;
}

export function setSplitNormal(n) {
  S.split.az = Math.atan2(n.y, n.x) / DEG;
  S.split.el = Math.asin(clamp(n.z, -1, 1)) / DEG;
}
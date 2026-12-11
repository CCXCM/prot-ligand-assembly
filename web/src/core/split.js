import { S, stats } from './state.js';
import { V3, AX, DEG, aa, clamp } from './util.js';
import { LIG, SDFR, INS } from './ctx.js';

// ------------------------------------------------------------------ split plane
export function splitN() {
  const a = S.split.az * DEG, e = S.split.el * DEG;
  return V3(Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e));
}
export function splitD() { return LIG.c.dot(splitN()) + aa(S.split.off); }
export function planeBasis(n) {
  const t1 = V3().crossVectors(n, Math.abs(n.z) < 0.9 ? AX.Z : AX.X).normalize();
  return [t1, V3().crossVectors(n, t1)];
}
export function volumeFraction(n, d) {
  let c = 0;
  for (let i = 0; i < INS.length; i += 3) if (INS[i] * n.x + INS[i + 1] * n.y + INS[i + 2] * n.z <= d) c++;
  return c / (INS.length / 3);
}

// worst clearance while the ligand is pulled out of half A along +n
export function pathCheck() {
  const sp = S.split;
  if (!sp.on) { stats.path = stats.bound = null; stats.fracA = 0.5; return; }
  const n = splitN(), d = splitD(), dR = aa(S.pocketOffset), step = 0.25;
  const lp = LIG.geo.attributes.position.array;
  let bound = Infinity, worst = Infinity;
  for (let i = 0; i < LIG.n; i++) {
    const x = lp[3 * i], y = lp[3 * i + 1], z = lp[3 * i + 2];
    const tExit = d - (x * n.x + y * n.y + z * n.z);
    if (tExit <= 0) continue;
    let w = SDFR.at(x, y, z) + dR;
    if (w < bound) bound = w;
    const K = Math.ceil(tExit / step);
    for (let k = 1; k <= K; k++) {
      const t = Math.min(k * step, tExit);
      const cl = SDFR.at(x + n.x * t, y + n.y * t, z + n.z * t) + dR;
      if (cl < w) w = cl;
    }
    if (w < worst) worst = w;
  }
  stats.path = worst === Infinity ? null : worst * S.scale;
  stats.bound = bound === Infinity ? null : bound * S.scale;
  stats.fracA = volumeFraction(n, d);
}

export function searchSplit() {
  const N = 480, step = 0.5, dR = aa(S.pocketOffset), c = LIG.c;
  const lp = LIG.geo.attributes.position.array, nv = V3(0, 0, 0);
  let best = null;
  for (let q = 0; q < N; q++) {
    const z = 1 - 2 * (q + 0.5) / N, r = Math.sqrt(Math.max(0, 1 - z * z)), ph = q * 2.399963229728653;
    const nx = r * Math.cos(ph), ny = r * Math.sin(ph), nz = z;
    const d = c.x * nx + c.y * ny + c.z * nz;
    let bound = Infinity, worst = Infinity;
    for (let i = 0; i < LIG.n; i++) {
      const x = lp[3 * i], y = lp[3 * i + 1], zz = lp[3 * i + 2];
      const tExit = d - (x * nx + y * ny + zz * nz);
      if (tExit <= 0) continue;
      let w = SDFR.at(x, y, zz) + dR;
      if (w < bound) bound = w;
      const K = Math.ceil(tExit / step);
      for (let k = 1; k <= K; k++) {
        const t = Math.min(k * step, tExit);
        const cl = SDFR.at(x + nx * t, y + ny * t, zz + nz * t) + dR;
        if (cl < w) w = cl;
      }
      if (w < worst) worst = w;
    }
    if (worst === Infinity) continue;
    const frac = volumeFraction(nv.set(nx, ny, nz), d);
    const feasible = worst >= bound - 0.05;
    const score = (feasible ? 100 : 0) + Math.min(worst, 1) - 0.6 * Math.abs(frac - 0.5);
    if (!best || score > best.score) best = { score, nx, ny, nz, worst, frac, feasible };
  }
  return best;
}

export function setSplitNormal(n) {
  S.split.az = Math.atan2(n.y, n.x) / DEG;
  S.split.el = Math.asin(clamp(n.z, -1, 1)) / DEG;
}
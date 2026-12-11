import * as THREE from 'three';
import { S, stats } from './state.js';
import { clamp, smooth, aa, DEG } from './util.js';
import { LIG, REC, SDFR, SDFL, C, hooks } from './ctx.js';
import { splitN, splitD } from './split.js';

// ------------------------------------------------------------------ fit
export function ligSdfAt(x, y, z) {
  const s = S.ligScale, c = LIG.c, R = LIG.poseR, T = LIG.poseT;
  const dx = x - c.x - T[0], dy = y - c.y - T[1], dz = z - c.z - T[2];
  const lx = c.x + R[0] * dx + R[3] * dy + R[6] * dz, ly = c.y + R[1] * dx + R[4] * dy + R[7] * dz, lz = c.z + R[2] * dx + R[5] * dy + R[8] * dz;
  return s * SDFL.at(c.x + (lx - c.x) / s, c.y + (ly - c.y) / s, c.z + (lz - c.z) / s) + aa(S.ligOffset);
}

export function updatePose() {
  const e = new THREE.Euler(S.pose.r[0] * DEG, S.pose.r[1] * DEG, S.pose.r[2] * DEG, 'XYZ');
  LIG.poseQ = new THREE.Quaternion().setFromEuler(e);
  const m = new THREE.Matrix4().makeRotationFromEuler(e).elements;                 // column-major
  LIG.poseR = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];         // row-major
  LIG.poseT = S.pose.t.map(aa);
}

export function updateFit() {
  updatePose();
  const s = S.ligScale, dL = aa(S.ligOffset), dR = aa(S.pocketOffset), c = LIG.c, R = LIG.poseR, T = LIG.poseT;
  const lp = LIG.geo.attributes.position.array, ln = LIG.nrm, lb = LIG.base, lnr = LIG.geo.attributes.normal.array;
  let minC = Infinity, tight = 0, contact = 0, buried = 0;
  for (let i = 0; i < LIG.n; i++) {
    const i3 = 3 * i, nx = ln[i3], ny = ln[i3 + 1], nz = ln[i3 + 2];
    // fit adjustments in the ligand's own frame, then the manual rigid pose about its centre
    const dx = s * (lb[i3] - c.x) - dL * nx, dy = s * (lb[i3 + 1] - c.y) - dL * ny, dz = s * (lb[i3 + 2] - c.z) - dL * nz;
    const x = c.x + R[0] * dx + R[1] * dy + R[2] * dz + T[0];
    const y = c.y + R[3] * dx + R[4] * dy + R[5] * dz + T[1];
    const z = c.z + R[6] * dx + R[7] * dy + R[8] * dz + T[2];
    lp[i3] = x; lp[i3 + 1] = y; lp[i3 + 2] = z;
    lnr[i3] = R[0] * nx + R[1] * ny + R[2] * nz; lnr[i3 + 1] = R[3] * nx + R[4] * ny + R[5] * nz; lnr[i3 + 2] = R[6] * nx + R[7] * ny + R[8] * nz;
    const cl = SDFR.at(x, y, z) + dR;
    LIG.clear[i] = cl;
    if (cl < minC) minC = cl;
    if (cl * S.scale < S.target) tight++;
    if (cl < 1.0) contact++;
    if (cl < 2.0) buried++;
  }
  LIG.geo.attributes.position.needsUpdate = true;
  LIG.geo.attributes.normal.needsUpdate = true;
  LIG.geo.computeBoundingSphere();
  stats.minClear = minC * S.scale;
  stats.tight = tight / LIG.n;
  stats.contact = contact / LIG.n;
  stats.buried = buried / LIG.n;

  const rp = REC.geo.attributes.position.array, rn = REC.nrm, rb = REC.base, rc = REC.col;
  const show = S.showColor, tgt = S.target;
  const br = C.rec.r, bg = C.rec.g, bb = C.rec.b;
  const kr = C.bad.r, kg = C.bad.g, kb = C.bad.b, wr = C.warn.r, wg = C.warn.g, wb = C.warn.b;
  for (let j = 0; j < REC.n; j++) {
    const x = rb[3 * j] - dR * rn[3 * j], y = rb[3 * j + 1] - dR * rn[3 * j + 1], z = rb[3 * j + 2] - dR * rn[3 * j + 2];
    rp[3 * j] = x; rp[3 * j + 1] = y; rp[3 * j + 2] = z;
    let r = br, g = bg, b = bb;
    if (show) {
      const dl = ligSdfAt(x, y, z) * S.scale;
      if (dl < tgt * 2.5) {
        const w2 = 1 - smooth(tgt, tgt * 2.5, dl), t = clamp(dl / tgt, 0, 1);
        r = br + (kr + (wr - kr) * t - br) * w2;
        g = bg + (kg + (wg - kg) * t - bg) * w2;
        b = bb + (kb + (wb - kb) * t - bb) * w2;
      }
    }
    rc[3 * j] = r; rc[3 * j + 1] = g; rc[3 * j + 2] = b;
  }
  REC.geo.attributes.position.needsUpdate = true;
  REC.geo.attributes.color.needsUpdate = true;
  colorLigand();
}

// ligand colours follow the travel slider: points already clear of half A are unconstrained
export function colorLigand() {
  const sp = S.split, n = splitN(), d = splitD();
  const trav = sp.on ? aa(sp.travel) : 0, dR = aa(S.pocketOffset), show = S.showColor, tgt = S.target;
  const lim = !sp.on ? Infinity : sp.showB ? d + aa(sp.explode) : d;
  const lc = LIG.col, lp = LIG.geo.attributes.position.array;
  const lr = C.lig.r, lg = C.lig.g, lb = C.lig.b;
  const kr = C.bad.r, kg = C.bad.g, kb = C.bad.b, wr = C.warn.r, wg = C.warn.g, wb = C.warn.b;
  for (let i = 0; i < LIG.n; i++) {
    const x = lp[3 * i] + n.x * trav, y = lp[3 * i + 1] + n.y * trav, z = lp[3 * i + 2] + n.z * trav;
    let r = lr, g = lg, b = lb;
    if (show && x * n.x + y * n.y + z * n.z <= lim) {
      const cl = (SDFR.at(x, y, z) + dR) * S.scale;
      if (cl < tgt * 2.5) {
        const w = 1 - smooth(tgt, tgt * 2.5, cl), t = clamp(cl / tgt, 0, 1);
        r = lr + (kr + (wr - kr) * t - lr) * w;
        g = lg + (kg + (wg - kg) * t - lg) * w;
        b = lb + (kb + (wb - kb) * t - lb) * w;
      }
    }
    lc[3 * i] = r; lc[3 * i + 1] = g; lc[3 * i + 2] = b;
  }
  LIG.geo.attributes.color.needsUpdate = true;
}

export function solveFit(mode) {
  if (!LIG.geo) return;
  for (let it = 0; it < 8; it++) {
    updateFit();
    const need = S.target - stats.minClear;
    if (Math.abs(need) < 0.004) break;
    if (mode === 'pocket') S.pocketOffset = clamp(S.pocketOffset + need, 0, 2);
    else if (mode === 'lig') S.ligOffset = clamp(S.ligOffset + need * 1.15, 0, 1.5);
    else { S.pocketOffset = clamp(S.pocketOffset + need * 0.55, 0, 2); S.ligOffset = clamp(S.ligOffset + need * 0.55, 0, 1.5); }
  }
  hooks.refresh();
}
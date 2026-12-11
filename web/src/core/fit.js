import * as THREE from 'three';
import { S, stats } from './state.js';
import { clamp, smooth, aa, DEG } from './util.js';
import { LIGS, REC, SDFR, C, hooks } from './ctx.js';
import { splitN, splitD } from './split.js';

// ------------------------------------------------------------------ fit
// Signed distance to ligand k, evaluated in that ligand's own frame (fit scale / offset and manual pose
// undone). k defaults to the selected ligand.
export function ligSdfAt(x, y, z, k = S.sel) {
  const L = LIGS[k], st = S.ligands[k];
  if (!L || !st) return 8;
  const s = st.scale, c = L.c, R = L.poseR, T = L.poseT;
  const dx = x - c.x - T[0], dy = y - c.y - T[1], dz = z - c.z - T[2];
  const lx = c.x + R[0] * dx + R[3] * dy + R[6] * dz, ly = c.y + R[1] * dx + R[4] * dy + R[7] * dz, lz = c.z + R[2] * dx + R[5] * dy + R[8] * dz;
  return s * L.sdf.at(c.x + (lx - c.x) / s, c.y + (ly - c.y) / s, c.z + (lz - c.z) / s) + aa(st.offset);
}

export function updatePose(k = S.sel) {
  const L = LIGS[k], p = S.ligands[k].pose;
  const e = new THREE.Euler(p.r[0] * DEG, p.r[1] * DEG, p.r[2] * DEG, 'XYZ');
  L.poseQ = new THREE.Quaternion().setFromEuler(e);
  const m = new THREE.Matrix4().makeRotationFromEuler(e).elements;                 // column-major
  L.poseR = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];         // row-major
  L.poseT = p.t.map(aa);
}

// Move ligand k to its fitted, posed position and measure its clearance to the receptor.
function fitLigand(k) {
  const L = LIGS[k], st = S.ligands[k], dR = aa(S.pocketOffset);
  const s = st.scale, dL = aa(st.offset), c = L.c, R = L.poseR, T = L.poseT;
  const lp = L.geo.attributes.position.array, ln = L.nrm, lb = L.base, lnr = L.geo.attributes.normal.array;
  let minC = Infinity, tight = 0, contact = 0, buried = 0;
  for (let i = 0; i < L.n; i++) {
    const i3 = 3 * i, nx = ln[i3], ny = ln[i3 + 1], nz = ln[i3 + 2];
    // fit adjustments in the ligand's own frame, then the manual rigid pose about its centre
    const dx = s * (lb[i3] - c.x) - dL * nx, dy = s * (lb[i3 + 1] - c.y) - dL * ny, dz = s * (lb[i3 + 2] - c.z) - dL * nz;
    const x = c.x + R[0] * dx + R[1] * dy + R[2] * dz + T[0];
    const y = c.y + R[3] * dx + R[4] * dy + R[5] * dz + T[1];
    const z = c.z + R[6] * dx + R[7] * dy + R[8] * dz + T[2];
    lp[i3] = x; lp[i3 + 1] = y; lp[i3 + 2] = z;
    lnr[i3] = R[0] * nx + R[1] * ny + R[2] * nz; lnr[i3 + 1] = R[3] * nx + R[4] * ny + R[5] * nz; lnr[i3 + 2] = R[6] * nx + R[7] * ny + R[8] * nz;
    const cl = SDFR.at(x, y, z) + dR;
    L.clear[i] = cl;
    if (cl < minC) minC = cl;
    if (cl * S.scale < S.target) tight++;
    if (cl < 1.0) contact++;
    if (cl < 2.0) buried++;
  }
  L.geo.attributes.position.needsUpdate = true;
  L.geo.attributes.normal.needsUpdate = true;
  L.geo.computeBoundingSphere();
  const o = stats.lig[k] || (stats.lig[k] = {});
  o.minClear = minC * S.scale; o.tight = tight / L.n; o.contact = contact / L.n; o.buried = buried / L.n;
}

export function updateFit() {
  for (let k = 0; k < LIGS.length; k++) { updatePose(k); fitLigand(k); }

  // receptor: pocket offset, and colouring by the distance to the nearest ligand
  const dR = aa(S.pocketOffset), rp = REC.geo.attributes.position.array, rn = REC.nrm, rb = REC.base, rc = REC.col;
  const show = S.showColor, tgt = S.target;
  const br = C.rec.r, bg = C.rec.g, bb = C.rec.b;
  const kr = C.bad.r, kg = C.bad.g, kb = C.bad.b, wr = C.warn.r, wg = C.warn.g, wb = C.warn.b;
  for (let j = 0; j < REC.n; j++) {
    const x = rb[3 * j] - dR * rn[3 * j], y = rb[3 * j + 1] - dR * rn[3 * j + 1], z = rb[3 * j + 2] - dR * rn[3 * j + 2];
    rp[3 * j] = x; rp[3 * j + 1] = y; rp[3 * j + 2] = z;
    let r = br, g = bg, b = bb;
    if (show) {
      let dl = Infinity;
      for (let k = 0; k < LIGS.length; k++) { const v = ligSdfAt(x, y, z, k) * S.scale; if (v < dl) dl = v; }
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
  for (let k = 0; k < LIGS.length; k++) colorLigand(k);

  // summary: the worst clearance over all ligands; the fractions are the selected ligand's
  let worst = Infinity;
  for (let k = 0; k < LIGS.length; k++) worst = Math.min(worst, stats.lig[k].minClear);
  const sel = stats.lig[S.sel] || {};
  stats.minClear = LIGS.length ? worst : 0;
  stats.tight = sel.tight || 0; stats.contact = sel.contact || 0; stats.buried = sel.buried || 0;
}

// ligand colours follow the travel slider: points already clear of half A are unconstrained
export function colorLigand(k = S.sel) {
  const L = LIGS[k];
  if (!L) return;
  const sp = S.split, n = splitN(), d = splitD();
  const trav = sp.on ? aa(sp.travel) : 0, dR = aa(S.pocketOffset), show = S.showColor, tgt = S.target;
  const lim = !sp.on ? Infinity : sp.showB ? d + aa(sp.explode) : d;
  const lc = L.col, lp = L.geo.attributes.position.array;
  const lr = L.tint.r, lg = L.tint.g, lb = L.tint.b;
  const kr = C.bad.r, kg = C.bad.g, kb = C.bad.b, wr = C.warn.r, wg = C.warn.g, wb = C.warn.b;
  for (let i = 0; i < L.n; i++) {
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
  L.geo.attributes.color.needsUpdate = true;
}

// reach the target clearance for the selected ligand: enlarge the pocket, shrink the ligand, or share it
export function solveFit(mode) {
  if (!LIGS.length) return;
  const st = S.ligands[S.sel];
  for (let it = 0; it < 8; it++) {
    updateFit();
    const need = S.target - stats.lig[S.sel].minClear;
    if (Math.abs(need) < 0.004) break;
    if (mode === 'pocket') S.pocketOffset = clamp(S.pocketOffset + need, 0, 2);
    else if (mode === 'lig') st.offset = clamp(st.offset + need * 1.15, 0, 1.5);
    else { S.pocketOffset = clamp(S.pocketOffset + need * 0.55, 0, 2); st.offset = clamp(st.offset + need * 0.55, 0, 1.5); }
  }
  hooks.refresh();
}
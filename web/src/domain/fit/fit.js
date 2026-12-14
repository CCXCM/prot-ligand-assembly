import * as THREE from 'three';
import { clamp, smooth, aa, DEG } from '../units.js';
import { COLORS } from '../palette.js';

// Fit computations for the receptor/ligand pair. Every function takes explicit state/runtime
// objects; the fit functions mutate the runtime geometry buffers in place, exactly like the legacy
// implementation, and return plain stats objects.

/**
 * Signed distance to a ligand in its own frame (fit scale / offset and manual pose undone).
 * @param {object} lig runtime ligand { c, poseR, poseT, sdf }
 * @param {{scale:number, offset:number}} ligState fit state for the ligand
 * @param {number} scale project scale (mm per angstrom)
 */
export function ligSdfAt(lig, ligState, scale, x, y, z) {
  if (!lig || !ligState) return 8;
  const s = ligState.scale, c = lig.c, R = lig.poseR, T = lig.poseT;
  const dx = x - c.x - T[0], dy = y - c.y - T[1], dz = z - c.z - T[2];
  const lx = c.x + R[0] * dx + R[3] * dy + R[6] * dz, ly = c.y + R[1] * dx + R[4] * dy + R[7] * dz, lz = c.z + R[2] * dx + R[5] * dy + R[8] * dz;
  return s * lig.sdf.at(c.x + (lx - c.x) / s, c.y + (ly - c.y) / s, c.z + (lz - c.z) / s) + aa(ligState.offset, scale);
}

/** Update the rotational/translational pose matrices of one ligand from its state pose (mm/degrees). */
export function updatePose(lig, ligState, scale) {
  const p = ligState.pose;
  const e = new THREE.Euler(p.r[0] * DEG, p.r[1] * DEG, p.r[2] * DEG, 'XYZ');
  lig.poseQ = new THREE.Quaternion().setFromEuler(e);
  const m = new THREE.Matrix4().makeRotationFromEuler(e).elements;                 // column-major
  lig.poseR = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];         // row-major
  lig.poseT = p.t.map((v) => aa(v, scale));
}

/**
 * Move ligand to its fitted, posed position and measure its clearance to the receptor.
 * @returns {{minClear:number, tight:number, contact:number, buried:number}}
 */
export function fitLigand(lig, ligState, receptor, scale, target, pocketOffset) {
  const dR = aa(pocketOffset, scale);
  const s = ligState.scale, dL = aa(ligState.offset, scale), c = lig.c, R = lig.poseR, T = lig.poseT;
  const lp = lig.geo.attributes.position.array, ln = lig.normals, lb = lig.base, lnr = lig.geo.attributes.normal.array;
  let minC = Infinity, tight = 0, contact = 0, buried = 0;
  for (let i = 0; i < lig.n; i++) {
    const i3 = 3 * i, nx = ln[i3], ny = ln[i3 + 1], nz = ln[i3 + 2];
    // fit adjustments in the ligand's own frame, then the manual rigid pose about its centre
    const dx = s * (lb[i3] - c.x) - dL * nx, dy = s * (lb[i3 + 1] - c.y) - dL * ny, dz = s * (lb[i3 + 2] - c.z) - dL * nz;
    const x = c.x + R[0] * dx + R[1] * dy + R[2] * dz + T[0];
    const y = c.y + R[3] * dx + R[4] * dy + R[5] * dz + T[1];
    const z = c.z + R[6] * dx + R[7] * dy + R[8] * dz + T[2];
    lp[i3] = x; lp[i3 + 1] = y; lp[i3 + 2] = z;
    lnr[i3] = R[0] * nx + R[1] * ny + R[2] * nz; lnr[i3 + 1] = R[3] * nx + R[4] * ny + R[5] * nz; lnr[i3 + 2] = R[6] * nx + R[7] * ny + R[8] * nz;
    const cl = receptor.sdf.at(x, y, z) + dR;
    lig.clearance[i] = cl;
    if (cl < minC) minC = cl;
    if (cl * scale < target) tight++;
    if (cl < 1.0) contact++;
    if (cl < 2.0) buried++;
  }
  lig.geo.attributes.position.needsUpdate = true;
  lig.geo.attributes.normal.needsUpdate = true;
  lig.geo.computeBoundingSphere();
  return { minClear: minC * scale, tight: tight / lig.n, contact: contact / lig.n, buried: buried / lig.n };
}

/** Ligand surface coloured by its clearance to the receptor at rest. */
export function colorLigand(lig, receptor, scale, target, pocketOffset, showColor) {
  if (!lig) return;
  const dR = aa(pocketOffset, scale);
  const lc = lig.colors, lp = lig.positions;
  const lr = lig.tint.r, lg = lig.tint.g, lb = lig.tint.b;
  const kr = COLORS.bad.r, kg = COLORS.bad.g, kb = COLORS.bad.b, wr = COLORS.warn.r, wg = COLORS.warn.g, wb = COLORS.warn.b;
  for (let i = 0; i < lig.n; i++) {
    let r = lr, g = lg, b = lb;
    if (showColor) {
      const cl = (receptor.sdf.at(lp[3 * i], lp[3 * i + 1], lp[3 * i + 2]) + dR) * scale;
      if (cl < target * 2.5) {
        const w = 1 - smooth(target, target * 2.5, cl), t = clamp(cl / target, 0, 1);
        r = lr + (kr + (wr - kr) * t - lr) * w;
        g = lg + (kg + (wg - kg) * t - lg) * w;
        b = lb + (kb + (wb - kb) * t - lb) * w;
      }
    }
    lc[3 * i] = r; lc[3 * i + 1] = g; lc[3 * i + 2] = b;
  }
  lig.geo.attributes.color.needsUpdate = true;
}

/**
 * Recompute poses, fitted positions/normals, clearances and vertex colouring for all ligands and
 * the receptor. Mutates runtime geometry buffers and returns the fit stats used by `app.derived.fit`.
 * @returns {{minClear:number, tight:number, contact:number, buried:number, ligands: Array<object>}}
 */
export function updateFit(runtime, state) {
  const fit = state.project.fit;
  const scale = fit.scale, target = fit.target, pocketOffset = fit.pocketOffset;
  const ligands = runtime.ligands;
  const ligStats = [];
  for (let k = 0; k < ligands.length; k++) {
    const L = ligands[k], st = fit.ligands[k];
    updatePose(L, st, scale);
    ligStats.push(fitLigand(L, st, runtime.receptor, scale, target, pocketOffset));
  }

  // receptor: pocket offset, and colouring by the distance to the nearest ligand
  const dR = aa(pocketOffset, scale), rec = runtime.receptor;
  const rp = rec.positions, rn = rec.normals, rb = rec.base, rc = rec.colors;
  const show = state.view ? state.view.showColor !== false : true;
  const br = COLORS.rec.r, bg = COLORS.rec.g, bb = COLORS.rec.b;
  const kr = COLORS.bad.r, kg = COLORS.bad.g, kb = COLORS.bad.b, wr = COLORS.warn.r, wg = COLORS.warn.g, wb = COLORS.warn.b;
  for (let j = 0; j < rec.n; j++) {
    const x = rb[3 * j] - dR * rn[3 * j], y = rb[3 * j + 1] - dR * rn[3 * j + 1], z = rb[3 * j + 2] - dR * rn[3 * j + 2];
    rp[3 * j] = x; rp[3 * j + 1] = y; rp[3 * j + 2] = z;
    let r = br, g = bg, b = bb;
    if (show) {
      let dl = Infinity;
      for (let k = 0; k < ligands.length; k++) { const v = ligSdfAt(ligands[k], fit.ligands[k], scale, x, y, z) * scale; if (v < dl) dl = v; }
      if (dl < target * 2.5) {
        const w2 = 1 - smooth(target, target * 2.5, dl), t = clamp(dl / target, 0, 1);
        r = br + (kr + (wr - kr) * t - br) * w2;
        g = bg + (kg + (wg - kg) * t - bg) * w2;
        b = bb + (kb + (wb - kb) * t - bb) * w2;
      }
    }
    rc[3 * j] = r; rc[3 * j + 1] = g; rc[3 * j + 2] = b;
  }
  rec.geo.attributes.position.needsUpdate = true;
  rec.geo.attributes.color.needsUpdate = true;
  for (let k = 0; k < ligands.length; k++) colorLigand(ligands[k], rec, scale, target, pocketOffset, show);

  // summary: the worst clearance over all ligands; the fractions are the selected ligand's
  let worst = Infinity;
  for (let k = 0; k < ligStats.length; k++) worst = Math.min(worst, ligStats[k].minClear);
  const selected = clamp(Math.round(state.session ? state.session.selectedLigand || 0 : 0), 0, Math.max(0, ligands.length - 1));
  const sel = ligStats[selected] || {};
  return {
    minClear: ligands.length ? worst : 0,
    tight: sel.tight || 0, contact: sel.contact || 0, buried: sel.buried || 0,
    ligands: ligStats,
  };
}

/**
 * Plan a fit adjustment for the selected ligand: enlarge the pocket ('pocket'), shrink the ligand
 * ('lig') or share it ('half', default). Does not mutate `state`; iterates with a temporary fit state
 * and returns { selected, pocketOffset, ligandOffset, stats }.
 */
export function solveFitPlan(runtime, state, mode) {
  if (!runtime || !runtime.ligands.length) return null;
  const selected = clamp(Math.round(state.session ? state.session.selectedLigand || 0 : 0), 0, runtime.ligands.length - 1);
  const fit = state.project.fit;
  const tempFit = {
    ...fit,
    ligands: fit.ligands.map((st) => ({ ...st, pose: { t: st.pose.t.slice(), r: st.pose.r.slice() } })),
  };
  const tempState = { ...state, project: { ...state.project, fit: tempFit } };
  let stats = null;
  for (let it = 0; it < 8; it++) {
    stats = updateFit(runtime, tempState);
    const selStats = stats.ligands[selected] || { minClear: 0 };
    const need = tempFit.target - selStats.minClear;
    if (Math.abs(need) < 0.004) break;
    if (mode === 'pocket') tempFit.pocketOffset = clamp(tempFit.pocketOffset + need, 0, 2);
    else if (mode === 'lig') tempFit.ligands[selected].offset = clamp(tempFit.ligands[selected].offset + need * 1.15, 0, 1.5);
    else { tempFit.pocketOffset = clamp(tempFit.pocketOffset + need * 0.55, 0, 2); tempFit.ligands[selected].offset = clamp(tempFit.ligands[selected].offset + need * 0.55, 0, 1.5); }
  }
  return { selected, pocketOffset: tempFit.pocketOffset, ligandOffset: tempFit.ligands[selected].offset, stats };
}

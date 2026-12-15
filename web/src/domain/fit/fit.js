import * as THREE from 'three';
import { clamp, smooth, aa, DEG } from '../units.js';
import { COLORS } from '../palette.js';
import { applyTrim, TRIM_DEFAULTS } from './trim.js';

// Fit computations for the receptor/ligand pair. Every function takes explicit state/runtime
// objects; the fit functions mutate the runtime geometry buffers in place, exactly like the legacy
// implementation, and return plain stats objects. Round 3 adds colour modes and local trim.

const COLOR_MODES = ['clearance', 'part', 'mono'];
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Resolve the effective colour mode from state.view.colorMode (invalid/missing defaults to clearance). */
export function resolveColorMode(view) {
  const mode = view && typeof view.colorMode === 'string' ? view.colorMode : null;
  return COLOR_MODES.includes(mode) ? mode : 'clearance';
}

function resolveModeParam(colorMode) {
  return typeof colorMode === 'string' && COLOR_MODES.includes(colorMode) ? colorMode : 'clearance';
}

function trimSettings(trim) {
  const t = trim && typeof trim === 'object' ? trim : TRIM_DEFAULTS;
  return {
    enabled: !!t.enabled,
    receptorShare: clamp(isNum(t.receptorShare) ? t.receptorShare : TRIM_DEFAULTS.receptorShare, 0, 1),
    fillet: clamp(isNum(t.fillet) ? t.fillet : TRIM_DEFAULTS.fillet, 0, 5),
  };
}

function ligandTrimSettings(fit) {
  const list = fit && Array.isArray(fit.ligands) ? fit.ligands : [];
  return list.map((st) => trimSettings(st && st.trim));
}

function disabledTrimSummary(settings) {
  return {
    active: false, receptorVertices: 0, ligandVertices: 0, maxReceptorMm: 0, maxLigandMm: 0,
    ligands: settings.map((s) => ({
      active: false, receptorShare: s.receptorShare, fillet: s.fillet,
      receptorVertices: 0, ligandVertices: 0, maxReceptorMm: 0, maxLigandMm: 0,
    })),
  };
}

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

/**
 * Ligand surface colouring. colorMode is 'clearance' | 'part' | 'mono'. clearanceOverride is an
 * optional adjusted clearance array in angstrom (trim fit).
 */
export function colorLigand(lig, receptor, scale, target, pocketOffset, colorMode, clearanceOverride) {
  if (!lig) return;
  const mode = resolveModeParam(colorMode);
  const lc = lig.colors;
  if (mode === 'mono') {
    const mr = COLORS.mono.r, mg = COLORS.mono.g, mb = COLORS.mono.b;
    for (let i = 0; i < lig.n; i++) { lc[3 * i] = mr; lc[3 * i + 1] = mg; lc[3 * i + 2] = mb; }
    lig.geo.attributes.color.needsUpdate = true;
    return;
  }
  const lr = lig.tint.r, lg = lig.tint.g, lb = lig.tint.b;
  if (mode === 'part') {
    for (let i = 0; i < lig.n; i++) { lc[3 * i] = lr; lc[3 * i + 1] = lg; lc[3 * i + 2] = lb; }
    lig.geo.attributes.color.needsUpdate = true;
    return;
  }
  const dR = aa(pocketOffset, scale);
  const lp = lig.positions;
  const kr = COLORS.bad.r, kg = COLORS.bad.g, kb = COLORS.bad.b, wr = COLORS.warn.r, wg = COLORS.warn.g, wb = COLORS.warn.b;
  for (let i = 0; i < lig.n; i++) {
    let r = lr, g = lg, b = lb;
    const cl = clearanceOverride
      ? clearanceOverride[i] * scale
      : (receptor.sdf.at(lp[3 * i], lp[3 * i + 1], lp[3 * i + 2]) + dR) * scale;
    if (cl < target * 2.5) {
      const w = 1 - smooth(target, target * 2.5, cl), t = clamp(cl / target, 0, 1);
      r = lr + (kr + (wr - kr) * t - lr) * w;
      g = lg + (kg + (wg - kg) * t - lg) * w;
      b = lb + (kb + (wb - kb) * t - lb) * w;
    }
    lc[3 * i] = r; lc[3 * i + 1] = g; lc[3 * i + 2] = b;
  }
  lig.geo.attributes.color.needsUpdate = true;
}

/**
 * Recompute poses, fitted positions/normals, clearances and vertex colouring for all ligands and
 * the receptor. Mutates runtime geometry buffers and returns the fit stats used by `app.derived.fit`
 * including the Round-3 trim summary.
 * @returns {{minClear:number, tight:number, contact:number, buried:number, ligands: Array<object>, trim: object}}
 */
export function updateFit(runtime, state) {
  const fit = state.project.fit;
  const scale = fit.scale, target = fit.target, pocketOffset = fit.pocketOffset;
  const ligands = runtime.ligands, rec = runtime.receptor;
  const trims = ligandTrimSettings(fit);
  const anyTrim = trims.some((t) => t.enabled);
  const mode = resolveColorMode(state.view);
  const ligStats = [];
  let trimSummary;

  if (!anyTrim) {
    // ---- exact legacy pipeline when local trim is disabled
    for (let k = 0; k < ligands.length; k++) {
      const L = ligands[k], st = fit.ligands[k];
      updatePose(L, st, scale);
      ligStats.push(fitLigand(L, st, rec, scale, target, pocketOffset));
    }
    if (runtime.trimApplied) {
      // restore rendered receptor normals after a previous trim pass (base normals were never touched)
      rec.geo.attributes.normal.array.set(rec.normals);
      rec.geo.attributes.normal.needsUpdate = true;
      runtime.trimApplied = false;
    }
    runtime.trimCorrection = null;
    const dR = aa(pocketOffset, scale);
    const rp = rec.positions, rn = rec.normals, rb = rec.base, rc = rec.colors;
    const br = COLORS.rec.r, bg = COLORS.rec.g, bb = COLORS.rec.b;
    const mr = COLORS.mono.r, mg = COLORS.mono.g, mb = COLORS.mono.b;
    const kr = COLORS.bad.r, kg = COLORS.bad.g, kb = COLORS.bad.b, wr = COLORS.warn.r, wg = COLORS.warn.g, wb = COLORS.warn.b;
    for (let j = 0; j < rec.n; j++) {
      const x = rb[3 * j] - dR * rn[3 * j], y = rb[3 * j + 1] - dR * rn[3 * j + 1], z = rb[3 * j + 2] - dR * rn[3 * j + 2];
      rp[3 * j] = x; rp[3 * j + 1] = y; rp[3 * j + 2] = z;
      let r = br, g = bg, b = bb;
      if (mode === 'clearance') {
        let dl = Infinity;
        for (let k = 0; k < ligands.length; k++) { const v = ligSdfAt(ligands[k], fit.ligands[k], scale, x, y, z) * scale; if (v < dl) dl = v; }
        if (dl < target * 2.5) {
          const w2 = 1 - smooth(target, target * 2.5, dl), t = clamp(dl / target, 0, 1);
          r = br + (kr + (wr - kr) * t - br) * w2;
          g = bg + (kg + (wg - kg) * t - bg) * w2;
          b = bb + (kb + (wb - kb) * t - bb) * w2;
        }
      } else if (mode === 'mono') {
        r = mr; g = mg; b = mb;
      }
      rc[3 * j] = r; rc[3 * j + 1] = g; rc[3 * j + 2] = b;
    }
    rec.geo.attributes.position.needsUpdate = true;
    rec.geo.attributes.color.needsUpdate = true;
    for (let k = 0; k < ligands.length; k++) colorLigand(ligands[k], rec, scale, target, pocketOffset, mode);
    trimSummary = disabledTrimSummary(trims);
  } else {
    // ---- local trim deformation + approximate adjusted clearance/colour/stats
    for (let k = 0; k < ligands.length; k++) updatePose(ligands[k], fit.ligands[k], scale);
    const trimResult = applyTrim(runtime, state, ligSdfAt);
    for (let k = 0; k < ligands.length; k++) {
      const L = ligands[k], adj = trimResult.ligandClearance[k];
      if (L.clearance && L.clearance.length === L.n) L.clearance.set(adj);
      else L.clearance = Float32Array.from(adj);
      let minC = Infinity, tight = 0, contact = 0, buried = 0;
      for (let i = 0; i < L.n; i++) {
        const cl = adj[i];
        if (cl < minC) minC = cl;
        if (cl * scale < target) tight++;
        if (cl < 1.0) contact++;
        if (cl < 2.0) buried++;
      }
      ligStats.push({ minClear: minC * scale, tight: tight / L.n, contact: contact / L.n, buried: buried / L.n });
    }
    const rc = rec.colors;
    if (mode === 'mono') {
      const mr = COLORS.mono.r, mg = COLORS.mono.g, mb = COLORS.mono.b;
      for (let j = 0; j < rec.n; j++) { rc[3 * j] = mr; rc[3 * j + 1] = mg; rc[3 * j + 2] = mb; }
    } else if (mode === 'part') {
      const br = COLORS.rec.r, bg = COLORS.rec.g, bb = COLORS.rec.b;
      for (let j = 0; j < rec.n; j++) { rc[3 * j] = br; rc[3 * j + 1] = bg; rc[3 * j + 2] = bb; }
    } else {
      const br = COLORS.rec.r, bg = COLORS.rec.g, bb = COLORS.rec.b;
      const kr = COLORS.bad.r, kg = COLORS.bad.g, kb = COLORS.bad.b, wr = COLORS.warn.r, wg = COLORS.warn.g, wb = COLORS.warn.b;
      const cr = trimResult.receptorClearance;
      for (let j = 0; j < rec.n; j++) {
        const dl = cr[j] * scale;
        let r = br, g = bg, b = bb;
        if (dl < target * 2.5) {
          const w2 = 1 - smooth(target, target * 2.5, dl), t = clamp(dl / target, 0, 1);
          r = br + (kr + (wr - kr) * t - br) * w2;
          g = bg + (kg + (wg - kg) * t - bg) * w2;
          b = bb + (kb + (wb - kb) * t - bb) * w2;
        }
        rc[3 * j] = r; rc[3 * j + 1] = g; rc[3 * j + 2] = b;
      }
    }
    rec.geo.attributes.color.needsUpdate = true;
    for (let k = 0; k < ligands.length; k++) {
      colorLigand(ligands[k], rec, scale, target, pocketOffset, mode, mode === 'clearance' ? trimResult.ligandClearance[k] : undefined);
    }
    trimSummary = {
      active: !!trimResult.active,
      receptorVertices: trimResult.receptorVertices, ligandVertices: trimResult.ligandVertices,
      maxReceptorMm: trimResult.maxReceptorMm, maxLigandMm: trimResult.maxLigandMm,
      ligands: (trimResult.ligands || []).map((l) => ({ ...l })),
    };
  }

  // summary: the worst clearance over all ligands; the fractions are the selected ligand's
  let worst = Infinity;
  for (let k = 0; k < ligStats.length; k++) worst = Math.min(worst, ligStats[k].minClear);
  const selected = clamp(Math.round(state.session ? state.session.selectedLigand || 0 : 0), 0, Math.max(0, ligands.length - 1));
  const sel = ligStats[selected] || {};
  return {
    minClear: ligands.length ? worst : 0,
    tight: sel.tight || 0, contact: sel.contact || 0, buried: sel.buried || 0,
    ligands: ligStats, trim: trimSummary,
  };
}

/**
 * Plan a fit adjustment for the selected ligand: enlarge the pocket ('pocket'), shrink the ligand
 * ('lig') or share it ('half', default). Does not mutate `state`; iterates with a temporary fit state
 * (including the trim settings) and returns { selected, pocketOffset, ligandOffset, stats }.
 */
export function solveFitPlan(runtime, state, mode) {
  if (!runtime || !runtime.ligands.length) return null;
  const selected = clamp(Math.round(state.session ? state.session.selectedLigand || 0 : 0), 0, runtime.ligands.length - 1);
  const fit = state.project.fit;
  const tempFit = {
    ...fit,
    ligands: fit.ligands.map((st) => ({
      ...st,
      trim: st.trim ? { ...st.trim } : { ...TRIM_DEFAULTS },
      pose: { t: st.pose.t.slice(), r: st.pose.r.slice() },
    })),
  };
  if ('trim' in tempFit) delete tempFit.trim;
  const tempState = { ...state, project: { ...state.project, fit: tempFit } };
  // The trim-mode solve branch is selected by the selected ligand's trim flag; if that ligand is
  // not trimmed, use the normal fit loop even when other ligands have trim enabled.
  const trimEnabled = !!trimSettings(tempFit.ligands[selected] && tempFit.ligands[selected].trim).enabled;
  let stats = null;
  if (!trimEnabled) {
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
  // With trim active the local root solve already targets the clearance; offsets trade against trim rather
  // than increasing clearance monotonically. Track the best conservative stats point instead of chasing the
  // (margin-reduced) stats target and returning a worse point after the iteration cap.
  let bestStats = null, bestVal = -Infinity;
  let bestPocket = tempFit.pocketOffset, bestLig = tempFit.ligands[selected].offset;
  for (let it = 0; it < 10; it++) {
    stats = updateFit(runtime, tempState);
    const selStats = stats.ligands[selected] || { minClear: 0 };
    if (selStats.minClear > bestVal + 1e-9) {
      bestVal = selStats.minClear; bestStats = stats;
      bestPocket = tempFit.pocketOffset; bestLig = tempFit.ligands[selected].offset;
    }
    const need = tempFit.target - selStats.minClear;
    if (Math.abs(need) < 0.004) break;
    const p0 = tempFit.pocketOffset, o0 = tempFit.ligands[selected].offset;
    if (mode === 'pocket') tempFit.pocketOffset = clamp(p0 + need, 0, 2);
    else if (mode === 'lig') tempFit.ligands[selected].offset = clamp(o0 + need * 1.15, 0, 1.5);
    else { tempFit.pocketOffset = clamp(p0 + need * 0.55, 0, 2); tempFit.ligands[selected].offset = clamp(o0 + need * 0.55, 0, 1.5); }
    if (tempFit.pocketOffset === p0 && tempFit.ligands[selected].offset === o0) break;
  }
  tempFit.pocketOffset = bestPocket;
  tempFit.ligands[selected].offset = bestLig;
  stats = updateFit(runtime, tempState);
  return { selected, pocketOffset: bestPocket, ligandOffset: bestLig, stats: bestStats || stats };
}

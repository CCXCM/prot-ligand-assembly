import { clamp, aa } from '../units.js';

// Local interference-trim fit: deforms receptor/ligand vertices in place along their inward normals
// using SDF root solving with a safety margin, splits displacement between both sides, smooths with a
// graph-diffusion fillet and keeps vertex/triangle counts unchanged. It also builds a receptor trim
// correction field aligned with the receptor SDF grid (used by dowel SDF export) and computes
// conservative effective-SDF clearances for stats/colours.
// All coordinates/clearances inside this module are angstrom; target/safety are passed in mm from fit.

export const TRIM_DEFAULTS = { enabled: false, receptorShare: 0.5, fillet: 1.5 };
export const TRIM_FILTER_ITERATIONS_CAP = 12;
// Extra clearance target (mm) beyond fit.target so real mesh-to-mesh distance clears the requested target
// despite the receptor/ligand SDF grid spacing and discrete triangle interpolation.
export const TRIM_SAFETY_MM = 0.12;
// Conservative subtraction (mm) applied to effective-SDF stats/colours so they never overclaim clearance.
export const TRIM_STATS_MARGIN_MM = 0.10;
const MOVE_EPS = 1e-4;            // A: displacement threshold for stats counts
const CORR_DIFFUSE_PASSES = 2;    // local grid smoothing passes for the receptor/ligand correction fields
const CORR_DIFFUSE_RADIUS = 2;    // cells around the splatted correction bbox

function isNum(v) { return typeof v === 'number' && Number.isFinite(v); }

/** Build a CSR vertex adjacency (unique undirected mesh edges) and average edge length from a geometry. */
export function buildAdjacency(geo) {
  const pos = geo.attributes.position.array, n = pos.length / 3;
  const idxAttr = geo.index, idx = idxAttr && idxAttr.array ? idxAttr.array : null;
  const nT = idx ? (idx.length / 3) | 0 : (n / 3) | 0;
  const edgeSet = new Set();
  let sumEdge = 0;
  const addEdge = (a, b) => {
    if (a === b) return;
    const lo = a < b ? a : b, hi = a < b ? b : a;
    const key = lo * n + hi;
    if (edgeSet.has(key)) return;
    edgeSet.add(key);
    const ax = pos[3 * lo], ay = pos[3 * lo + 1], az = pos[3 * lo + 2];
    const bx = pos[3 * hi], by = pos[3 * hi + 1], bz = pos[3 * hi + 2];
    sumEdge += Math.hypot(ax - bx, ay - by, az - bz);
  };
  for (let t = 0; t < nT; t++) {
    const a = idx ? idx[3 * t] : 3 * t, b = idx ? idx[3 * t + 1] : 3 * t + 1, c = idx ? idx[3 * t + 2] : 3 * t + 2;
    addEdge(a, b); addEdge(b, c); addEdge(c, a);
  }
  const E = edgeSet.size;
  const deg = new Int32Array(n), eu = new Int32Array(E), ev = new Int32Array(E);
  let e = 0;
  for (const key of edgeSet) {
    const a = Math.floor(key / n), b = key - a * n;
    eu[e] = a; ev[e] = b; deg[a]++; deg[b]++; e++;
  }
  const offsets = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) offsets[i + 1] = offsets[i] + deg[i];
  const neighbors = new Int32Array(offsets[n]);
  const cursor = Int32Array.from(offsets.subarray(0, n));
  for (let k = 0; k < E; k++) {
    const a = eu[k], b = ev[k];
    neighbors[cursor[a]++] = b; neighbors[cursor[b]++] = a;
  }
  return { offsets, neighbors, avgEdge: E ? sumEdge / E : 0, edgeCount: E };
}

/** Lazily build and cache CSR adjacency on a runtime receptor/ligand entity (`entity.trimAdjacency`). */
export function getAdjacency(entity) {
  if (!entity || !entity.geo) return null;
  if (!entity.trimAdjacency || entity.trimAdjacency.geo !== entity.geo) {
    entity.trimAdjacency = { geo: entity.geo, ...buildAdjacency(entity.geo) };
  }
  return entity.trimAdjacency;
}

// Smoothing iterations scale with fillet (mm) and the mesh average edge length (mm), 0 => raw only, cap 12.
export function smoothingIterations(filletMm, avgEdgeMm) {
  if (!(filletMm > 0) || !(avgEdgeMm > 0)) return 0;
  const ratio = filletMm / avgEdgeMm;
  if (!(ratio > 0)) return 0;
  return Math.min(TRIM_FILTER_ITERATIONS_CAP, Math.max(1, Math.ceil(ratio)));
}

// Graph-diffusion smoothing of a non-negative displacement field with obstacle constraint u >= raw.
export function diffuseField(raw, adjacency, iterations) {
  const n = raw.length;
  if (!iterations || iterations <= 0 || !adjacency) return Float64Array.from(raw);
  const u = Float64Array.from(raw), next = new Float64Array(n);
  const { offsets, neighbors } = adjacency;
  for (let it = 0; it < iterations; it++) {
    for (let i = 0; i < n; i++) {
      let sum = u[i], count = 1;
      for (let p = offsets[i]; p < offsets[i + 1]; p++) { sum += u[neighbors[p]]; count++; }
      let v = sum / count;
      if (v < raw[i]) v = raw[i];
      if (v < 0) v = 0;
      next[i] = v;
    }
    u.set(next);
  }
  return u;
}

// Solve f(d) = evalFn(d) - goalValue = 0 for d > 0 along an inward normal (bisection with bracket
// expansion and a linear fallback). evalFn(0) is startValue <= goalValue. Returns the upper root
// (eval >= goal) to keep the achieved clearance on the conservative side.
function solveAlongNormal(evalFn, startValue, goalValue, guess) {
  const part = goalValue - startValue;
  if (!(part > 0)) return 0;
  let maxD = Math.max(1, guess * 4 + 1);
  let hi = Math.max(guess, 1e-4);
  if (hi > maxD) hi = maxD;
  let fhi = evalFn(hi) - goalValue;
  let guard = 0;
  while (fhi < 0 && hi < maxD && guard < 16) {
    hi = Math.min(maxD, hi * 2);
    fhi = evalFn(hi) - goalValue;
    guard++;
  }
  if (fhi < 0) {
    // Fallback if the sampled SDF never reaches the goal along this normal: use the linear guess capped.
    return Math.min(maxD, Math.max(part, 0));
  }
  let lo = 0;
  for (let it = 0; it < 18; it++) {
    const mid = 0.5 * (lo + hi);
    if (mid - lo < 1e-4) break;
    const fm = evalFn(mid) - goalValue;
    if (fm >= 0) hi = mid; else lo = mid;
  }
  return hi;
}

// ---- correction grid (aligned with an SDF grid, trilinear sampling) ----
function splatCorrection(acc, sdfObj, x, y, z, value) {
  if (!sdfObj || !(value > 0)) return;
  const { o, h, nx, ny, nz, strideX } = sdfObj;
  if (!(h > 0) || nx < 2 || ny < 2 || nz < 2) return;
  const gx = (x - o[0]) / h, gy = (y - o[1]) / h, gz = (z - o[2]) / h;
  if (gx < 0 || gy < 0 || gz < 0 || gx >= nx - 1 || gy >= ny - 1 || gz >= nz - 1) return;
  const i = gx | 0, j = gy | 0, k = gz | 0;
  const fx = gx - i, fy = gy - j, fz = gz - k;
  const b = i * strideX + j * nz + k;
  const corners = [
    [b, (1 - fx) * (1 - fy) * (1 - fz)], [b + strideX, fx * (1 - fy) * (1 - fz)],
    [b + nz, (1 - fx) * fy * (1 - fz)], [b + strideX + nz, fx * fy * (1 - fz)],
    [b + 1, (1 - fx) * (1 - fy) * fz], [b + strideX + 1, fx * (1 - fy) * fz],
    [b + nz + 1, (1 - fx) * fy * fz], [b + strideX + nz + 1, fx * fy * fz],
  ];
  for (let c = 0; c < corners.length; c++) {
    const idx = corners[c][0], w = corners[c][1];
    if (w <= 0) continue;
    let entry = acc.get(idx);
    if (!entry) { entry = [0, 0]; acc.set(idx, entry); }
    entry[0] += w; entry[1] += w * value;
  }
}

function zeroCorrectionField(sdfObj) {
  if (!sdfObj || sdfObj.nx < 2 || sdfObj.ny < 2 || sdfObj.nz < 2) return null;
  const { nx, ny, nz } = sdfObj;
  return { origin: sdfObj.o, h: sdfObj.h, dims: [nx, ny, nz], values: new Float32Array(nx * ny * nz) };
}

function buildCorrectionField(sdfObj, splats) {
  if (!sdfObj || !splats || !splats.length) return null;
  const { nx, ny, nz, strideX } = sdfObj;
  if (nx < 2 || ny < 2 || nz < 2) return null;
  const acc = new Map();
  for (let n = 0; n < splats.length; n++) {
    const s = splats[n];
    splatCorrection(acc, sdfObj, s[0], s[1], s[2], s[3]);
  }
  if (!acc.size) return null;
  const values = new Float32Array(nx * ny * nz);
  let minI = nx, maxI = -1, minJ = ny, maxJ = -1, minK = nz, maxK = -1;
  for (const [idx, entry] of acc) {
    const val = entry[0] > 0 ? entry[1] / entry[0] : 0;
    values[idx] = val;
    const k = idx % nz, rest = (idx - k) / nz, j = rest % ny, i = (rest - j) / ny;
    if (i < minI) minI = i; if (i > maxI) maxI = i;
    if (j < minJ) minJ = j; if (j > maxJ) maxJ = j;
    if (k < minK) minK = k; if (k > maxK) maxK = k;
  }
  // Local Jacobi diffusion (two passes) around the splatted bbox creates a smooth correction shoulder.
  const i0 = Math.max(0, minI - CORR_DIFFUSE_RADIUS), i1 = Math.min(nx - 1, maxI + CORR_DIFFUSE_RADIUS);
  const j0 = Math.max(0, minJ - CORR_DIFFUSE_RADIUS), j1 = Math.min(ny - 1, maxJ + CORR_DIFFUSE_RADIUS);
  const k0 = Math.max(0, minK - CORR_DIFFUSE_RADIUS), k1 = Math.min(nz - 1, maxK + CORR_DIFFUSE_RADIUS);
  const lx = i1 - i0 + 1, ly = j1 - j0 + 1, lz = k1 - k0 + 1;
  let a = new Float32Array(lx * ly * lz), b = new Float32Array(lx * ly * lz);
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
    const src = i * strideX + j * nz + k0, dst = ((i - i0) * ly + (j - j0)) * lz;
    for (let k = 0; k < lz; k++) a[dst + k] = values[src + k];
  }
  const localIndex = (ii, jj, kk) => (ii * ly + jj) * lz + kk;
  for (let pass = 0; pass < CORR_DIFFUSE_PASSES; pass++) {
    for (let ii = 0; ii < lx; ii++) for (let jj = 0; jj < ly; jj++) for (let kk = 0; kk < lz; kk++) {
      const o0 = localIndex(ii, jj, kk);
      let sum = a[o0], count = 1;
      const add = (idx) => { const v = a[idx]; if (v > 0) { sum += v; count++; } };
      if (ii > 0) add(localIndex(ii - 1, jj, kk));
      if (ii + 1 < lx) add(localIndex(ii + 1, jj, kk));
      if (jj > 0) add(localIndex(ii, jj - 1, kk));
      if (jj + 1 < ly) add(localIndex(ii, jj + 1, kk));
      if (kk > 0) add(localIndex(ii, jj, kk - 1));
      if (kk + 1 < lz) add(localIndex(ii, jj, kk + 1));
      b[o0] = sum / count;
    }
    const tmp = a; a = b; b = tmp;
  }
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
    const src = i * strideX + j * nz + k0, dst = ((i - i0) * ly + (j - j0)) * lz;
    for (let k = 0; k < lz; k++) values[src + k] = a[dst + k];
  }
  return { origin: sdfObj.o, h: sdfObj.h, dims: [nx, ny, nz], values };
}

function sampleCorrection(field, x, y, z) {
  if (!field) return 0;
  const { origin, h, dims, values } = field;
  const nx = dims[0], ny = dims[1], nz = dims[2];
  if (!(h > 0) || nx < 2 || ny < 2 || nz < 2) return 0;
  const gx = (x - origin[0]) / h, gy = (y - origin[1]) / h, gz = (z - origin[2]) / h;
  if (gx < 0 || gy < 0 || gz < 0 || gx >= nx - 1 || gy >= ny - 1 || gz >= nz - 1) return 0;
  const i = gx | 0, j = gy | 0, k = gz | 0;
  const fx = gx - i, fy = gy - j, fz = gz - k;
  const strideX = ny * nz;
  const b = i * strideX + j * nz + k, b1 = b + strideX;
  const x00 = values[b] + (values[b1] - values[b]) * fx;
  const x01 = values[b + 1] + (values[b1 + 1] - values[b + 1]) * fx;
  const x10 = values[b + nz] + (values[b1 + nz] - values[b + nz]) * fx;
  const x11 = values[b + nz + 1] + (values[b1 + nz + 1] - values[b + nz + 1]) * fx;
  const y0 = x00 + (x10 - x00) * fy, y1 = x01 + (x11 - x01) * fy;
  const v = y0 + (y1 - y0) * fz;
  return v > 0 ? v : 0;
}

/**
 * Receptor local trim correction at a world point (angstrom, non-negative). Add this value to the original
 * receptor SDF `runtime.receptor.sdf.at(x,y,z)` (and, as before, add the pocket offset separately) to get
 * the trimmed receptor effective SDF. Returns 0 when trim is inactive/disabled, outside the grid, or when
 * there is no receptor correction (e.g. receptorShare is 0). `runtime.trimCorrection` is
 * `{ origin:[x,y,z], h, dims:[nx,ny,nz], values:Float32Array }` aligned with the receptor SDF grid while
 * trim is active (all zeros when receptorShare is 0), and null when trim is disabled/inactive.
 */
export function trimCorrectionAt(runtime, x, y, z) {
  return runtime && runtime.trimCorrection ? sampleCorrection(runtime.trimCorrection, x, y, z) : 0;
}

function evalEffectiveLigSdf(evalLigSdf, lig, ligState, scale, corrField, x, y, z) {
  const base = evalLigSdf(lig, ligState, scale, x, y, z);
  if (!corrField) return base;
  const s = ligState.scale, c = lig.c, R = lig.poseR, T = lig.poseT;
  const dx = x - c.x - T[0], dy = y - c.y - T[1], dz = z - c.z - T[2];
  const lx = c.x + R[0] * dx + R[3] * dy + R[6] * dz;
  const ly = c.y + R[1] * dx + R[4] * dy + R[7] * dz;
  const lz = c.z + R[2] * dx + R[5] * dy + R[8] * dz;
  const qx = c.x + (lx - c.x) / s, qy = c.y + (ly - c.y) / s, qz = c.z + (lz - c.z) / s;
  return base + s * sampleCorrection(corrField, qx, qy, qz);
}

// Fallback copy of ligSdfAt for callers that don't inject the fit.js function.
function defaultLigSdfAt(lig, ligState, scale, x, y, z) {
  if (!lig || !ligState) return 8;
  const s = ligState.scale, c = lig.c, R = lig.poseR, T = lig.poseT;
  const dx = x - c.x - T[0], dy = y - c.y - T[1], dz = z - c.z - T[2];
  const lx = c.x + R[0] * dx + R[3] * dy + R[6] * dz, ly = c.y + R[1] * dx + R[4] * dy + R[7] * dz, lz = c.z + R[2] * dx + R[5] * dy + R[8] * dz;
  return s * lig.sdf.at(c.x + (lx - c.x) / s, c.y + (ly - c.y) / s, c.z + (lz - c.z) / s) + aa(ligState.offset, scale);
}

function trimSettings(trim) {
  const t = trim && typeof trim === 'object' ? trim : TRIM_DEFAULTS;
  return {
    enabled: !!t.enabled,
    receptorShare: clamp(isNum(t.receptorShare) ? t.receptorShare : TRIM_DEFAULTS.receptorShare, 0, 1),
    fillet: clamp(isNum(t.fillet) ? t.fillet : TRIM_DEFAULTS.fillet, 0, 5),
  };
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
 * Apply local trim to runtime receptor/ligand geometries (mutates positions, recomputes rendered
 * vertex normals, keeps base/normals untouched). Ligand poses/poseR/poseT must already be updated.
 * Trim is configured per ligand (`fit.ligands[k].trim`, defaults if missing): only enabled ligands
 * trim; each has its own receptorShare/fillet. Raw displacements are solved along each vertex inward
 * normal against the opposite SDF with a safety margin, each enabled ligand's receptor contribution is
 * smoothed separately with its own fillet and combined per receptor vertex by max; ligand fields are
 * smoothed per ligand. Conservative effective clearances and the receptor correction field are built
 * from the trimmed meshes. No enabled ligands returns the disabled summary without mutating geometry.
 * @param {object} runtime
 * @param {object} state
 * @param {Function} [ligSdfAt] injected evaluator (same signature as fit.js ligSdfAt)
 * @returns {{active:boolean, receptorVertices:number, ligandVertices:number,
 *   maxReceptorMm:number, maxLigandMm:number, ligands:Array<object>,
 *   receptorClearance: Float64Array, ligandClearance: Array<Float64Array>}}
 */
export function applyTrim(runtime, state, ligSdfAt) {
  const fit = state.project.fit;
  const scale = fit.scale, targetMm = fit.target, pocketOffset = fit.pocketOffset;
  const evalLigSdf = typeof ligSdfAt === 'function' ? ligSdfAt : defaultLigSdfAt;
  const rec = runtime.receptor, ligands = runtime.ligands;
  const nR = rec.n, nL = ligands.length;
  const settings = ligands.map((_, k) => trimSettings(fit.ligands && fit.ligands[k] ? fit.ligands[k].trim : null));
  const anyEnabled = settings.some((s) => s.enabled);
  const targetA = aa(targetMm, scale) + Math.max(aa(TRIM_SAFETY_MM, scale), TRIM_SAFETY_MM);
  const dR = aa(pocketOffset, scale);
  const emptyClearance = (k) => new Float64Array(ligands[k] ? ligands[k].n : 0);
  if (!nL || !nR || !anyEnabled) {
    runtime.trimCorrection = null;
    return {
      ...disabledTrimSummary(settings),
      receptorClearance: new Float64Array(nR), ligandClearance: ligands.map((_, k) => emptyClearance(k)),
    };
  }

  // 1. globally fitted base positions/normals (before any trim deformation)
  const recPos0 = new Float64Array(nR * 3);
  for (let j = 0; j < nR; j++) {
    const j3 = 3 * j;
    recPos0[j3] = rec.base[j3] - dR * rec.normals[j3];
    recPos0[j3 + 1] = rec.base[j3 + 1] - dR * rec.normals[j3 + 1];
    recPos0[j3 + 2] = rec.base[j3 + 2] - dR * rec.normals[j3 + 2];
  }
  const ligPos0 = [], ligNrm0 = [], clL = [], needL = [], rawL = [];
  for (let k = 0; k < nL; k++) {
    const L = ligands[k], st = fit.ligands[k];
    const s = st.scale, dL = aa(st.offset, scale), c = L.c, R = L.poseR, T = L.poseT;
    const pos = new Float64Array(L.n * 3), nrm = new Float64Array(L.n * 3);
    const cl = new Float64Array(L.n), need = new Float64Array(L.n), raw = new Float64Array(L.n);
    for (let i = 0; i < L.n; i++) {
      const i3 = 3 * i, nx = L.normals[i3], ny = L.normals[i3 + 1], nz = L.normals[i3 + 2];
      const dx = s * (L.base[i3] - c.x) - dL * nx, dy = s * (L.base[i3 + 1] - c.y) - dL * ny, dz = s * (L.base[i3 + 2] - c.z) - dL * nz;
      const x = c.x + R[0] * dx + R[1] * dy + R[2] * dz + T[0];
      const y = c.y + R[3] * dx + R[4] * dy + R[5] * dz + T[1];
      const z = c.z + R[6] * dx + R[7] * dy + R[8] * dz + T[2];
      pos[i3] = x; pos[i3 + 1] = y; pos[i3 + 2] = z;
      nrm[i3] = R[0] * nx + R[1] * ny + R[2] * nz;
      nrm[i3 + 1] = R[3] * nx + R[4] * ny + R[5] * nz;
      nrm[i3 + 2] = R[6] * nx + R[7] * ny + R[8] * nz;
      const cv = rec.sdf.at(x, y, z) + dR;
      cl[i] = cv;
      need[i] = targetA > cv ? targetA - cv : 0;
    }
    ligPos0.push(pos); ligNrm0.push(nrm); clL.push(cl); needL.push(need); rawL.push(raw);
  }

  // 2. root-solved raw ligand displacements: only enabled ligands trim, each with its own share.
  for (let k = 0; k < nL; k++) {
    const s = settings[k];
    if (!s.enabled) continue;
    const ligShare = 1 - s.receptorShare;
    if (!(ligShare > 0)) continue;
    const L = ligands[k], pos = ligPos0[k], nrm = ligNrm0[k], cl = clL[k], need = needL[k], raw = rawL[k];
    for (let i = 0; i < L.n; i++) {
      const part = ligShare * need[i];
      if (!(part > 0)) continue;
      const i3 = 3 * i, px = pos[i3], py = pos[i3 + 1], pz = pos[i3 + 2];
      const nx = nrm[i3], ny = nrm[i3 + 1], nz = nrm[i3 + 2];
      const goal = cl[i] + part;
      raw[i] = solveAlongNormal((d) => rec.sdf.at(px - d * nx, py - d * ny, pz - d * nz) + dR, cl[i], goal, part);
    }
  }

  // 3. per-enabled-ligand receptor raw contribution, smoothed separately with that ligand's fillet and
  // combined per receptor vertex by max; ligand fields are smoothed per enabled ligand with own fillet.
  const adjR = getAdjacency(rec);
  const recIterEdge = adjR.avgEdge * scale;
  const uR = new Float64Array(nR);
  let uRInit = false;
  const uRByLig = [];
  for (let k = 0; k < nL; k++) {
    const s = settings[k];
    let uRk = null;
    if (s.enabled) {
      const L = ligands[k], st = fit.ligands[k];
      const rawRk = new Float64Array(nR);
      if (s.receptorShare > 0) {
        for (let j = 0; j < nR; j++) {
          const j3 = 3 * j, qx = recPos0[j3], qy = recPos0[j3 + 1], qz = recPos0[j3 + 2];
          const clR = evalLigSdf(L, st, scale, qx, qy, qz);
          if (!(clR < targetA)) continue;
          const need = targetA - clR, part = s.receptorShare * need;
          if (!(part > 0)) continue;
          const nx = rec.normals[j3], ny = rec.normals[j3 + 1], nz = rec.normals[j3 + 2];
          const goal = clR + part;
          const raw = solveAlongNormal((d) => evalLigSdf(L, st, scale, qx - d * nx, qy - d * ny, qz - d * nz), clR, goal, part);
          if (raw > rawRk[j]) rawRk[j] = raw;
        }
      }
      uRk = diffuseField(rawRk, adjR, smoothingIterations(s.fillet, recIterEdge));
      if (!uRInit) { uR.set(uRk); uRInit = true; }
      else for (let j = 0; j < nR; j++) if (uRk[j] > uR[j]) uR[j] = uRk[j];
    }
    uRByLig.push(uRk);
  }
  const uL = [];
  for (let k = 0; k < nL; k++) {
    const L = ligands[k], st = fit.ligands[k], s = settings[k];
    if (!s.enabled) { uL.push(new Float64Array(L.n)); continue; }
    const adj = getAdjacency(L);
    uL.push(diffuseField(rawL[k], adj, smoothingIterations(s.fillet, adj.avgEdge * st.scale * scale)));
  }

  // 4. displace along inward normals and recompute rendered vertex normals (base normals stay untouched)
  for (let j = 0; j < nR; j++) {
    const j3 = 3 * j, u = uR[j];
    rec.positions[j3] = recPos0[j3] - u * rec.normals[j3];
    rec.positions[j3 + 1] = recPos0[j3 + 1] - u * rec.normals[j3 + 1];
    rec.positions[j3 + 2] = recPos0[j3 + 2] - u * rec.normals[j3 + 2];
  }
  rec.geo.attributes.position.needsUpdate = true;
  rec.geo.computeVertexNormals();
  rec.geo.attributes.normal.needsUpdate = true;
  for (let k = 0; k < nL; k++) {
    const L = ligands[k], pos = L.positions, nrm = ligNrm0[k], u = uL[k];
    for (let i = 0; i < L.n; i++) {
      const i3 = 3 * i, d = u[i];
      pos[i3] = ligPos0[k][i3] - d * nrm[i3];
      pos[i3 + 1] = ligPos0[k][i3 + 1] - d * nrm[i3 + 1];
      pos[i3 + 2] = ligPos0[k][i3 + 2] - d * nrm[i3 + 2];
    }
    L.geo.attributes.position.needsUpdate = true;
    L.geo.computeVertexNormals();
    L.geo.attributes.normal.needsUpdate = true;
    L.geo.computeBoundingSphere();
  }
  runtime.trimApplied = true;

  // 5. receptor correction field (for effective SDF stats/colours and dowel SDF export)
  const recSplats = [];
  for (let j = 0; j < nR; j++) {
    const u = uR[j];
    if (!(u > 0)) continue;
    const j3 = 3 * j;
    const x0 = recPos0[j3], y0 = recPos0[j3 + 1], z0 = recPos0[j3 + 2];
    const x1 = rec.positions[j3], y1 = rec.positions[j3 + 1], z1 = rec.positions[j3 + 2];
    // splat along the swept normal segment so the correction covers the moved surface and its shoulder
    recSplats.push([x0, y0, z0, u], [0.5 * (x0 + x1), 0.5 * (y0 + y1), 0.5 * (z0 + z1), u], [x1, y1, z1, u]);
  }
  runtime.trimCorrection = recSplats.length ? buildCorrectionField(rec.sdf, recSplats) : zeroCorrectionField(rec.sdf);

  // 6. ligand correction fields (internal, used for receptor colour clearances)
  const ligCorr = [];
  for (let k = 0; k < nL; k++) {
    const L = ligands[k], st = fit.ligands[k], u = uL[k], s = st.scale || 1;
    const splats = [];
    for (let i = 0; i < L.n; i++) {
      const d = u[i] / s;
      if (!(d > 0)) continue;
      const i3 = 3 * i;
      const x0 = L.base[i3], y0 = L.base[i3 + 1], z0 = L.base[i3 + 2];
      const nx = L.normals[i3], ny = L.normals[i3 + 1], nz = L.normals[i3 + 2];
      const x1 = x0 - d * nx, y1 = y0 - d * ny, z1 = z0 - d * nz;
      splats.push([x0, y0, z0, d], [0.5 * (x0 + x1), 0.5 * (y0 + y1), 0.5 * (z0 + z1), d], [x1, y1, z1, d]);
    }
    ligCorr.push(buildCorrectionField(L.sdf, splats));
  }

  // 7. conservative effective clearances. For trim-affected ligand vertices report
  // min(effective trimmed-receptor SDF approx, targetA_target) so solved contact never shows clearance
  // above the target while the approximation stays conservative; unaffected vertices/ligands keep the raw
  // clearance. Receptor colour clearances stay conservative (effective trimmed-ligand SDF minus the margin).
  const statsMarginA = Math.max(aa(TRIM_STATS_MARGIN_MM, scale), TRIM_STATS_MARGIN_MM);
  const targetCapA = targetMm / scale;
  const ligandClearance = [];
  for (let k = 0; k < nL; k++) {
    const L = ligands[k], pos = L.positions, adj = new Float64Array(L.n), u = uL[k];
    for (let i = 0; i < L.n; i++) {
      const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2];
      const corr = trimCorrectionAt(runtime, x, y, z);
      const approx = rec.sdf.at(x, y, z) + dR + corr;
      if (u[i] > 0 || corr > 0) adj[i] = approx > targetCapA ? targetCapA : approx;
      else adj[i] = approx;
    }
    ligandClearance.push(adj);
  }
  const receptorClearance = new Float64Array(nR);
  for (let j = 0; j < nR; j++) {
    const x = rec.positions[3 * j], y = rec.positions[3 * j + 1], z = rec.positions[3 * j + 2];
    let best = Infinity;
    for (let k = 0; k < nL; k++) {
      const v = evalEffectiveLigSdf(evalLigSdf, ligands[k], fit.ligands[k], scale, ligCorr[k], x, y, z) - statsMarginA;
      if (v < best) best = v;
    }
    receptorClearance[j] = best === Infinity ? 8 : best;
  }

  // 8. trim summary: top-level aggregate + per-ligand contributions/active flags
  let receptorVertices = 0, ligandVertices = 0, maxR = 0, maxLdisp = 0;
  for (let j = 0; j < nR; j++) { const u = uR[j]; if (u > MOVE_EPS) receptorVertices++; if (u > maxR) maxR = u; }
  const ligandsSummary = [];
  for (let k = 0; k < nL; k++) {
    const s = settings[k], u = uL[k], uRk = uRByLig[k];
    let lv = 0, lmax = 0, rv = 0, rmax = 0;
    for (let i = 0; i < ligands[k].n; i++) { const v = u[i]; if (v > MOVE_EPS) { lv++; ligandVertices++; } if (v > lmax) lmax = v; }
    if (lmax > maxLdisp) maxLdisp = lmax;
    if (s.enabled && uRk) {
      for (let j = 0; j < nR; j++) { const v = uRk[j]; if (v > MOVE_EPS) rv++; if (v > rmax) rmax = v; }
    }
    ligandsSummary.push({
      active: s.enabled, receptorShare: s.receptorShare, fillet: s.fillet,
      receptorVertices: rv, ligandVertices: lv,
      maxReceptorMm: rmax * scale, maxLigandMm: lmax * scale,
    });
  }
  return {
    active: true, receptorVertices, ligandVertices,
    maxReceptorMm: maxR * scale, maxLigandMm: maxLdisp * scale,
    ligands: ligandsSummary,
    receptorClearance, ligandClearance,
  };
}

// Shape-matched display stand (a printed part like the receptor and the ligands).
//
// The support plate is a platform with a pit: its top follows the printed complex's lower envelope like a
// soft film (light smoothing, contact on the convex bumps) inside the pit, and is flat at the platform level
// outside the complex's footprint. The plate is a shell of constant thickness (its underside is the top
// translated down by supportT), carried by a stem on a round base. Built in the stand frame (mm, bed z=0).
// Ported faithfully from the legacy core/stand.js; state/runtime are passed explicitly and caching lives
// in the app derivation layer.
import * as THREE from 'three';
import { clamp } from '../units.js';

const DEG = Math.PI / 180;
const CELL_MIN = 0.5;      // mm, finest envelope raster
const CELL_DIV = 60;       // at most about 60 cells per radius on large supports
const N_RING = 60;         // polar rings of the plate
const N_SEG = 160;         // polar segments
const MIN_STEM = 1.0;      // mm

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

const AXIS_LABEL = { com: '重心', mid: '投影中心', low: '最低点' };

// up direction of the display frame (el = 90 is +Z); the stand's bed is perpendicular to it
export function standUp(stand) {
  const s = stand || { az: 0, el: 90 };
  const e = s.el * DEG, a = s.az * DEG;
  return [Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e)];
}

// Cache key matching the legacy invalidation dependencies (stand settings, fit geometry, model identity).
export function standKey(state, runtime) {
  const st = state.project.stand, fit = state.project.fit;
  const lig = runtime.ligands.map((L, k) => {
    const p = fit.ligands[k] || { scale: 1, offset: 0, pose: { t: [0, 0, 0], r: [0, 0, 0] } };
    return [p.scale, p.offset, p.pose.t.join(','), p.pose.r.join(',')].join('/');
  }).join('|');
  return [st.enabled, st.az, st.el, st.axis, st.offU, st.offV, st.platFrac, st.lift, st.baseH, st.baseR, st.stemD, st.supportR,
    st.supportT, st.clearance, st.smooth, fit.scale, fit.pocketOffset, runtime.receptor.geo ? runtime.receptor.geo.uuid : '', lig].join(';');
}

/** Compute the display stand plan, or null when the stand is disabled / no model is loaded. */
export function standPlan(state, runtime) {
  if (!state.project.stand.enabled || !runtime || !runtime.receptor || !runtime.receptor.geo) return null;
  return buildPlan(state, runtime);
}

// lower envelope of the complex over a disc (u,v,w in mm), rasterised at `cell`
function envelopeOf(parts, U, V, W, scale, u0, v0, r, cell) {
  const half = r, n = Math.round(2 * half / cell) + 1;
  const uMin = u0 - half, vMin = v0 - half, uMax = uMin + (n - 1) * cell, vMax = vMin + (n - 1) * cell;
  const env = new Float32Array(n * n).fill(Infinity);
  const P = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const { pos, idx } of parts) {
    for (let t = 0; t < idx.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const i = 3 * idx[t + k];
        P[3 * k] = (pos[i] * U[0] + pos[i + 1] * U[1] + pos[i + 2] * U[2]) * scale;
        P[3 * k + 1] = (pos[i] * V[0] + pos[i + 1] * V[1] + pos[i + 2] * V[2]) * scale;
        P[3 * k + 2] = (pos[i] * W[0] + pos[i + 1] * W[1] + pos[i + 2] * W[2]) * scale;
      }
      const au = P[0], av = P[1], aw = P[2], bu = P[3], bv = P[4], bw = P[5], cu = P[6], cv = P[7], cw = P[8];
      const minU = Math.min(au, bu, cu), maxU = Math.max(au, bu, cu);
      const minV = Math.min(av, bv, cv), maxV = Math.max(av, bv, cv);
      if (maxU < uMin || minU > uMax || maxV < vMin || minV > vMax) continue;
      const area2 = (bu - au) * (cv - av) - (cu - au) * (bv - av);
      if (Math.abs(area2) < 1e-9) continue;
      const i0 = Math.max(0, Math.floor((minU - uMin) / cell)), i1 = Math.min(n - 1, Math.ceil((maxU - uMin) / cell));
      const j0 = Math.max(0, Math.floor((minV - vMin) / cell)), j1 = Math.min(n - 1, Math.ceil((maxV - vMin) / cell));
      for (let i = i0; i <= i1; i++) {
        const u = uMin + i * cell;
        for (let j = j0; j <= j1; j++) {
          const v = vMin + j * cell;
          const lc = ((bu - au) * (v - av) - (bv - av) * (u - au)) / area2;
          const lb = ((u - au) * (cv - av) - (v - av) * (cu - au)) / area2;
          const la = 1 - lb - lc;
          if (la < -1e-6 || lb < -1e-6 || lc < -1e-6) continue;
          const w = la * aw + lb * bw + lc * cw;
          const id = i * n + j;
          if (w < env[id]) env[id] = w;
        }
      }
    }
  }
  return { n, uMin, vMin, env };
}

// volume centroid of closed meshes (model coordinates); fallback to the bbox centre
function volumeCentroid(parts, fallback) {
  let vol = 0, cx = 0, cy = 0, cz = 0;
  for (const { pos, idx } of parts) {
    for (let t = 0; t < idx.length; t += 3) {
      const a = 3 * idx[t], b = 3 * idx[t + 1], c = 3 * idx[t + 2];
      const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
      const bx = pos[b], by = pos[b + 1], bz = pos[b + 2];
      const dx = pos[c], dy = pos[c + 1], dz = pos[c + 2];
      const v = (ax * (by * dz - bz * dy) + ay * (bz * dx - bx * dz) + az * (bx * dy - by * dx)) / 6;
      vol += v;
      cx += v * (ax + bx + dx) / 4; cy += v * (ay + by + dy) / 4; cz += v * (az + bz + dz) / 4;
    }
  }
  return vol > 1e-9 ? [cx / vol, cy / vol, cz / vol] : fallback;
}

function buildPlan(state, runtime) {
  const st = state.project.stand, scale = state.project.fit.scale, up = standUp(st);
  let U = cross([0, 0, 1], up);
  if (len(U) < 1e-6) U = cross([1, 0, 0], up);
  U = norm(U);
  const V = norm(cross(up, U));
  const parts = [];
  if (runtime.receptor.geo) parts.push({ pos: runtime.receptor.geo.attributes.position.array, idx: runtime.receptor.geo.index.array });
  for (const L of runtime.ligands) if (L.geo) parts.push({ pos: L.geo.attributes.position.array, idx: L.geo.index.array });
  // project every vertex once: lowest point, footprint bbox
  let wLow = Infinity, uLow = 0, vLow = 0, uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const { pos } of parts) {
    for (let i = 0; i < pos.length; i += 3) {
      const u = (pos[i] * U[0] + pos[i + 1] * U[1] + pos[i + 2] * U[2]) * scale;
      const v = (pos[i] * V[0] + pos[i + 1] * V[1] + pos[i + 2] * V[2]) * scale;
      const w = (pos[i] * up[0] + pos[i + 1] * up[1] + pos[i + 2] * up[2]) * scale;
      if (w < wLow) { wLow = w; uLow = u; vLow = v; }
      if (u < uMin) uMin = u; if (u > uMax) uMax = u;
      if (v < vMin) vMin = v; if (v > vMax) vMax = v;
    }
  }
  const cen = volumeCentroid(parts, [0, 0, 0]);
  const cenU = (cen[0] * U[0] + cen[1] * U[1] + cen[2] * U[2]) * scale;
  const cenV = (cen[0] * V[0] + cen[1] * V[1] + cen[2] * V[2]) * scale;
  const mode = AXIS_LABEL[st.axis] ? st.axis : 'com';
  let ax = mode === 'low' ? uLow : mode === 'mid' ? (uMin + uMax) / 2 : cenU;
  let ay = mode === 'low' ? vLow : mode === 'mid' ? (vMin + vMax) / 2 : cenV;
  ax += clamp(st.offU, -60, 60); ay += clamp(st.offV, -60, 60);
  const supportR = clamp(st.supportR, 5, 120), supportT = clamp(st.supportT, 1, 12);
  const clearance = clamp(st.clearance, 0, 2), smooth = clamp(st.smooth, 0, 8);
  const baseH = clamp(st.baseH, 1, 15), baseR = clamp(st.baseR, 6, 150);
  const CELL = Math.max(CELL_MIN, supportR / CELL_DIV);        // keep the raster bounded on big supports
  const env = envelopeOf(parts, U, V, up, scale, ax, ay, supportR, CELL);
  const { n, uMin: gu, vMin: gv } = env;
  // the soft film: min(exact envelope, blur) so it touches the convex bumps and bridges the small hollows
  let film = env.env;
  if (smooth > 0.3) {
    const R = Math.max(1, Math.ceil(smooth / CELL)), R2 = R * R;
    film = new Float32Array(n * n).fill(Infinity);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const e = env.env[i * n + j];
      if (!isFinite(e)) continue;
      let sum = 0, cnt = 0;
      for (let di = -R; di <= R; di++) {
        const ii = i + di;
        if (ii < 0 || ii >= n) continue;
        for (let dj = -R; dj <= R; dj++) {
          if (di * di + dj * dj > R2) continue;
          const jj = j + dj;
          if (jj < 0 || jj >= n) continue;
          const q = env.env[ii * n + jj];
          if (isFinite(q)) { sum += q; cnt++; }
        }
      }
      if (cnt) film[i * n + j] = Math.min(e, sum / cnt);
    }
  }
  let filmMinW = Infinity, filmMaxW = -Infinity;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const q = film[i * n + j];
    if (!isFinite(q)) continue;
    if (q < filmMinW) filmMinW = q;
    if (q > filmMaxW) filmMaxW = q;
  }
  if (!isFinite(filmMinW)) { filmMinW = wLow; filmMaxW = wLow; }
  // the complex's projected radius about the axis (how far a support disc must reach to enclose it)
  let availR = 0;
  for (const { pos } of parts) {
    for (let i = 0; i < pos.length; i += 3) {
      const u = (pos[i] * U[0] + pos[i + 1] * U[1] + pos[i + 2] * U[2]) * scale;
      const v = (pos[i] * V[0] + pos[i + 1] * V[1] + pos[i + 2] * V[2]) * scale;
      const d = Math.hypot(u - ax, v - ay);
      if (d > availR) availR = d;
    }
  }
  // the vertical placement: the model's lowest point above the bed (raised if the stem would be too short)
  const needLift = baseH + supportT + (filmMinW - wLow) + clearance + MIN_STEM;
  let effLift = Math.max(clamp(st.lift, 5, 80), needLift);
  let flatTop = effLift - clearance;                       // the film at the global lowest
  const filmZ = (w) => (w - wLow) + flatTop;
  // the platform height is manual: 0 = the lowest film (flat plate), 1 = the highest film (full soft
  // film contact). Dilate the film by the clearance margin first, so a raised platform's wall stands
  // outside the model's silhouette instead of cutting into it.
  let platMin = filmZ(filmMinW), platMax = filmZ(filmMaxW);
  const platFrac = clamp(st.platFrac, 0, 1);
  let platform = platMin + platFrac * (platMax - platMin);
  const marginCells = Math.max(2, Math.ceil((clearance + 1.2) / CELL));
  let dil = film;
  for (let it = 0; it < marginCells; it++) {
    const next = dil.slice();
    let changed = false;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      if (isFinite(dil[i * n + j])) continue;
      let m = Infinity;
      for (const [di, dj] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
        const q = dil[ii * n + jj];
        if (q < m) m = q;
      }
      if (isFinite(m)) { next[i * n + j] = m; changed = true; }
    }
    dil = next;
    if (!changed) break;
  }
  const cellAt = (i, j) => (i < 0 || j < 0 || i >= n || j >= n ? Infinity : dil[i * n + j]);
  // the top: the soft film capped by the platform level; outside the (dilated) footprint = the platform.
  // Bilinear instead of the minimum of the four surrounding cells: the minimum left a CELL-sized staircase
  // on the contact surface.
  const topZ = (u, v) => {
    const x = (u - gu) / CELL, y = (v - gv) / CELL, i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
    let sum = 0, wsum = 0;
    const add = (ii, jj, w) => { const q = cellAt(ii, jj); if (isFinite(q) && w > 0) { sum += q * w; wsum += w; } };
    add(i, j, (1 - fx) * (1 - fy)); add(i + 1, j, fx * (1 - fy));
    add(i, j + 1, (1 - fx) * fy); add(i + 1, j + 1, fx * fy);
    const z = wsum > 1e-9 ? filmZ(sum / wsum) : platform;
    return Math.min(z, platform);
  };
  // how much of the support disc is flat platform (a ring around the model's footprint)
  let ringCells = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if (Math.hypot(gu + i * CELL - ax, gv + j * CELL - ay) > supportR) continue;
    if (!isFinite(dil[i * n + j])) ringCells++;
  }
  const platRing = ringCells > 0;
  // plate rings: N_RING plus the stem radius; raw top then a light smoothing to round the pit rim
  const stemR = clamp(st.stemD / 2, 1, Math.max(1, Math.min(baseR, supportR) - 1));
  const radii = [];
  for (let i = 1; i <= N_RING; i++) radii.push(supportR * i / N_RING);
  radii.push(stemR);
  radii.sort((a, b) => a - b);
  const rList = radii.filter((r, i) => i === 0 || r - radii[i - 1] > 1e-6);
  const stemIdx = rList.findIndex((r) => Math.abs(r - stemR) < 1e-6);
  const top = rList.map((r) => {
    const row = new Float64Array(N_SEG);
    for (let j = 0; j < N_SEG; j++) {
      const a = j / N_SEG * Math.PI * 2;
      row[j] = topZ(ax + r * Math.cos(a), ay + r * Math.sin(a));
    }
    return row;
  });
  // keep the exact top as a bound: smoothing may round the pit rim, but must never lift the contact
  const rawTop = top.map((row) => row.slice());
  const rawCentre = topZ(ax, ay);
  for (let it = 0; it < 2; it++) {
    for (let i = 0; i < top.length; i++) {
      const src = top[i].slice(), in0 = Math.max(0, i - 1), in1 = Math.min(top.length - 1, i + 1);
      for (let j = 0; j < N_SEG; j++) {
        const jm = (j + N_SEG - 1) % N_SEG, jp = (j + 1) % N_SEG;
        top[i][j] = (src[jm] + 2 * src[j] + src[jp]) / 4 * 0.5
          + (top[in0][j] + 2 * src[j] + top[in1][j]) / 4 * 0.5;
      }
    }
  }
  for (let i = 0; i < top.length; i++) for (let j = 0; j < N_SEG; j++) top[i][j] = Math.min(top[i][j], rawTop[i][j]);
  const ringZ = (i, j) => top[i][j];
  let centre = Math.min((top[0][0] + top[0][N_SEG >> 1] + top[Math.min(1, top.length - 1)][0]) / 3, rawCentre);
  let topMax = 0;
  for (const row of top) for (const z of row) if (z > topMax) topMax = z;
  if (centre > topMax) topMax = centre;
  let topMin = Infinity;
  for (const row of top) for (const z of row) if (z < topMin) topMin = z;
  if (centre < topMin) topMin = centre;
  // the underside is offset along the surface normal, so the wall keeps the requested thickness even on the
  // steep parts (a purely vertical offset would thin it to T*cos(theta) there)
  let bottom, stemLen;                     // decided by the height-field underside below
  // ---- mesh ----
  const tris = [];
  const tri = (a, b, c) => { tris.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); };
  const quad = (a, b, c, d) => { tri(a, b, c); tri(a, c, d); };
  const ring = (r, z) => {
    const out = [];
    for (let j = 0; j < N_SEG; j++) { const a = j / N_SEG * Math.PI * 2; out.push([r * Math.cos(a), r * Math.sin(a), z]); }
    return out;
  };
  const baseBot = ring(baseR, 0), baseTop = ring(baseR, baseH), stemBot = ring(stemR, baseH);
  // The underside is the material within thickness T of the support surface: the lower envelope of balls of
  // radius T rolling under the top (for every (x, y) the lowest z whose distance to the top is T). It is a
  // height field, so it cannot fold or self-intersect, it is smooth wherever the top is smooth (the creases
  // of the top become rounded lips, not thin cones), and the wall is never thinner than T. A normal offset
  // folds over itself in tight concavities (the reversed faces) and a slope-scaled vertical offset grows a
  // thin spike under every steep crease.
  const T2 = supportT * supportT, step = Math.max(CELL, supportT / 8), R = Math.ceil(supportT / step), offs = [];
  for (let di = -R; di <= R; di++) for (let dj = -R; dj <= R; dj++) {
    const dx = di * step, dy = dj * step, d2 = dx * dx + dy * dy;
    if (d2 <= T2) offs.push([dx, dy, Math.sqrt(T2 - d2)]);
  }
  const envelope = (u, v) => {
    let b = Infinity;
    for (const o of offs) { const q = topZ(u + o[0], v + o[1]) - o[2]; if (q < b) b = q; }
    return b;
  };
  const topPts = [], botPts = [];
  let botMin = Infinity;
  for (let i = 0; i < rList.length; i++) {
    const r = rList[i], tp = [], bp = [];
    for (let j = 0; j < N_SEG; j++) {
      const a = j / N_SEG * Math.PI * 2, x = r * Math.cos(a), y = r * Math.sin(a), z = ringZ(i, j);
      const bz = Math.min(z - supportT, envelope(ax + x, ay + y));
      tp.push([x, y, z]);
      bp.push([x, y, bz]);
      if (bz < botMin) botMin = bz;
    }
    topPts.push(tp); botPts.push(bp);
  }
  // The plate must clear the base: if the height-field underside dips below the stem's minimum, raise the
  // whole plate (the stem grows) instead of letting the underside run into the base.
  const deficit = Math.max(0, baseH + MIN_STEM - botMin);
  if (deficit > 1e-9) {
    for (const row of topPts) for (const p of row) p[2] += deficit;
    for (const row of botPts) for (const p of row) p[2] += deficit;
    topMin += deficit; topMax += deficit; centre += deficit;
    platform += deficit; flatTop += deficit; platMin += deficit; platMax += deficit;
    effLift += deficit; botMin += deficit;
  }
  bottom = botMin;
  stemLen = Math.max(MIN_STEM, bottom - baseH);
  const outer = rList.length - 1;
  for (let j = 0; j < N_SEG; j++) {
    const k = (j + 1) % N_SEG;
    tri([0, 0, 0], baseBot[k], baseBot[j]);                                                  // bed, faces down
    quad(baseBot[j], baseBot[k], baseTop[k], baseTop[j]);                                    // base wall
    quad(baseTop[j], baseTop[k], stemBot[k], stemBot[j]);                                    // base top
    quad(stemBot[j], stemBot[k], botPts[stemIdx][k], botPts[stemIdx][j]);                    // stem wall
    quad(topPts[outer][j], botPts[outer][j], botPts[outer][k], topPts[outer][k]);            // rim
    tri([0, 0, centre], topPts[0][j], topPts[0][k]);                                         // top centre fan
  }
  for (let i = 0; i < outer; i++) {
    for (let j = 0; j < N_SEG; j++) {
      const k = (j + 1) % N_SEG;
      quad(topPts[i][j], topPts[i + 1][j], topPts[i + 1][k], topPts[i][k]);                  // top, faces up
      if (i >= stemIdx) quad(botPts[i][j], botPts[i][k], botPts[i + 1][k], botPts[i + 1][j]); // underside, faces down
    }
  }
  let vol = 0;
  for (let i = 0; i < tris.length; i += 9) {
    const ax2 = tris[i], ay2 = tris[i + 1], az2 = tris[i + 2];
    const bx = tris[i + 3], by = tris[i + 4], bz = tris[i + 5];
    const cx = tris[i + 6], cy = tris[i + 7], cz = tris[i + 8];
    vol += (ax2 * (by * cz - bz * cy) + ay2 * (bz * cx - bx * cz) + az2 * (bx * cy - by * cx)) / 6;
  }
  if (vol < 0) {
    for (let i = 0; i < tris.length; i += 9) {
      for (let k = 0; k < 3; k++) { const t = tris[i + 3 + k]; tris[i + 3 + k] = tris[i + 6 + k]; tris[i + 6 + k] = t; }
    }
    vol = -vol;
  }
  const size = 2 * Math.max(baseR, supportR);
  const lowDist = Math.hypot(uLow - ax, vLow - ay);
  return {
    U, V, W: up, scale, u0: ax, v0: ay, wLow, axis: mode, axisLabel: AXIS_LABEL[mode],
    baseH, baseR, stemR, supportR, supportT, clearance, smooth,
    stemLen, effLift, flat: flatTop, platMin, platMax, platFrac, platform, pit: platform - topMin, platRing, availR, topMin, bottom,
    rings: N_RING, segs: N_SEG, cell: CELL,
    topMax, volume: vol, size, lift: st.lift, clampedLift: effLift > st.lift + 1e-6,
    lowDist, lowInside: lowDist <= supportR, overhang: supportR > stemR + 1, tris,
  };
}

// stand-frame (mm) -> model coordinates (angstrom) for the preview
export function standMatrix(plan) {
  const m = new THREE.Matrix4(), s = 1 / plan.scale;
  const o = [0, 0, 0];
  const ax = plan.u0, ay = plan.v0, az = plan.wLow - plan.effLift;
  o[0] = (ax * plan.U[0] + ay * plan.V[0] + az * plan.W[0]) / plan.scale;
  o[1] = (ax * plan.U[1] + ay * plan.V[1] + az * plan.W[1]) / plan.scale;
  o[2] = (ax * plan.U[2] + ay * plan.V[2] + az * plan.W[2]) / plan.scale;
  m.set(
    plan.U[0] * s, plan.V[0] * s, plan.W[0] * s, o[0],
    plan.U[1] * s, plan.V[1] * s, plan.W[1] * s, o[1],
    plan.U[2] * s, plan.V[2] * s, plan.W[2] * s, o[2],
    0, 0, 0, 1);
  return m;
}

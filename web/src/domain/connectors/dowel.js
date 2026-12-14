// Detachable dowel/post + base stand, generalized to an arbitrary base orientation.
//
// The base frame follows the display-stand convention: up = W = standUp({az, el}), with an orthonormal
// base-plane basis U,V (same construction as the stand). The base centre is anchored from the receptor
// (com = volume centroid, mid = projected bbox centre, low = lowest point along -W) plus offU/offV mm
// offsets. One round plate carries two posts along W; the posts enter blind bores drilled along W into
// the lower skin of the A and B halves. Everything exported is expressed in the bed-flat base frame
// (plate bottom z=0, plate centre at x=y=0, posts/up = +Z): the base and the transformed A/B halves
// assemble directly in the slicer. dowelMatrix(plan) maps base-frame coordinates back to model
// coordinates (angstrom) for the preview. State/runtime are passed explicitly; caching lives in derive.
import * as THREE from 'three';
import { V3, aa, clamp } from '../units.js';
import { splitN, splitD, splitCenter } from '../split/split.js';
import { magnetWorld } from './magnets.js';
import { standUp } from '../stand/stand.js';
import { trimCorrectionAt } from '../fit/trim.js';

const NS = 32;                    // bore / post segments
const RIM_WARN_MM = 1.0;          // warn when a post stands closer than this to the plate edge

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vlen = (a) => Math.hypot(a[0], a[1], a[2]);
const vnorm = (a) => { const l = vlen(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// Sanitised dowel orientation / centre settings (new fields default to the legacy +Z arrangement).
function dowelConfig(state) {
  const d = (state.project && state.project.connectors && state.project.connectors.dowel) || {};
  const f = (v, dflt) => (Number.isFinite(Number(v)) ? Number(v) : dflt);
  const axis = d.axis === 'mid' || d.axis === 'low' || d.axis === 'com' ? d.axis : 'com';
  return {
    az: clamp(f(d.az, 0), 0, 360), el: clamp(f(d.el, 90), -90, 90), axis,
    offU: clamp(f(d.offU, 0), -60, 60), offV: clamp(f(d.offV, 0), -60, 60),
  };
}

// Base plane basis, identical to the display stand construction for the same az/el.
function baseBasis(az, el) {
  const W = standUp({ az, el });
  let U = cross([0, 0, 1], W);
  if (vlen(U) < 1e-6) U = cross([1, 0, 0], W);
  U = vnorm(U);
  const V = vnorm(cross(W, U));
  return { U, V, W };
}

function postBasis(dir) {
  const u = dir.clone().normalize();
  let e1 = V3(0, 0, 1).cross(u);
  if (e1.length() < 1e-6) e1 = V3(1, 0, 0).cross(u);
  e1.normalize();
  return { u, e1, e2: new THREE.Vector3().crossVectors(u, e1) };
}

function splitFrame(state, runtime) {
  const split = state.project.split, scale = state.project.fit.scale;
  const center = splitCenter(runtime, state.session ? state.session.selectedLigand : 0);
  const n = splitN(split), d = splitD(split, center, scale);
  return { scale, n, d };
}

// Volume centroid of the receptor mesh in model coordinates (falls back to the bbox centre).
function receptorCentroid(runtime) {
  const rec = runtime.receptor, geo = rec.geo;
  const pos = geo.attributes.position.array;
  const idx = geo.index ? geo.index.array : null;
  const nT = idx ? idx.length / 3 : pos.length / 9;
  let vol = 0, mx = 0, my = 0, mz = 0;
  for (let t = 0; t < nT; t++) {
    const ia = idx ? idx[3 * t] : 3 * t, ib = idx ? idx[3 * t + 1] : 3 * t + 1, ic = idx ? idx[3 * t + 2] : 3 * t + 2;
    const ax = pos[3 * ia], ay = pos[3 * ia + 1], az = pos[3 * ia + 2];
    const bx = pos[3 * ib], by = pos[3 * ib + 1], bz = pos[3 * ib + 2];
    const cx = pos[3 * ic], cy = pos[3 * ic + 1], cz = pos[3 * ic + 2];
    const v = (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
    vol += v;
    mx += v * (ax + bx + cx) / 4; my += v * (ay + by + cy) / 4; mz += v * (az + bz + cz) / 4;
  }
  if (Math.abs(vol) > 1e-9) return [mx / vol, my / vol, mz / vol];
  if (rec.lo && rec.hi) return [(rec.lo.x + rec.hi.x) / 2, (rec.lo.y + rec.hi.y) / 2, (rec.lo.z + rec.hi.z) / 2];
  return null;
}

function addGridCell(g, key, h) {
  const e = g.get(key);
  if (!e) g.set(key, { min: h, max: h });
  else { if (h < e.min) e.min = h; if (h > e.max) e.max = h; }
}

// One candidate site in base-plane coordinates (u,v) with heights along W (angstrom, model origin).
// The bore floor sits `useDepth` above the highest lower-skin point under the bore footprint.
function postSite(ctx, side, u, v, g) {
  const { cell, holeR, scale, dowel } = ctx;
  const R = Math.ceil(holeR * 1.4 / cell);
  const a0 = Math.floor(u / cell), b0 = Math.floor(v / cell);
  let low = Infinity, rim = Infinity, top = Infinity, hi = -Infinity;
  const planeAbove = ctx.planeAbove[side];
  for (let i = a0 - R; i <= a0 + R; i++) for (let j = b0 - R; j <= b0 + R; j++) {
    const q = g.get(i + ',' + j);
    if (!q) continue;
    const cu = (i + 0.5) * cell, cv = (j + 0.5) * cell;
    const rr = Math.hypot(cu - u, cv - v);
    if (rr <= holeR) { if (q.min < low) low = q.min; }
    if (rr <= holeR * 1.1) { if (q.min > hi) hi = q.min; }
    if (rr <= holeR) {
      const up = planeAbove ? (ctx.d - ctx.nU * cu - ctx.nV * cv) / ctx.nW : q.max;
      if (up < top) top = up;
    } else if (rr <= holeR * 1.4) { if (q.min < rim) rim = q.min; }
  }
  if (!isFinite(low)) return null;
  const mouth = Math.max(isFinite(rim) ? rim : low, low);
  const avail = (top - hi) * scale;
  const useDepth = Math.min(dowel.depth, Math.max(0, avail - 0.4));
  return { u, v, low, hi, mouth, rise: mouth - low, top, avail, useDepth, floor: hi + aa(useDepth, scale) };
}

// Every spot where a post can stand in this half inside the base plate: a local low of the lower skin
// with enough material above the bore floor, clear of magnet pockets and with the post on the plate.
function postSites(ctx, side, g, other) {
  const { state, runtime, cm, scale, cell, holeR, baseR, postR, u0, v0, U, V } = ctx;
  const maxSiteR = baseR - postR - aa(0.05, scale);
  if (!(maxSiteR > 0)) return [];
  const obs = [];
  const magnets = (state.project.connectors && state.project.connectors.magnets) || [];
  for (const m of magnets) {
    if (m.host !== side) continue;
    const w = { pos: new THREE.Vector3(), axis: new THREE.Vector3() };
    magnetWorld(m, state, runtime, w, true);
    const mu = w.pos.x * U[0] + w.pos.y * U[1] + w.pos.z * U[2];
    const mv = w.pos.x * V[0] + w.pos.y * V[1] + w.pos.z * V[2];
    obs.push({ u: mu, v: mv, r: m.radius + aa(cm.holeGap, scale) + holeR + aa(0.6, scale) });
  }
  const R = Math.ceil(holeR * 1.4 / cell);
  const out = [];
  for (const [k] of g) {
    const a = k.split(',').map(Number);
    const u = (a[0] + 0.5) * cell, v = (a[1] + 0.5) * cell;
    const dist = Math.hypot(u - u0, v - v0);
    if (dist > maxSiteR + 1e-9) continue;
    if (obs.some((o) => Math.hypot(u - o.u, v - o.v) < o.r)) continue;
    const s = postSite(ctx, side, u, v, g);
    if (!s) continue;
    let nb = Infinity, oLo = Infinity, oHi = -Infinity;
    for (let i = a[0] - R; i <= a[0] + R; i++) for (let j = a[1] - R; j <= a[1] + R; j++) {
      if (Math.hypot((i + 0.5) * cell - u, (j + 0.5) * cell - v) > holeR) continue;
      const q = g.get(i + ',' + j);
      if (q && !(i === a[0] && j === a[1]) && q.min < nb) nb = q.min;
      const o = other.get(i + ',' + j);
      if (o) { if (o.min < oLo) oLo = o.min; if (o.max > oHi) oHi = o.max; }
    }
    if (!isFinite(nb) || nb <= s.low + 1e-9) continue;              // not a local low
    s.room = (s.top - s.floor) * scale;                           // material above the bore floor, mm
    s.avail = (s.top - s.mouth) * scale;                          // material above the mouth, mm
    s.clear = !(isFinite(oLo) && oLo < s.floor && oHi > s.low);     // the other half is not in the way
    s.over = isFinite(oLo) && oHi > s.floor;                        // the other half hangs above the post
    s.dist = dist;
    out.push(s);
  }
  return out;
}

// Best A/B pair among the local-low candidate sites (same scoring as the legacy auto search, now in
// the base plane and constrained to sites on the plate around the chosen centre).
function findAutoPair(ctx, listA, listB) {
  const { dowel, scale, postR, baseR } = ctx;
  const l = Math.hypot(ctx.nU, ctx.nV), hasDir = l > 0.05;
  const nU = hasDir ? ctx.nU / l : 0, nV = hasDir ? ctx.nV / l : 0;
  const pick = (list) => list.filter((s) => s.clear && s.avail >= 0.5)
    .sort((x, y) => y.avail - x.avail).slice(0, 200);
  const A = pick(listA), B = pick(listB);
  let best = null;
  for (const a of A) for (const b of B) {
    const du = b.u - a.u, dv = b.v - a.v, L_A = Math.hypot(du, dv), L = L_A * scale;
    if (L < 2 * postR * scale + 3) continue;
    let align = 1, alignCost = 0;
    if (hasDir) {
      align = (du * nU + dv * nV) / (L_A || 1);
      if (align <= 0) continue;
      alignCost = 2 * (1 - align);
    }
    const depthCost = 0.1 * ((dowel.depth - a.useDepth) + (dowel.depth - b.useDepth));
    const rimCost = 0.6 * (Math.max(0, 1.5 - (baseR - a.dist - postR) * scale) + Math.max(0, 1.5 - (baseR - b.dist - postR) * scale));
    const cost = 0.35 * Math.abs(a.floor - b.floor) * scale + alignCost + 0.03 * L
      + (a.over ? 0.5 : 0) + (b.over ? 0.5 : 0) + 0.03 * (a.dist + b.dist) * scale + depthCost + rimCost;
    if (!best || cost < best.cost) best = { a, b, cost, align, L };
  }
  return best;
}

// Robust fallback when no auto pair qualifies: relaxed pair search over the candidate sites (preferring
// clear sites and lowest-point sites of each half) that still keeps both posts on the plate and apart.
function findFallbackPair(ctx, gA, gB, listA, listB) {
  const { dowel, scale, postR, baseR, u0, v0 } = ctx;
  const maxSiteR = baseR - postR - aa(0.05, scale);
  const candidates = (side, g, list, low) => {
    const map = new Map();
    const sorted = list.slice().sort((x, y) => (y.clear ? 1 : 0) - (x.clear ? 1 : 0) || y.avail - x.avail);
    for (const s of sorted) {
      const key = s.u + ',' + s.v;
      if (!map.has(key)) map.set(key, s);
    }
    if (low && isFinite(low.h)) {
      const s = postSite(ctx, side, low.u, low.v, g);
      if (s) {
        const key = s.u + ',' + s.v;
        if (!map.has(key)) {
          s.dist = Math.hypot(s.u - u0, s.v - v0);
          if (s.dist <= maxSiteR + 1e-9) {
            s.avail = (s.top - s.mouth) * scale;
            s.clear = null; s.over = false;
            map.set(key, s);
          }
        }
      }
    }
    return Array.from(map.values()).slice(0, 200);
  };
  const A = candidates('A', gA, listA, ctx.lowA), B = candidates('B', gB, listB, ctx.lowB);
  let best = null;
  for (const a of A) for (const b of B) {
    const du = b.u - a.u, dv = b.v - a.v, ds = Math.hypot(du, dv), L = ds * scale;
    if (L < 2 * postR * scale + 0.5) continue;                 // keep the post holes apart
    const depthCost = 0.1 * ((dowel.depth - a.useDepth) + (dowel.depth - b.useDepth));
    const rimCost = 0.6 * (Math.max(0, 1.5 - (baseR - a.dist - postR) * scale) + Math.max(0, 1.5 - (baseR - b.dist - postR) * scale));
    const cost = 0.35 * Math.abs(a.floor - b.floor) * scale + 0.03 * L
      + (a.over ? 0.5 : 0) + (b.over ? 0.5 : 0)
      + 0.03 * (a.dist + b.dist) * scale + depthCost + rimCost
      + (a.clear === false ? 1 : 0) + (b.clear === false ? 1 : 0);
    if (!best || cost < best.cost) best = { a, b, cost, L };
  }
  return best;
}

// The lowest lower-skin height (of either half) under a disc of radius r around (u0,v0), from the grids.
function gridLowestUnder(gA, gB, u0, v0, r, cell) {
  const R = Math.ceil(r / cell);
  const a0 = Math.floor(u0 / cell), b0 = Math.floor(v0 / cell);
  let z = Infinity;
  for (let i = a0 - R; i <= a0 + R; i++) for (let j = b0 - R; j <= b0 + R; j++) {
    if (Math.hypot((i + 0.5) * cell - u0, (j + 0.5) * cell - v0) > r) continue;
    const q = gA.get(i + ',' + j), o = gB.get(i + ',' + j);
    if (q && q.min < z) z = q.min;
    if (o && o.min < z) z = o.min;
  }
  return z;
}

function anchorOf(s, basis) {
  const { U, V, W } = basis;
  const px = U[0] * s.u + V[0] * s.v + W[0] * s.low;
  const py = U[1] * s.u + V[1] * s.v + W[1] * s.low;
  const pz = U[2] * s.u + V[2] * s.v + W[2] * s.low;
  return {
    pole: V3(px, py, pz),
    rise: s.rise, mouth: s.mouth, floor: s.floor,
    inward: V3(W[0], W[1], W[2]),
    site: {
      u: s.u, v: s.v, low: s.low, hi: s.hi, top: s.top, useDepth: s.useDepth,
      avail: s.avail, dist: s.dist, clear: s.clear, over: !!s.over,
    },
  };
}

function makeFrame(basis, u0, v0, bottom) {
  const { U, V, W } = basis;
  const o = [
    u0 * U[0] + v0 * V[0] + bottom * W[0],
    u0 * U[1] + v0 * V[1] + bottom * W[1],
    u0 * U[2] + v0 * V[2] + bottom * W[2],
  ];
  return { U: U.slice(), V: V.slice(), W: W.slice(), center_model: o, origin_model: o.slice() };
}

function invalidPlan(base, reason) {
  const { scale, cfg, basis, u0, v0, baseR, postR, depth, dowel } = base;
  return {
    valid: false, reason, warnings: [], auto: false, scale,
    frame: makeFrame(basis, u0, v0, 0),
    orientation: { az: cfg.az, el: cfg.el }, axis: cfg.axis, offU: cfg.offU, offV: cfg.offV,
    u0, v0, top: 0, bottom: 0, thickness: 0,
    baseR, postR, depth,
    baseDia: dowel.baseDiameter, baseThk: dowel.baseThickness, postDia: dowel.diameter,
    holeDepth: dowel.depth, gap: dowel.gap,
    baseDiameter: dowel.baseDiameter, baseThickness: dowel.baseThickness, diameter: dowel.diameter,
    spread: 0, rim: 0, A: null, B: null, posts: null, C: V3(0, 0, 0),
  };
}

// The shared plan in the base frame. Plate top sits at the minimum lower-skin height over the plate
// footprint (never digs into the model); posts run from the plate top up to the bore floors.
export function dowelPlan(state, runtime) {
  const dowel = state.project.connectors.dowel;
  if (!dowel || !dowel.enabled || !state.project.split || !state.project.split.enabled || !runtime || !runtime.receptor || !runtime.receptor.geo) return null;
  const pos = runtime.receptor.positions;
  if (!pos || pos.length < 9) return null;
  const scale = state.project.fit.scale;
  const cfg = dowelConfig(state);
  const basis = baseBasis(cfg.az, cfg.el);
  const { U, V, W } = basis;
  const frame0 = splitFrame(state, runtime);
  const n = frame0.n, d = frame0.d;
  const nU = n.x * U[0] + n.y * U[1] + n.z * U[2];
  const nV = n.x * V[0] + n.y * V[1] + n.z * V[2];
  const nW = n.x * W[0] + n.y * W[1] + n.z * W[2];
  const cell = aa(1, scale);
  const gA = new Map(), gB = new Map();
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  let hLow = Infinity, uLow = 0, vLow = 0;
  const lowA = { h: Infinity, u: 0, v: 0 }, lowB = { h: Infinity, u: 0, v: 0 };
  let countA = 0, countB = 0;
  for (let i = 0; i < pos.length; i += 3) {
    const px = pos[i], py = pos[i + 1], pz = pos[i + 2];
    const u = px * U[0] + py * U[1] + pz * U[2];
    const v = px * V[0] + py * V[1] + pz * V[2];
    const h = px * W[0] + py * W[1] + pz * W[2];
    if (u < uMin) uMin = u; if (u > uMax) uMax = u;
    if (v < vMin) vMin = v; if (v > vMax) vMax = v;
    if (h < hLow) { hLow = h; uLow = u; vLow = v; }
    const s = nU * u + nV * v + nW * h - d;
    const key = Math.floor(u / cell) + ',' + Math.floor(v / cell);
    if (s <= 0) {
      countA++;
      addGridCell(gA, key, h);
      if (h < lowA.h) { lowA.h = h; lowA.u = u; lowA.v = v; }
    }
    if (s >= 0) {
      countB++;
      addGridCell(gB, key, h);
      if (h < lowB.h) { lowB.h = h; lowB.u = u; lowB.v = v; }
    }
  }
  const cen = receptorCentroid(runtime);
  const cenU = cen ? cen[0] * U[0] + cen[1] * U[1] + cen[2] * U[2] : (uMin + uMax) / 2;
  const cenV = cen ? cen[0] * V[0] + cen[1] * V[1] + cen[2] * V[2] : (vMin + vMax) / 2;
  let au, av;
  if (!isFinite(uMin)) { au = 0; av = 0; }
  else if (cfg.axis === 'low') { au = uLow; av = vLow; }
  else if (cfg.axis === 'mid') { au = (uMin + uMax) / 2; av = (vMin + vMax) / 2; }
  else { au = cenU; av = cenV; }
  const u0 = au + aa(cfg.offU, scale), v0 = av + aa(cfg.offV, scale);
  const baseR = aa(dowel.baseDiameter / 2, scale), postR = aa(dowel.diameter / 2, scale), depth = aa(dowel.depth, scale);
  const base = { scale, cfg, basis, u0, v0, baseR, postR, depth, dowel };
  if (!isFinite(uMin)) return invalidPlan(base, '模型没有可用的表面，无法生成立柱底板');
  if (countA === 0 || countB === 0) return invalidPlan(base, '切面未将模型分成两半，无法放置立柱');
  if (!(baseR - postR - aa(0.05, scale) > 0)) return invalidPlan(base, '底板直径过小，无法容纳立柱');
  const cm = state.project.connectors.magnet || { holeGap: 0.15, holeDepth: 2, holesEnabled: true };
  const holeR = postR + aa(dowel.gap, scale);
  const ctx = {
    state, runtime, dowel, cm, scale, cell, holeR, baseR, postR, u0, v0, U, V, W,
    n, d, nU, nV, nW,
    planeAbove: { A: nW > 0.05, B: nW < -0.05 },
    gA, gB, lowA, lowB,
  };
  const listA = postSites(ctx, 'A', gA, gB), listB = postSites(ctx, 'B', gB, gA);
  const autoPair = findAutoPair(ctx, listA, listB);
  let pair = autoPair, auto = !!autoPair;
  if (!pair) {
    pair = findFallbackPair(ctx, gA, gB, listA, listB);
    auto = false;
  }
  if (!pair) return invalidPlan(base, '底板上没有可用的立柱位置');
  const SA = pair.a, SB = pair.b;
  if (SA.dist == null) SA.dist = Math.hypot(SA.u - u0, SA.v - v0);
  if (SB.dist == null) SB.dist = Math.hypot(SB.u - u0, SB.v - v0);
  const spread = Math.hypot(SB.u - SA.u, SB.v - SA.v) * scale;
  const gridTop = gridLowestUnder(gA, gB, u0, v0, baseR, cell);
  const topBase = isFinite(gridTop) ? gridTop : Math.min(SA.low, SB.low);
  const top = Math.min(topBase, SA.low, SB.low);
  const bottom = top - aa(dowel.baseThickness, scale);
  const anchorA = anchorOf(SA, basis);
  const anchorB = anchorOf(SB, basis);
  const posts = {
    A: { anchor: anchorA, floor: anchorA.floor, len: SA.floor - top },
    B: { anchor: anchorB, floor: anchorB.floor, len: SB.floor - top },
  };
  const rim = Math.min(baseR - SA.dist - postR, baseR - SB.dist - postR) * scale;
  const warnings = [];
  if (rim < RIM_WARN_MM) warnings.push('立柱距底板边缘过近');
  if (!auto) warnings.push('未找到自动配对，已改用兜底柱位');
  if (SA.clear === false || SB.clear === false) warnings.push('立柱可能与其他半干涉');
  return {
    valid: true, reason: '', warnings, auto, scale,
    frame: makeFrame(basis, u0, v0, bottom),
    orientation: { az: cfg.az, el: cfg.el }, axis: cfg.axis, offU: cfg.offU, offV: cfg.offV,
    u0, v0, top, bottom, thickness: top - bottom,
    baseR, postR, depth,
    baseDia: dowel.baseDiameter, baseThk: dowel.baseThickness, postDia: dowel.diameter,
    holeDepth: dowel.depth, gap: dowel.gap,
    baseDiameter: dowel.baseDiameter, baseThickness: dowel.baseThickness, diameter: dowel.diameter,
    spread, rim, A: anchorA, B: anchorB, posts, C: V3(0, 0, 0),
  };
}

// ---- hole drilling (ported, generalized to an arbitrary inward axis) ------------------------
function clipPoly(poly, nx, ny, nz, d, hits) {
  const inn = [], out = [];
  const m = poly.length;
  for (let i = 0; i < m; i++) {
    const a = poly[i], b = poly[(i + 1) % m];
    const da = nx * a[0] + ny * a[1] + nz * a[2] - d;
    const db = nx * b[0] + ny * b[1] + nz * b[2] - d;
    const aIn = da <= 0, bIn = db <= 0;
    if (aIn) inn.push(a); else out.push(a);
    if (aIn !== bIn) {
      const t = da / (da - db);
      const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      inn.push(p); out.push(p);
      if (hits) hits.push(p);
    }
  }
  return { inn, out };
}

function fan(out, poly) {
  for (let i = 1; i + 1 < poly.length; i++) {
    const a = poly[0], b = poly[i], c = poly[i + 1];
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (Math.abs(nx) + Math.abs(ny) + Math.abs(nz) < 1e-14) continue;
    out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  }
}

function triN(t, o) {
  const ax = t[o], ay = t[o + 1], az = t[o + 2];
  const ux = t[o + 3] - ax, uy = t[o + 4] - ay, uz = t[o + 5] - az;
  const vx = t[o + 6] - ax, vy = t[o + 7] - ay, vz = t[o + 8] - az;
  return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}

function swapV(t, o, i, j) {
  for (let c = 0; c < 3; c++) { const q = t[o + i * 3 + c]; t[o + i * 3 + c] = t[o + j * 3 + c]; t[o + j * 3 + c] = q; }
}

// closest distance from a point to a 2D segment
function segDist2(px, py, qx, qy, x, y) {
  const vx = qx - px, vy = qy - py, wx = x - px, wy = y - py;
  const l2 = vx * vx + vy * vy;
  let t = l2 > 0 ? (wx * vx + wy * vy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const dx = x - (px + vx * t), dy = y - (py + vy * t);
  return dx * dx + dy * dy;
}

// does the 2D projection of a triangle come within r of (x,y)? exact, so a big cut cap triangle is not skipped
function triHitsCircle(P, x, y, r2) {
  const ax = P[0][0], ay = P[0][1], bx = P[1][0], by = P[1][1], cx = P[2][0], cy = P[2][1];
  const d1 = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  const d2 = (cx - bx) * (y - by) - (cy - by) * (x - bx);
  const d3 = (ax - cx) * (y - cy) - (ay - cy) * (x - cx);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0, hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  if (!(hasNeg && hasPos)) return true;
  return Math.min(segDist2(ax, ay, bx, by, x, y), segDist2(bx, by, cx, cy, x, y), segDist2(cx, cy, ax, ay, x, y)) <= r2;
}

// Drill a blind hole into a half: everything inside a polygonal cylinder along anchor.inward is removed
// and the wall plus a flat bottom are rebuilt, so the post fits into it. Coordinates are transformed
// into the anchor's local drilling frame (axis +Z) and back, so any post axis works.
export function drillPostHole(tris, anchor, holeR, depth) {
  const B = postBasis(anchor.inward), u = B.u, e1 = B.e1, e2 = B.e2, pole = anchor.pole;
  const nT = tris.length / 9;
  const loc = new Float64Array(tris.length);
  for (let t = 0; t < nT; t++) {
    for (let k = 0; k < 3; k++) {
      const o = t * 9 + k * 3;
      const dx = tris[o] - pole.x, dy = tris[o + 1] - pole.y, dz = tris[o + 2] - pole.z;
      loc[o] = dx * e1.x + dy * e1.y + dz * e1.z;
      loc[o + 1] = dx * e2.x + dy * e2.y + dz * e2.z;
      loc[o + 2] = dx * u.x + dy * u.y + dz * u.z;
    }
  }
  const out = [], poly2 = [];
  for (let i = 0; i < NS; i++) { const a = i / NS * Math.PI * 2; poly2.push([Math.cos(a) * holeR, Math.sin(a) * holeR]); }
  const planes = [];
  planes.push({ n: [0, 0, 1], d: depth, face: -1, radial: false });
  for (let i = 0; i < NS; i++) {
    const p0 = poly2[i], p1 = poly2[(i + 1) % NS];
    let nx = p1[1] - p0[1], ny = -(p1[0] - p0[0]);
    const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
    planes.push({ n: [nx, ny, 0], d: nx * p0[0] + ny * p0[1], face: i, radial: true });
  }
  const faceHits = new Array(NS);
  const r2 = holeR * holeR;
  for (let t = 0; t < nT; t++) {
    const o = t * 9;
    const P = [[loc[o], loc[o + 1], loc[o + 2]], [loc[o + 3], loc[o + 4], loc[o + 5]], [loc[o + 6], loc[o + 7], loc[o + 8]]];
    let zMin = Infinity;
    for (const p of P) if (p[2] < zMin) zMin = p[2];
    if (zMin > depth || !triHitsCircle(P, 0, 0, r2)) { fan(out, P); continue; }
    let R = P;
    for (const pl of planes) {
      if (R.length < 3) break;
      const h = pl.radial ? (faceHits[pl.face] || (faceHits[pl.face] = [])) : null;
      const c = clipPoly(R, pl.n[0], pl.n[1], pl.n[2], pl.d, h);
      if (c.out.length >= 3) fan(out, c.out);
      R = c.inn;
    }
  }
  const mouthRel = anchor.mouth !== undefined && anchor.mouth !== null ? anchor.mouth - pole.dot(u) : 0;
  const corner = [];
  for (let i = 0; i < NS; i++) {
    const a = i / NS * Math.PI * 2;
    const cx = Math.cos(a) * holeR, cy = Math.sin(a) * holeR;
    let z = Infinity;
    for (let t = 0; t < nT; t++) {
      const o = t * 9;
      const ax = loc[o], ay = loc[o + 1], az = loc[o + 2];
      const bx = loc[o + 3], by = loc[o + 4], bz = loc[o + 5];
      const cx2 = loc[o + 6], cy2 = loc[o + 7], cz2 = loc[o + 8];
      const v0x = bx - ax, v0y = by - ay, v1x = cx2 - ax, v1y = cy2 - ay, v2x = cx - ax, v2y = cy - ay;
      const d00 = v0x * v0x + v0y * v0y, d01 = v0x * v1x + v0y * v1y, d11 = v1x * v1x + v1y * v1y;
      const den = d00 * d11 - d01 * d01;
      if (Math.abs(den) < 1e-14) continue;
      const d20 = v2x * v0x + v2y * v0y, d21 = v2x * v1x + v2y * v1y;
      const w1 = (d11 * d20 - d01 * d21) / den, w2 = (d00 * d21 - d01 * d20) / den;
      const w0 = 1 - w1 - w2;
      if (w0 < -1e-9 || w1 < -1e-9 || w2 < -1e-9) continue;
      const zz = w0 * az + w1 * bz + w2 * cz2;
      if (zz < z) z = zz;
    }
    corner.push([cx, cy, isFinite(z) ? z : mouthRel]);
  }
  const loop = [];
  for (let i = 0; i < NS; i++) {
    const hits = faceHits[i];
    const p0 = poly2[i], p1 = poly2[(i + 1) % NS];
    const ex = p1[0] - p0[0], ey = p1[1] - p0[1], el = ex * ex + ey * ey;
    const items = [];
    for (const p of hits || []) {
      if (p[2] > depth - 1e-6) continue;
      const t = ((p[0] - p0[0]) * ex + (p[1] - p0[1]) * ey) / el;
      if (t < -1e-6 || t > 1 + 1e-6) continue;
      items.push({ p, t });
    }
    if (i === 0) items.push({ p: corner[0], t: 0 });
    items.push({ p: corner[(i + 1) % NS], t: 1 });
    items.sort((a, b) => a.t - b.t);
    let lastT = -Infinity;
    for (const it of items) {
      if (it.t - lastT < 1e-6) continue;
      lastT = it.t;
      loop.push({ p: it.p, ang: i + it.t });
    }
  }
  const ringAt = (j) => {
    const c = poly2[((j % NS) + NS) % NS];
    return [c[0], c[1], depth];
  };
  const nLoop = loop.length;
  for (let i = 0; i < nLoop; i++) {
    const a = loop[i], b = loop[(i + 1) % nLoop];
    const bAng = i + 1 < nLoop ? b.ang : b.ang + NS;
    const ia = Math.round(a.ang), ib = Math.round(bAng);
    const poly = [a.p, b.p];
    for (let j = ib; j >= ia; j--) poly.push(ringAt(j));
    const before = out.length;
    fan(out, poly);
    if (out.length > before) {
      const nrm = triN(out, before);
      const mx = poly[0][0], my = poly[0][1];
      if (nrm[0] * mx + nrm[1] * my > 0) for (let q = before; q < out.length; q += 9) swapV(out, q, 1, 2);
    }
  }
  const bot = [];
  for (let j = 0; j < NS; j++) bot.push(ringAt(j));
  const bt = [];
  fan(bt, bot);
  for (let i = 0; i < bt.length; i += 9) {
    const nrm = triN(bt, i);
    if (nrm[2] > 0) swapV(bt, i, 1, 2);
  }
  for (let i = 0; i < bt.length; i++) out.push(bt[i]);
  const outM = [];
  for (let i = 0; i < out.length; i += 3) {
    const x = out[i], y = out[i + 1], z = out[i + 2];
    outM.push(
      pole.x + x * e1.x + y * e2.x + z * u.x,
      pole.y + x * e1.y + y * e2.y + z * u.y,
      pole.z + x * e1.z + y * e2.z + z * u.z);
  }
  return outM;
}

// ---- base + posts (base frame: plate flat on z=0, posts up +Z) -----------------------------
// a vertical cylinder (axis +Z) between two levels, with optional caps
function vCyl(cx, cy, r, u0, u1, ns, capTop, capBot, out) {
  for (let k = 0; k < ns; k++) {
    const a0 = k / ns * Math.PI * 2, a1 = (k + 1) / ns * Math.PI * 2, am = (a0 + a1) / 2;
    const A = [cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, u0];
    const Bp = [cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, u0];
    const Cc = [cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, u1];
    const D = [cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, u1];
    const before = out.length;
    fan(out, [A, Bp, Cc]);
    fan(out, [A, Cc, D]);
    if (out.length > before) {
      const n = triN(out, before);
      if (n[0] * Math.cos(am) + n[1] * Math.sin(am) < 0) { swapV(out, before, 1, 2); swapV(out, before + 9, 1, 2); }
    }
  }
  if (capTop) {
    const c0 = out.length;
    for (let k = 0; k < ns; k++) {
      const a0 = k / ns * Math.PI * 2, a1 = (k + 1) / ns * Math.PI * 2;
      fan(out, [[cx, cy, u1], [cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, u1], [cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, u1]]);
    }
    for (let i = c0; i < out.length; i += 9) if (triN(out, i)[2] < 0) swapV(out, i, 1, 2);
  }
  if (capBot) {
    const c0 = out.length;
    for (let k = 0; k < ns; k++) {
      const a0 = k / ns * Math.PI * 2, a1 = (k + 1) / ns * Math.PI * 2;
      fan(out, [[cx, cy, u0], [cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, u0], [cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, u0]]);
    }
    for (let i = c0; i < out.length; i += 9) if (triN(out, i)[2] > 0) swapV(out, i, 1, 2);
  }
}

// The plate top: a disc with one circular hole per post. Same 64/32 segment split as the plate wall
// and the posts, so the whole base is watertight.
function baseTopFace(R, holes, z, out) {
  const N = 64, outer = [];
  for (let k = 0; k < N; k++) { const a = k / N * Math.PI * 2; outer.push(new THREE.Vector2(Math.cos(a) * R, Math.sin(a) * R)); }
  const hs = holes.map((h) => {
    const pts = [];
    for (let k = 0; k < NS; k++) { const a = k / NS * Math.PI * 2; pts.push(new THREE.Vector2(h.x + Math.cos(a) * h.r, h.y + Math.sin(a) * h.r)); }
    return pts;
  });
  const pts = outer.concat(...hs);
  const faces = THREE.ShapeUtils.triangulateShape(outer, hs);
  for (const t of faces) {
    const a = pts[t[0]], b = pts[t[1]], c = pts[t[2]];
    const cr = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    if (Math.abs(cr) < 1e-12) continue;
    if (cr > 0) out.push(a.x, a.y, z, b.x, b.y, z, c.x, c.y, z);
    else out.push(a.x, a.y, z, c.x, c.y, z, b.x, b.y, z);
  }
}

function modelToBasePoint(plan, p) {
  const f = plan.frame, U = f.U, V = f.V, W = f.W, o = f.center_model;
  const dx = p.x - o[0], dy = p.y - o[1], dz = p.z - o[2];
  return {
    x: dx * U[0] + dy * U[1] + dz * U[2],
    y: dx * V[0] + dy * V[1] + dz * V[2],
    z: dx * W[0] + dy * W[1] + dz * W[2],
  };
}

function toBaseInPlace(tris, frame) {
  const U = frame.U, V = frame.V, W = frame.W, o = frame.center_model;
  for (let i = 0; i < tris.length; i += 3) {
    const dx = tris[i] - o[0], dy = tris[i + 1] - o[1], dz = tris[i + 2] - o[2];
    tris[i] = dx * U[0] + dy * U[1] + dz * U[2];
    tris[i + 1] = dx * V[0] + dy * V[1] + dz * V[2];
    tris[i + 2] = dx * W[0] + dy * W[1] + dz * W[2];
  }
  return tris;
}

function looksLikePlan(v) {
  return !!(v && v.frame && v.frame.U && v.frame.center_model && Object.prototype.hasOwnProperty.call(v, 'valid'));
}

function resolvePlan(state, runtime, plan) {
  if (plan) return plan;
  if (looksLikePlan(state)) return state;
  return dowelPlan(state, runtime);
}

// the merged base: a round plate with the two posts standing on it, in the base frame (angstrom)
export function buildBasePart(plan) {
  const p = plan;
  if (!p || p.valid === false || !p.posts) return [];
  const out = [], R = p.baseR, T = p.top - p.bottom, n = 64;
  for (let k = 0; k < n; k++) {
    const a0 = k / n * Math.PI * 2, a1 = (k + 1) / n * Math.PI * 2;
    fan(out, [[0, 0, 0], [Math.cos(a1) * R, Math.sin(a1) * R, 0], [Math.cos(a0) * R, Math.sin(a0) * R, 0]]);
  }
  vCyl(0, 0, R, 0, T, n, false, false, out);
  const holes = [], postTops = {};
  for (const side of ['A', 'B']) {
    const a = p.posts[side].anchor;
    const lp = modelToBasePoint(p, a.pole);
    const topZ = Math.max(T, a.floor - p.bottom);
    postTops[side] = { x: lp.x, y: lp.y, top: topZ };
    holes.push({ x: lp.x, y: lp.y, r: p.postR });
  }
  baseTopFace(R, holes, T, out);
  for (const side of ['A', 'B']) {
    const q = postTops[side];
    vCyl(q.x, q.y, p.postR, T, q.top, NS, true, false, out);
  }
  return out;
}

// the printed base + posts in the bed-flat base frame (bottom on z=0, plate centred at x=y=0)
export function dowelBaseTris(state, runtime, plan) {
  const p = resolvePlan(state, runtime, plan);
  if (!p || p.valid === false) return null;
  return { tris: buildBasePart(p), plan: p };
}

// base-frame triangles for the model-space preview via dowelMatrix(plan)
export function dowelPreviewTris(state, runtime, plan) {
  const p = resolvePlan(state, runtime, plan);
  if (!p || p.valid === false) return null;
  return { tris: buildBasePart(p), plan: p };
}

// base-frame (angstrom) -> model coordinates (angstrom): [U V W | center_model]
export function dowelMatrix(plan) {
  if (!plan || plan.valid === false || !plan.frame) return null;
  const f = plan.frame, o = f.center_model || f.origin_model;
  if (!f.U || !f.V || !f.W || !o) return null;
  const m = new THREE.Matrix4();
  m.set(
    f.U[0], f.V[0], f.W[0], o[0],
    f.U[1], f.V[1], f.W[1], o[1],
    f.U[2], f.V[2], f.W[2], o[2],
    0, 0, 0, 1);
  return m;
}

// ---- SDF half with the bore (marching tetrahedra, watertight by construction) --------------
// Shared setup for the SDF-marched half: the field is
//   max(receptor SDF + pocket offset + local trim correction, split half space,
//       -magnet holes, -bore cylinder along W)
// so the outer skin, the cut face, the magnet pockets and the bore are meshed as one closed surface.
// The local trim correction (runtime.trimCorrection / trimCorrectionAt) is added to the raw receptor
// SDF sample at the queried point; when trim is inactive it is skipped so the disabled path is
// unchanged bit-for-bit.
function sdfHalfContext(state, runtime, side, plan) {
  const p = resolvePlan(state, runtime, plan);
  if (!p || p.valid === false || !runtime || !runtime.receptor || !runtime.receptor.sdf) return null;
  const split = state.project.split, fit = state.project.fit, scale = fit.scale, cm = state.project.connectors.magnet;
  const planeCenter = splitCenter(runtime, state.session ? state.session.selectedLigand : 0);
  const n = splitN(split), d = splitD(split, planeCenter, scale), sgn = side === 'A' ? 1 : -1;
  const dR = aa(fit.pocketOffset, scale);
  const a = p.posts[side].anchor;
  const Wv = a.inward;
  const holeR = p.postR + aa(p.gap, scale);
  const pole = a.pole;
  const lowH = pole.x * Wv.x + pole.y * Wv.y + pole.z * Wv.z;
  const boreSpan = a.floor - lowH;
  const inw = n.clone().multiplyScalar(-sgn);
  const holes = [];
  if (cm.holesEnabled) for (const m of state.project.connectors.magnets || []) {
    if (m.host !== side) continue;
    const w = { pos: new THREE.Vector3(), axis: new THREE.Vector3() };
    magnetWorld(m, state, runtime, w, true);
    holes.push({ c: w.pos, ax: inw, r: m.radius + aa(cm.holeGap, scale), dep: aa(cm.holeDepth, scale) });
  }
  const SDFR = runtime.receptor.sdf;
  const hasTrim = !!runtime.trimCorrection;
  const field = (x, y, z, rv) => {
    let rec = rv + dR;
    if (hasTrim) rec += trimCorrectionAt(runtime, x, y, z);
    let v = Math.max(rec, sgn * (n.x * x + n.y * y + n.z * z - d));
    for (const h of holes) {
      const dx = x - h.c.x, dy = y - h.c.y, dz = z - h.c.z;
      const al = dx * h.ax.x + dy * h.ax.y + dz * h.ax.z;
      const px = dx - al * h.ax.x, py = dy - al * h.ax.y, pz = dz - al * h.ax.z;
      v = Math.max(v, -(Math.max(Math.hypot(px, py, pz) - h.r, -al, al - h.dep)));
    }
    const dx = x - pole.x, dy = y - pole.y, dz = z - pole.z;
    const al = dx * Wv.x + dy * Wv.y + dz * Wv.z;
    const rx = dx - al * Wv.x, ry = dy - al * Wv.y, rz = dz - al * Wv.z;
    v = Math.max(v, -(Math.max(Math.hypot(rx, ry, rz) - holeR, -al, al - boreSpan)));
    return v;
  };
  // the side's bounding box from the receptor vertices (model coordinates: SDF lattice is axis-aligned)
  const pos = runtime.receptor.positions;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (sgn * (n.x * x + n.y * y + n.z * z - d) > 0) continue;
    if (x < lo[0]) lo[0] = x; if (x > hi[0]) hi[0] = x;
    if (y < lo[1]) lo[1] = y; if (y > hi[1]) hi[1] = y;
    if (z < lo[2]) lo[2] = z; if (z > hi[2]) hi[2] = z;
  }
  if (!isFinite(lo[0])) return null;
  const h = SDFR.h, o = SDFR.o, NX = SDFR.nx, NY = SDFR.ny, NZ = SDFR.nz;
  const lut = SDFR.lut, sv = SDFR.v;
  const i0 = Math.max(0, Math.ceil((lo[0] - 2 * h - o[0]) / h)), i1 = Math.min(NX - 1, Math.floor((hi[0] + 2 * h - o[0]) / h));
  const j0 = Math.max(0, Math.ceil((lo[1] - 2 * h - o[1]) / h)), j1 = Math.min(NY - 1, Math.floor((hi[1] + 2 * h - o[1]) / h));
  const k0 = Math.max(0, Math.ceil((lo[2] - 2 * h - o[2]) / h)), k1 = Math.min(NZ - 1, Math.floor((hi[2] + 2 * h - o[2]) / h));
  const gx = i1 - i0 + 1, gy = j1 - j0 + 1, gz = k1 - k0 + 1;
  if (gx < 2 || gy < 2 || gz < 2) return null;
  return { p, sgn, n, d, dR, a, Wv, holeR, pole, boreSpan, hasTrim, runtime, holes, SDFR, field, h, o, NX, NY, NZ, lut, sv, i0, j0, k0, gx, gy, gz };
}

// Evaluate the shared field on the side's SDF-lattice grid (same node values as the exported mesh).
function sdfHalfGridValues(ctx) {
  const { field, h, o, NY, NZ, lut, sv, i0, j0, k0, gx, gy, gz } = ctx;
  const val = new Float32Array(gx * gy * gz);
  for (let i = 0; i < gx; i++) for (let j = 0; j < gy; j++) for (let k = 0; k < gz; k++) {
    const rv = lut[sv[((i + i0) * NY + (j + j0)) * NZ + (k + k0)] + 128];
    val[(i * gy + j) * gz + k] = field(o[0] + (i + i0) * h, o[1] + (j + j0) * h, o[2] + (k + k0) * h, rv);
  }
  return val;
}

// Same field evaluated on the side grid for stats only: inlined arithmetic (same formula/constants) avoids
// per-node closure, array loops and Math.hypot overhead while matching the exported grid values.
function sdfHalfStatsGridValues(ctx) {
  const { n, d, dR, Wv, pole, boreSpan, holeR, hasTrim, holes, runtime, h, o, NY, NZ, lut, sv, i0, j0, k0, gx, gy, gz } = ctx;
  const val = new Float32Array(gx * gy * gz);
  const hCount = holes.length;
  const wvx = Wv.x, wvy = Wv.y, wvz = Wv.z;
  const px0 = pole.x, py0 = pole.y, pz0 = pole.z;
  for (let i = 0; i < gx; i++) {
    const x = o[0] + (i + i0) * h;
    for (let j = 0; j < gy; j++) {
      const y = o[1] + (j + j0) * h;
      for (let k = 0; k < gz; k++) {
        const z = o[2] + (k + k0) * h;
        const rv = lut[sv[((i + i0) * NY + (j + j0)) * NZ + (k + k0)] + 128];
        let rec = rv + dR;
        if (hasTrim) rec += trimCorrectionAt(runtime, x, y, z);
        let v = Math.max(rec, ctx.sgn * (n.x * x + n.y * y + n.z * z - d));
        for (let m = 0; m < hCount; m++) {
          const ho = holes[m];
          const dx = x - ho.c.x, dy = y - ho.c.y, dz = z - ho.c.z;
          const al = dx * ho.ax.x + dy * ho.ax.y + dz * ho.ax.z;
          const rx = dx - al * ho.ax.x, ry = dy - al * ho.ax.y, rz = dz - al * ho.ax.z;
          const rad = Math.sqrt(rx * rx + ry * ry + rz * rz);
          v = Math.max(v, -(Math.max(rad - ho.r, -al, al - ho.dep)));
        }
        const dx = x - px0, dy = y - py0, dz = z - pz0;
        const al = dx * wvx + dy * wvy + dz * wvz;
        const rx = dx - al * wvx, ry = dy - al * wvy, rz = dz - al * wvz;
        const rad = Math.sqrt(rx * rx + ry * ry + rz * rz);
        v = Math.max(v, -(Math.max(rad - holeR, -al, al - boreSpan)));
        val[(i * gy + j) * gz + k] = v;
      }
    }
  }
  return val;
}

// The drilled half mesh in the base frame (marching tetrahedra, watertight by construction).
export function dowelHalfSdfTris(state, runtime, side, plan) {
  const c = sdfHalfContext(state, runtime, side, plan);
  if (!c) return null;
  const { p, dR, a, holeR, holes, SDFR, field, h, o, i0, j0, k0, gx, gy, gz } = c;
  const val = sdfHalfGridValues(c);
  const off = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const tets = [[0, 1, 3, 7], [0, 3, 2, 7], [0, 2, 6, 7], [0, 6, 4, 7], [0, 4, 5, 7], [0, 5, 1, 7]];
  const P = new Array(8), V = new Array(8);
  const out = [];
  const edge = (pp, qq, vp, vq) => {
    const t = vp / (vp - vq);
    return [pp[0] + (qq[0] - pp[0]) * t, pp[1] + (qq[1] - pp[1]) * t, pp[2] + (qq[2] - pp[2]) * t];
  };
  const tri = (A, Bb, C) => {
    const ux = Bb[0] - A[0], uy = Bb[1] - A[1], uz = Bb[2] - A[2];
    const vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
    const nx0 = uy * vz - uz * vy, ny0 = uz * vx - ux * vz, nz0 = ux * vy - uy * vx;
    if (Math.hypot(nx0, ny0, nz0) < 1e-12) return;
    const cx = (A[0] + Bb[0] + C[0]) / 3, cy = (A[1] + Bb[1] + C[1]) / 3, cz = (A[2] + Bb[2] + C[2]) / 3;
    const e = h * 0.5;
    const gx0 = field(cx + e, cy, cz, SDFR.at(cx + e, cy, cz) + dR) - field(cx - e, cy, cz, SDFR.at(cx - e, cy, cz) + dR);
    const gy0 = field(cx, cy + e, cz, SDFR.at(cx, cy + e, cz) + dR) - field(cx, cy - e, cz, SDFR.at(cx, cy - e, cz) + dR);
    const gz0 = field(cx, cy, cz + e, SDFR.at(cx, cy, cz + e) + dR) - field(cx, cy, cz - e, SDFR.at(cx, cy, cz - e) + dR);
    if (nx0 * gx0 + ny0 * gy0 + nz0 * gz0 < 0) out.push(A[0], A[1], A[2], C[0], C[1], C[2], Bb[0], Bb[1], Bb[2]);
    else out.push(A[0], A[1], A[2], Bb[0], Bb[1], Bb[2], C[0], C[1], C[2]);
  };
  for (let i = 0; i < gx - 1; i++) for (let j = 0; j < gy - 1; j++) for (let k = 0; k < gz - 1; k++) {
    for (let q = 0; q < 8; q++) {
      const qq = off[q];
      P[q] = [o[0] + (i + qq[0] + i0) * h, o[1] + (j + qq[1] + j0) * h, o[2] + (k + qq[2] + k0) * h];
      V[q] = val[((i + qq[0]) * gy + j + qq[1]) * gz + k + qq[2]];
    }
    for (const T of tets) {
      const vs = [V[T[0]], V[T[1]], V[T[2]], V[T[3]]];
      const ins = [vs[0] < 0, vs[1] < 0, vs[2] < 0, vs[3] < 0];
      const cnt = (ins[0] ? 1 : 0) + (ins[1] ? 1 : 0) + (ins[2] ? 1 : 0) + (ins[3] ? 1 : 0);
      if (cnt === 0 || cnt === 4) continue;
      const inIdx = [], outIdx = [];
      for (let q = 0; q < 4; q++) (ins[q] ? inIdx : outIdx).push(q);
      const pt = (x, y) => {
        const gi = (c) => [i + off[T[c]][0] + i0, j + off[T[c]][1] + j0, k + off[T[c]][2] + k0];
        const g1 = gi(x), g2 = gi(y);
        const first = g1[0] < g2[0] || (g1[0] === g2[0] && (g1[1] < g2[1] || (g1[1] === g2[1] && g1[2] < g2[2]))) ? x : y;
        const second = first === x ? y : x;
        return edge(P[T[first]], P[T[second]], vs[first], vs[second]);
      };
      if (cnt === 1) tri(pt(inIdx[0], outIdx[0]), pt(inIdx[0], outIdx[1]), pt(inIdx[0], outIdx[2]));
      else if (cnt === 3) tri(pt(outIdx[0], inIdx[0]), pt(outIdx[0], inIdx[1]), pt(outIdx[0], inIdx[2]));
      else {
        const a0 = pt(inIdx[0], outIdx[0]), b0 = pt(inIdx[0], outIdx[1]);
        const c0 = pt(inIdx[1], outIdx[1]), d0 = pt(inIdx[1], outIdx[0]);
        tri(a0, b0, c0); tri(a0, c0, d0);
      }
    }
  }
  toBaseInPlace(out, p.frame);
  return { tris: out, plan: p, holeR, depth: a.floor - a.mouth, magnets: holes.length };
}

// Fast geometry stats of the same SDF-marched half (base frame, angstrom): exact bbox + exact solid
// volume of the zero level set, computed per grid tetrahedron (linear field inside each tet) without
// finite-difference gradient sampling or triangle-soup allocation. Used by outputs.js metadata so table
// dims/volume match the exported STL while staying fast.
export function dowelHalfSdfStats(state, runtime, side, plan) {
  const c = sdfHalfContext(state, runtime, side, plan);
  if (!c) return null;
  const { p, a, holeR, holes, h, o, i0, j0, k0, gx, gy, gz } = c;
  const val = sdfHalfStatsGridValues(c);
  const off = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const tets = [[0, 1, 3, 7], [0, 3, 2, 7], [0, 2, 6, 7], [0, 6, 4, 7], [0, 4, 5, 7], [0, 5, 1, 7]];
  const P = new Array(8), V = new Array(8);
  const U = p.frame.U, Vf = p.frame.V, Wf = p.frame.W, O = p.frame.center_model;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity, vol = 0;
  const cellVol = h * h * h / 6;
  const addPoint = (q) => {
    const dx = q[0] - O[0], dy = q[1] - O[1], dz = q[2] - O[2];
    const bx = dx * U[0] + dy * U[1] + dz * U[2];
    const by = dx * Vf[0] + dy * Vf[1] + dz * Vf[2];
    const bz = dx * Wf[0] + dy * Wf[1] + dz * Wf[2];
    if (bx < x0) x0 = bx; if (bx > x1) x1 = bx;
    if (by < y0) y0 = by; if (by > y1) y1 = by;
    if (bz < z0) z0 = bz; if (bz > z1) z1 = bz;
  };
  const crossPoint = (pa, pb, va, vb) => {
    const t = va / (va - vb);
    return [pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t, pa[2] + (pb[2] - pa[2]) * t];
  };
  const triVolFrom = (A, Bb, C, R) => {
    const ax = A[0] - R[0], ay = A[1] - R[1], az = A[2] - R[2];
    const bx = Bb[0] - R[0], by = Bb[1] - R[1], bz = Bb[2] - R[2];
    const cx = C[0] - R[0], cy = C[1] - R[1], cz = C[2] - R[2];
    return Math.abs((ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6);
  };
  const tetEdges = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];
  const faces = [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]];
  for (let i = 0; i < gx - 1; i++) for (let j = 0; j < gy - 1; j++) for (let k = 0; k < gz - 1; k++) {
    let hasNeg = false, hasNonNeg = false;
    for (let q = 0; q < 8; q++) {
      const qq = off[q];
      const pv = val[((i + qq[0]) * gy + j + qq[1]) * gz + k + qq[2]];
      V[q] = pv;
      if (pv < 0) hasNeg = true; else hasNonNeg = true;
    }
    if (!hasNeg) continue;
    if (!hasNonNeg) { vol += h * h * h; continue; }   // whole cell inside
    for (let q = 0; q < 8; q++) {
      const qq = off[q];
      P[q] = [o[0] + (i + qq[0] + i0) * h, o[1] + (j + qq[1] + j0) * h, o[2] + (k + qq[2] + k0) * h];
    }
    for (const T of tets) {
      const vs = [V[T[0]], V[T[1]], V[T[2]], V[T[3]]];
      const ins = [vs[0] < 0, vs[1] < 0, vs[2] < 0, vs[3] < 0];
      const cnt = (ins[0] ? 1 : 0) + (ins[1] ? 1 : 0) + (ins[2] ? 1 : 0) + (ins[3] ? 1 : 0);
      if (cnt === 0) continue;
      if (cnt === 4) { vol += cellVol; continue; }
      const inIdx = [], outIdx = [];
      for (let q = 0; q < 4; q++) (ins[q] ? inIdx : outIdx).push(q);
      // bbox: all zero-level vertices are crossings on tetrahedron edges
      for (const e of tetEdges) {
        const ea = e[0], eb = e[1];
        if (ins[ea] !== ins[eb]) {
          const qa = off[T[ea]], qb = off[T[eb]];
          const firstA = qa[0] < qb[0] || (qa[0] === qb[0] && (qa[1] < qb[1] || (qa[1] === qb[1] && qa[2] < qb[2])));
          const f1 = firstA ? ea : eb, f2 = firstA ? eb : ea;
          addPoint(crossPoint(P[T[f1]], P[T[f2]], vs[f1], vs[f2]));
        }
      }
      if (cnt === 1) {
        const A = inIdx[0];
        let frac = 1;
        for (const q of outIdx) frac *= vs[A] / (vs[A] - vs[q]);
        vol += cellVol * frac;
      } else if (cnt === 3) {
        const D = outIdx[0];
        let frac = 1;
        for (const q of inIdx) frac *= vs[D] / (vs[D] - vs[q]);
        vol += cellVol * (1 - frac);
      } else {
        // two inside (A,B) and two outside (C,D): exact clipped-polytope volume via clipped tet faces + cap
        const A = inIdx[0], B = inIdx[1], C = outIdx[0], D = outIdx[1];
        const pA = P[T[A]], pB = P[T[B]];
        const R = [(pA[0] + pB[0]) / 2, (pA[1] + pB[1]) / 2, (pA[2] + pB[2]) / 2];
        for (const f of faces) {
          const tri = [0, 1, 2].map((q) => {
            const ci = f[q];
            return { p: P[T[ci]], v: vs[ci] };
          });
          const poly = [];
          for (let e = 0; e < 3; e++) {
            const va = tri[e], vb = tri[(e + 1) % 3];
            if (va.v <= 0) poly.push(va.p);
            if ((va.v <= 0) !== (vb.v <= 0)) poly.push(crossPoint(va.p, vb.p, va.v, vb.v));
          }
          for (let q = 1; q + 1 < poly.length; q++) vol += triVolFrom(poly[0], poly[q], poly[q + 1], R);
        }
        const pAC = crossPoint(pA, P[T[C]], vs[A], vs[C]);
        const pBC = crossPoint(pB, P[T[C]], vs[B], vs[C]);
        const pBD = crossPoint(pB, P[T[D]], vs[B], vs[D]);
        const pAD = crossPoint(pA, P[T[D]], vs[A], vs[D]);
        vol += triVolFrom(pAC, pBC, pBD, R) + triVolFrom(pAC, pBD, pAD, R);
      }
    }
  }
  if (!isFinite(x0)) return null;
  return { plan: p, dims: [x1 - x0, y1 - y0, z1 - z0], volume: Math.abs(vol), lo: [x0, y0, z0], hi: [x1, y1, z1], holeR, depth: a.floor - a.mouth, magnets: holes.length };
}

// one half with its bore, transformed into the same base frame as the base
export function dowelHalfTris(state, runtime, half, side, plan) {
  const p = resolvePlan(state, runtime, plan);
  if (!p || p.valid === false) return null;
  const scale = state.project.fit.scale;
  const a = p.posts[side].anchor;
  const holeR = p.postR + aa(p.gap, scale);
  const bore = a.floor - a.pole.dot(a.inward);                          // actual capped depth, angstrom
  const tris = drillPostHole(half.tris, a, holeR, bore);
  toBaseInPlace(tris, p.frame);
  return { tris, plan: p, holeR, depth: bore };
}

export function dowelInfo(state, runtime, plan) {
  const p = resolvePlan(state, runtime, plan);
  if (!p) return null;
  const stScale = state && state.project && state.project.fit ? state.project.fit.scale : p.scale;
  const s = Number.isFinite(stScale) ? stScale : (p.scale || 1);
  const frame = {
    U: p.frame.U.slice(), V: p.frame.V.slice(), W: p.frame.W.slice(),
    center_model: p.frame.center_model.slice(), origin_model: p.frame.center_model.slice(),
  };
  const orientation = { az: p.orientation.az, el: p.orientation.el };
  const base = {
    valid: p.valid !== false, auto: !!p.auto, scale: s, frame, orientation,
    axis: p.axis, offU: p.offU, offV: p.offV,
    warnings: (p.warnings || []).slice(), reason: p.reason || '',
    baseR: p.baseR * s, postR: p.postR * s,
  };
  if (p.valid === false) {
    return { ...base, top: 0, bottom: 0, spread: 0, rim: 0, lenA: 0, lenB: 0, floorA: 0, floorB: 0,
      baseH: 0, dims: [0, 0, 0], volume: 0, volumeMm3: 0 };
  }
  const tris = buildBasePart(p);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity, vol = 0;
  for (let i = 0; i < tris.length; i += 9) {
    for (let k = 0; k < 3; k++) {
      const x = tris[i + 3 * k], y = tris[i + 3 * k + 1], z = tris[i + 3 * k + 2];
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    const ax = tris[i], ay = tris[i + 1], az = tris[i + 2];
    const bx = tris[i + 3], by = tris[i + 4], bz = tris[i + 5];
    const cx = tris[i + 6], cy = tris[i + 7], cz = tris[i + 8];
    vol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
  }
  return {
    ...base,
    top: p.top * s, bottom: p.bottom * s, spread: p.spread, rim: p.rim,
    lenA: p.posts.A.len * s, lenB: p.posts.B.len * s,
    floorA: p.posts.A.anchor.floor * s, floorB: p.posts.B.anchor.floor * s,
    baseH: (p.top - p.bottom) * s,
    dims: [(x1 - x0) * s, (y1 - y0) * s, (z1 - z0) * s],
    volume: Math.abs(vol) * s * s * s / 1000,
    volumeMm3: Math.abs(vol) * s * s * s,
  };
}

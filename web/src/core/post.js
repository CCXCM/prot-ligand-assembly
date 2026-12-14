// Detachable post + base stand (ported from the friend's feature).
//
// One round base plate carries two vertical posts; the posts enter blind bores drilled upwards into the
// lower skin of the A and B halves. The halves keep the model orientation (+Z up) and share the base
// origin, so the exported base and halves assemble without any extra alignment.
import * as THREE from 'three';
import { S } from './state.js';
import { REC, SDFR } from './ctx.js';
import { splitN, splitD } from './split.js';
import { magnetWorld } from './magnets.js';

const NS = 32;                                      // bore / post segments
const AXIS = new THREE.Vector3(0, 0, 1);            // the model vertical: the posts come in from below
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const aa = (mm) => mm / S.scale;                    // mm -> angstrom

function postBasis(dir) {
  let e1 = V3(0, 0, 1).cross(dir);
  if (e1.length() < 1e-6) e1 = V3(1, 0, 0).cross(dir);
  e1.normalize();
  return { u: dir.clone(), e1, e2: new THREE.Vector3().crossVectors(dir, e1) };
}

let gridCache = { key: '', A: null, B: null };
let autoCache = { key: '', val: null };
let planCache = { key: '', val: null };

function baseKey() {
  const p = S.stand.post, n = splitN();
  return [REC.geo ? REC.geo.uuid : '', S.scale, S.split.on ? 1 : 0, n.x.toFixed(4), n.y.toFixed(4), n.z.toFixed(4),
    splitD().toFixed(3), p.dia, p.depth, p.gap, p.baseDia, p.baseThk].join('|');
}

// a coarse grid of one half's skin: cell -> {min, max}
function postGrid(side) {
  const key = baseKey();
  if (gridCache.key !== key) gridCache = { key, A: buildPostGrid('A'), B: buildPostGrid('B') };
  return gridCache[side];
}

function buildPostGrid(side) {
  const n = splitN(), d = splitD();
  const xyz = REC.geo.attributes.position.array, cell = aa(1);
  const g = new Map();
  for (let i = 0; i < xyz.length; i += 3) {
    const s = xyz[i] * n.x + xyz[i + 1] * n.y + xyz[i + 2] * n.z - d;
    if (side === 'A' ? s > 0 : s < 0) continue;
    const key = Math.floor(xyz[i] / cell) + ',' + Math.floor(xyz[i + 1] / cell);
    const e = g.get(key);
    if (!e) g.set(key, { min: xyz[i + 2], max: xyz[i + 2] });
    else { if (xyz[i + 2] < e.min) e.min = xyz[i + 2]; if (xyz[i + 2] > e.max) e.max = xyz[i + 2]; }
  }
  return g;
}

// the skin of one half under a vertical post: the lowest point inside the bore footprint, the lowest point
// of the rim around it and the top of the material column. The bore floor sits `depth` above the rim.
function postSite(side, x, y) {
  const g = postGrid(side);
  const n = splitN(), d = splitD();
  const holeR = aa(S.stand.post.dia / 2) + aa(S.stand.post.gap), cell = aa(1), R = Math.ceil(holeR * 1.4 / cell);
  const a0 = Math.floor(x / cell), b0 = Math.floor(y / cell);
  let low = Infinity, rim = Infinity, top = Infinity, hi = -Infinity;
  for (let i = a0 - R; i <= a0 + R; i++) for (let j = b0 - R; j <= b0 + R; j++) {
    const q = g.get(i + ',' + j);
    if (!q) continue;
    const rr = Math.hypot((i + 0.5) * cell - x, (j + 0.5) * cell - y);
    if (rr <= holeR) {
      if (q.min < low) low = q.min;
    }
    if (rr <= holeR * 1.1) { if (q.min > hi) hi = q.min; }
    if (rr <= holeR) {
      // the material's upper bound in this half: for A the cut face (the split plane), for B the top skin
      let up;
      if (side === 'A' && Math.abs(n.z) > 0.05) up = (d - n.x * ((i + 0.5) * cell) - n.y * ((j + 0.5) * cell)) / n.z;
      else up = q.max;
      if (up < top) top = up;
    }
    else if (rr <= holeR * 1.4) { if (q.min < rim) rim = q.min; }
  }
  if (!isFinite(low)) return null;
  const mouth = Math.max(isFinite(rim) ? rim : low, low);
  // 
  // The bore floor must lie above the highest skin under its footprint, otherwise triangles above the
  // floor would stay and leave T-junctions. Depth is measured from that highest point; the floor's height
  // above the material above it is capped so the hole can never break through the upper surface.
  const avail = (top - hi) * S.scale;
  const useDepth = Math.min(S.stand.post.depth, Math.max(0, avail - 0.4));
  return { x, y, low, hi, mouth, rise: mouth - low, top, avail, useDepth, floor: hi + aa(useDepth) };
}

// every spot where a post can stand in this half: a local low of the lower skin with enough material above
// the bore floor and no material of the other half in the way of the post.
function postSites(side) {
  const g = postGrid(side), other = postGrid(side === 'A' ? 'B' : 'A');
  const holeR = aa(S.stand.post.dia / 2) + aa(S.stand.post.gap), cell = aa(1), R = Math.ceil(holeR * 1.4 / cell);
  // magnet pockets on the cut face are obstacles: the bore must not cut into one
  const obs = [];
  for (const m of S.magnets) {
    if (m.host !== side) continue;
    const w = { pos: new THREE.Vector3(), axis: new THREE.Vector3() };
    magnetWorld(m, w, true);
    obs.push({ x: w.pos.x, y: w.pos.y, r: m.r + aa(S.holeGap) + holeR + aa(0.6) });
  }
  const out = [];
  for (const [k] of g) {
    const a = k.split(',').map(Number);
    const x = (a[0] + 0.5) * cell, y = (a[1] + 0.5) * cell;
    if (obs.some((o) => Math.hypot(x - o.x, y - o.y) < o.r)) continue;
    const s = postSite(side, x, y);
    if (!s) continue;
    let nb = Infinity, oLo = Infinity, oHi = -Infinity;
    for (let i = a[0] - R; i <= a[0] + R; i++) for (let j = a[1] - R; j <= a[1] + R; j++) {
      if (Math.hypot((i + 0.5) * cell - x, (j + 0.5) * cell - y) > holeR) continue;
      const q = g.get(i + ',' + j);
      if (q && !(i === a[0] && j === a[1]) && q.min < nb) nb = q.min;
      const o = other.get(i + ',' + j);
      if (o) { if (o.min < oLo) oLo = o.min; if (o.max > oHi) oHi = o.max; }
    }
    if (!isFinite(nb) || nb <= s.low + 1e-9) continue;              // not a local low
    s.room = (s.top - s.floor) * S.scale;                           // material above the bore floor, mm
    s.avail = (s.top - s.mouth) * S.scale;                          // material above the mouth, mm
    s.clear = !(isFinite(oLo) && oLo < s.floor && oHi > s.low);     // the other half is not in the way
    s.over = isFinite(oLo) && oHi > s.floor;                        // the other half hangs above the post
    out.push(s);
  }
  return out;
}

// the lowest skin (of either half) under a disc of radius r around (x,y), from the coarse grid
function gridLowestUnder(x, y, r) {
  const g = postGrid('A'), gB = postGrid('B'), cell = aa(1), R = Math.ceil(r / cell);
  const a0 = Math.floor(x / cell), b0 = Math.floor(y / cell);
  let z = Infinity;
  for (let i = a0 - R; i <= a0 + R; i++) for (let j = b0 - R; j <= b0 + R; j++) {
    if (Math.hypot((i + 0.5) * cell - x, (j + 0.5) * cell - y) > r) continue;
    const q = g.get(i + ',' + j), o = gB.get(i + ',' + j);
    if (q && q.min < z) z = q.min;
    if (o && o.min < z) z = o.min;
  }
  return isFinite(z) ? z : 0;
}

// The default arrangement: one post per half, mirrored across the cut, at similar heights and well
// inside the plate. Scored over every usable spot of both halves.
function postAutoPair() {
  const n = splitN(), l = Math.hypot(n.x, n.y) || 1, nx = n.x / l, ny = n.y / l, k = S.scale;
  const baseR = aa(S.stand.post.baseDia / 2), postR = aa(S.stand.post.dia / 2);
  // the thickest sites first; the pair search is O(|A||B|), so cap each half to keep the UI responsive
  const pick = (side) => postSites(side).filter((s) => s.clear && s.avail >= 0.5).sort((x, y) => y.avail - x.avail).slice(0, 200);
  const A = pick('A'), B = pick('B');
  let best = null;
  for (const a of A) for (const b of B) {
    const vx = b.x - a.x, vy = b.y - a.y, L = Math.hypot(vx, vy) * k;
    if (L < 2 * postR * k + 3) continue;
    const align = (vx * nx + vy * ny) / (L / k);
    if (align <= 0) continue;
    if (baseR * k - L / 2 - postR * k < 3) continue;
    const cost = 0.35 * Math.abs(a.floor - b.floor) * k + 2 * (1 - align) + 0.03 * L + (a.over ? 0.5 : 0) + (b.over ? 0.5 : 0);
    if (!best || cost < best.cost) best = { a, b, cost, align, L };
  }
  return best;
}

function postAuto() {
  const key = baseKey();
  if (autoCache.key !== key) autoCache = { key, val: postAutoPair() };
  return autoCache.val;
}

function postAnchorOf(s) {
  return { pole: V3(s.x, s.y, s.low), rise: s.rise, mouth: s.mouth, floor: s.floor, inward: AXIS.clone() };
}

// the lowest point of a half, used when no arrangement fits
function postLowestSite(side) {
  const n = splitN(), d = splitD(), xyz = REC.geo.attributes.position.array;
  let bx = 0, by = 0, bz = Infinity;
  for (let i = 0; i < xyz.length; i += 3) {
    const s = xyz[i] * n.x + xyz[i + 1] * n.y + xyz[i + 2] * n.z - d;
    if (side === 'A' ? s > 0 : s < 0) continue;
    if (xyz[i + 2] < bz) { bz = xyz[i + 2]; bx = xyz[i]; by = xyz[i + 1]; }
  }
  if (!isFinite(bz)) { bx = 0; by = 0; bz = 0; }
  return postSite(side, bx, by) || { x: bx, y: by, low: bz, mouth: bz, rise: 0, top: bz, floor: bz + aa(S.stand.post.depth) };
}

function postAnchor(side) {
  const auto = postAuto();
  if (auto) return postAnchorOf(side === 'A' ? auto.a : auto.b);
  return postAnchorOf(postLowestSite(side));
}

// the shared plan: one plate with two posts. The plate top sits as high as the skin under its footprint
// allows, so the plate never digs into the model.
export function postPlan() {
  if (!S.stand.on || S.stand.type !== 'post' || !S.split.on || !REC.geo) return null;
  const key = baseKey();
  if (planCache.key === key && planCache.val) return planCache.val;
  const A = postAnchor('A'), B = postAnchor('B');
  const p = S.stand.post;
  const baseR = aa(p.baseDia / 2), postR = aa(p.dia / 2), depth = aa(p.depth);
  const C = V3((A.pole.x + B.pole.x) / 2, (A.pole.y + B.pole.y) / 2, 0);
  const top = Math.min(gridLowestUnder(C.x, C.y, baseR), A.pole.z, B.pole.z);
  const bottom = top - aa(p.baseThk);
  const posts = {};
  for (const side of ['A', 'B']) {
    const a = side === 'A' ? A : B;
    posts[side] = { anchor: a, floor: a.floor, len: a.floor - top };
  }
  const spread = Math.hypot(B.pole.x - A.pole.x, B.pole.y - A.pole.y) * S.scale;
  const plan = { A, B, C, baseR, postR, depth, top, bottom, posts, spread,
    rim: baseR * S.scale - spread / 2 - postR * S.scale,
    baseDia: p.baseDia, baseThk: p.baseThk, postDia: p.dia, holeDepth: p.depth, gap: p.gap,
    auto: postAuto() ? true : false };
  planCache = { key, val: plan };
  return plan;
}

// ---- hole drilling (ported) ---------------------------------------------------------------
function clipPoly(poly, n, d, hits) {
  const inn = [], out = [];
  const m = poly.length;
  for (let i = 0; i < m; i++) {
    const a = poly[i], b = poly[(i + 1) % m];
    const da = n.x * a[0] + n.y * a[1] + n.z * a[2] - d;
    const db = n.x * b[0] + n.y * b[1] + n.z * b[2] - d;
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

// Drill a blind hole into a half: everything inside a polygonal cylinder is removed and the wall plus a
// flat bottom are rebuilt, so the post fits into it.
export function drillPostHole(tris, anchor, holeR, depth) {
  const B = postBasis(anchor.inward), u = B.u, e1 = B.e1, e2 = B.e2, pole = anchor.pole;
  const uPole = u.dot(pole), out = [];
  const poly2 = [];
  for (let i = 0; i < NS; i++) { const a = i / NS * Math.PI * 2; poly2.push([Math.cos(a) * holeR, Math.sin(a) * holeR]); }
  const planes = [];
  planes.push({ n: u, d: uPole + depth, face: -1, radial: false });
  for (let i = 0; i < NS; i++) {
    const p0 = poly2[i], p1 = poly2[(i + 1) % NS];
    let nx = p1[1] - p0[1], ny = -(p1[0] - p0[0]);
    const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
    const n3 = new THREE.Vector3().addScaledVector(e1, nx).addScaledVector(e2, ny);
    planes.push({ n: n3, d: n3.dot(pole) + nx * p0[0] + ny * p0[1], face: i, radial: true });
  }
  const faceHits = new Array(NS);
  const nT = tris.length / 9;
  const r2 = holeR * holeR;
  for (let t = 0; t < nT; t++) {
    const o = t * 9;
    const P = [[tris[o], tris[o + 1], tris[o + 2]], [tris[o + 3], tris[o + 4], tris[o + 5]], [tris[o + 6], tris[o + 7], tris[o + 8]]];
    let uMin = Infinity;
    for (const p of P) {
      const dx = p[0] - pole.x, dy = p[1] - pole.y, dz = p[2] - pole.z;
      const du = dx * u.x + dy * u.y + dz * u.z;
      if (du < uMin) uMin = du;
    }
    if (uMin > depth || !triHitsCircle(P, pole.x, pole.y, r2)) { fan(out, P); continue; }
    let R = P;
    for (const pl of planes) {
      if (R.length < 3) break;
      const h = pl.radial ? (faceHits[pl.face] || (faceHits[pl.face] = [])) : null;
      const c = clipPoly(R, pl.n, pl.d, h);
      if (c.out.length >= 3) fan(out, c.out);
      R = c.inn;
    }
  }
  // the lower surface's z at the corners of the cylinder (the bore's vertical edges): the wall strips end
  // there so that adjacent strips and the surface pieces share the corner points.
  const corner = [];
  for (let i = 0; i < NS; i++) {
    const a = i / NS * Math.PI * 2;
    const cx = pole.x + (e1.x * Math.cos(a) + e2.x * Math.sin(a)) * holeR;
    const cy = pole.y + (e1.y * Math.cos(a) + e2.y * Math.sin(a)) * holeR;
    let z = Infinity;
    for (let t = 0; t < nT; t++) {
      const o = t * 9;
      const ax = tris[o], ay = tris[o + 1], az = tris[o + 2];
      const bx = tris[o + 3], by = tris[o + 4], bz = tris[o + 5];
      const cx2 = tris[o + 6], cy2 = tris[o + 7], cz2 = tris[o + 8];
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
    corner.push([cx, cy, isFinite(z) ? z : anchor.mouth]);
  }
  // The bore wall is a loft from the mouth loop (the surface's cut edges: the crossings on each face plus
  // the corner points) down to the 32-gon at the flat bottom. Each sector uses one mouth edge and the
  // matching ring vertices, so the wall, the remaining surface and the bottom disc share every edge.
  const loop = [];
  for (let i = 0; i < NS; i++) {
    const hits = faceHits[i];
    const p0 = poly2[i], p1 = poly2[(i + 1) % NS];
    const ex = p1[0] - p0[0], ey = p1[1] - p0[1], el = ex * ex + ey * ey;
    const items = [];
    for (const p of hits || []) {
      const dx = p[0] - pole.x, dy = p[1] - pole.y, dz = p[2] - pole.z;
      const du = dx * u.x + dy * u.y + dz * u.z;
      if (du > depth - 1e-6) continue;
      const rx = dx - du * u.x, ry = dy - du * u.y, rz = dz - du * u.z;
      const r1 = rx * e1.x + ry * e1.y + rz * e1.z, r2 = rx * e2.x + ry * e2.y + rz * e2.z;
      const t = ((r1 - p0[0]) * ex + (r2 - p0[1]) * ey) / el;
      if (t < -1e-6 || t > 1 + 1e-6) continue;
      items.push({ p, t });
    }
    if (i === 0) items.push({ p: corner[0], t: 0 });   // the loop's first vertex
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
    const q = pole.clone().addScaledVector(e1, c[0]).addScaledVector(e2, c[1]).addScaledVector(u, depth);
    return [q.x, q.y, q.z];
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
      const n = triN(out, before);
      const mx = poly[0][0] - pole.x, my = poly[0][1] - pole.y;
      if (n[0] * mx + n[1] * my > 0) for (let q = before; q < out.length; q += 9) swapV(out, q, 1, 2);
    }
  }
  const bot = [];
  for (let j = 0; j < NS; j++) bot.push(ringAt(j));
  const bt = [];
  fan(bt, bot);
  for (let i = 0; i < bt.length; i += 9) {
    const n = triN(bt, i);
    if (n[0] * u.x + n[1] * u.y + n[2] * u.z > 0) swapV(bt, i, 1, 2);
  }
  for (let i = 0; i < bt.length; i++) out.push(bt[i]);
  return out;
}

// ---- base + posts (ported) ----------------------------------------------------------------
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

// The plate top: a disc with one circular hole per post. The rim uses the same 64 segments as the plate
// wall and the holes the same 32 segments as the posts, so the whole base is watertight.
function baseTopFace(C, R, holes, z, out) {
  const N = 64, outer = [];
  for (let k = 0; k < N; k++) { const a = k / N * Math.PI * 2; outer.push(new THREE.Vector2(C.x + Math.cos(a) * R, C.y + Math.sin(a) * R)); }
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


// the merged base: a round plate with the two posts standing on it
export function buildBasePart(plan) {
  const out = [], C = plan.C, R = plan.baseR, T = plan.top, B = plan.bottom, n = 64;
  for (let k = 0; k < n; k++) {
    const a0 = k / n * Math.PI * 2, a1 = (k + 1) / n * Math.PI * 2;
    fan(out, [[C.x, C.y, B], [C.x + Math.cos(a1) * R, C.y + Math.sin(a1) * R, B], [C.x + Math.cos(a0) * R, C.y + Math.sin(a0) * R, B]]);
  }
  vCyl(C.x, C.y, R, B, T, n, false, false, out);
  const holes = [];
  for (const side of ['A', 'B']) {
    const p = plan.posts[side].anchor.pole;
    holes.push({ x: p.x, y: p.y, r: plan.postR });
  }
  baseTopFace(C, R, holes, T, out);
  for (const side of ['A', 'B']) {
    const p = plan.posts[side], a = p.anchor.pole;
    vCyl(a.x, a.y, plan.postR, T, p.floor, NS, true, false, out);
  }
  return out;
}

// ---- exports --------------------------------------------------------------------------------
function shift(tris, dx, dy, dz) {
  for (let i = 0; i < tris.length; i += 3) { tris[i] += dx; tris[i + 1] += dy; tris[i + 2] += dz; }
}

// the printed base + posts, in the shared frame with its bottom on z=0
export function postBaseTris() {
  const plan = postPlan();
  if (!plan) return null;
  const tris = buildBasePart(plan);
  shift(tris, -plan.C.x, -plan.C.y, -plan.bottom);
  return { tris, plan };
}


// ---- SDF half with the bore (marching tetrahedra, watertight by construction) ----------------
// The drilled half is the zero level set of
//   max(receptor SDF, split half space, -magnet holes, -bore cylinder)
// so the outer skin, the cut face, the magnet pockets and the bore are meshed as one closed surface.
export function postHalfSdfTris(side) {
  const plan = postPlan();
  if (!plan || !SDFR) return null;
  const n = splitN(), d = splitD(), sgn = side === 'A' ? 1 : -1;
  const dR = aa(S.pocketOffset);                                   // the pocket-enlarged receptor surface
  const a = plan.posts[side].anchor;
  const holeR = plan.postR + aa(plan.gap), z0 = a.pole.z, z1 = a.floor;
  const inw = n.clone().multiplyScalar(-sgn);
  const holes = [];
  if (S.holes) for (const m of S.magnets) {
    if (m.host !== side) continue;
    const w = { pos: new THREE.Vector3(), axis: new THREE.Vector3() };
    magnetWorld(m, w, true);
    holes.push({ c: w.pos, ax: inw, r: m.r + aa(S.holeGap), dep: aa(S.holeDepth) });
  }
  const field = (x, y, z, rv) => {
    let v = Math.max(rv + dR, sgn * (n.x * x + n.y * y + n.z * z - d));
    for (const h of holes) {
      const dx = x - h.c.x, dy = y - h.c.y, dz = z - h.c.z;
      const al = dx * h.ax.x + dy * h.ax.y + dz * h.ax.z;
      const px = dx - al * h.ax.x, py = dy - al * h.ax.y, pz = dz - al * h.ax.z;
      v = Math.max(v, -(Math.max(Math.hypot(px, py, pz) - h.r, -al, al - h.dep)));
    }
    const bx = x - a.pole.x, by = y - a.pole.y;
    return Math.max(v, -(Math.max(Math.hypot(bx, by) - holeR, z0 - z, z - z1)));
  };
  // the side's bounding box from the receptor vertices
  const pos = REC.geo.attributes.position.array;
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
  const val = new Float32Array(gx * gy * gz);
  for (let i = 0; i < gx; i++) for (let j = 0; j < gy; j++) for (let k = 0; k < gz; k++) {
    const rv = lut[sv[((i + i0) * NY + (j + j0)) * NZ + (k + k0)] + 128];
    val[(i * gy + j) * gz + k] = field(o[0] + (i + i0) * h, o[1] + (j + j0) * h, o[2] + (k + k0) * h, rv);
  }
  const off = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const tets = [[0, 1, 3, 7], [0, 3, 2, 7], [0, 2, 6, 7], [0, 6, 4, 7], [0, 4, 5, 7], [0, 5, 1, 7]];
  const P = new Array(8), V = new Array(8);
  const out = [];
  const edge = (p, q, vp, vq) => {
    const t = vp / (vp - vq);
    return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];
  };
  const tri = (A, B, C) => {
    const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2];
    const vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
    const nx0 = uy * vz - uz * vy, ny0 = uz * vx - ux * vz, nz0 = ux * vy - uy * vx;
    if (Math.hypot(nx0, ny0, nz0) < 1e-12) return;
    const cx = (A[0] + B[0] + C[0]) / 3, cy = (A[1] + B[1] + C[1]) / 3, cz = (A[2] + B[2] + C[2]) / 3;
    const e = h * 0.5;
    const gx0 = field(cx + e, cy, cz, SDFR.at(cx + e, cy, cz) + dR) - field(cx - e, cy, cz, SDFR.at(cx - e, cy, cz) + dR);
    const gy0 = field(cx, cy + e, cz, SDFR.at(cx, cy + e, cz) + dR) - field(cx, cy - e, cz, SDFR.at(cx, cy - e, cz) + dR);
    const gz0 = field(cx, cy, cz + e, SDFR.at(cx, cy, cz + e) + dR) - field(cx, cy, cz - e, SDFR.at(cx, cy, cz - e) + dR);
    if (nx0 * gx0 + ny0 * gy0 + nz0 * gz0 < 0) out.push(A[0], A[1], A[2], C[0], C[1], C[2], B[0], B[1], B[2]);
    else out.push(A[0], A[1], A[2], B[0], B[1], B[2], C[0], C[1], C[2]);
  };
  for (let i = 0; i < gx - 1; i++) for (let j = 0; j < gy - 1; j++) for (let k = 0; k < gz - 1; k++) {
    for (let c = 0; c < 8; c++) {
      const q = off[c];
      P[c] = [o[0] + (i + q[0] + i0) * h, o[1] + (j + q[1] + j0) * h, o[2] + (k + q[2] + k0) * h];
      V[c] = val[((i + q[0]) * gy + j + q[1]) * gz + k + q[2]];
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
  // the halves share the base frame, bottom on z = 0
  for (let i = 0; i < out.length; i += 3) {
    out[i] -= plan.C.x; out[i + 1] -= plan.C.y; out[i + 2] -= plan.bottom;
  }
  return { tris: out, plan, holeR, depth: z1 - a.mouth, magnets: holes.length };
}
// the base in model coordinates (for the preview)
export function postPreviewTris() {
  const plan = postPlan();
  if (!plan) return null;
  return { tris: buildBasePart(plan), plan };
}

// one half with its bore, in the same frame as the base
export function postHalfTris(half, side) {
  const plan = postPlan();
  if (!plan) return null;
  const a = plan.posts[side].anchor;
  const holeR = plan.postR + aa(plan.gap);
  const bore = a.floor - a.pole.z;                                 // the actual capped depth, angstrom
  const tris = drillPostHole(half.tris, a, holeR, bore);
  shift(tris, -plan.C.x, -plan.C.y, -plan.bottom);
  return { tris, plan, holeR, depth: bore };
}

export function postInfo() {
  const plan = postPlan();
  if (!plan) return null;
  const tris = buildBasePart(plan);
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
  const s = S.scale;
  return {
    auto: plan.auto, baseR: plan.baseR * s, postR: plan.postR * s,
    top: plan.top * s, bottom: plan.bottom * s, spread: plan.spread, rim: plan.rim,
    lenA: plan.posts.A.len * s, lenB: plan.posts.B.len * s,
    floorA: plan.posts.A.anchor.floor * s, floorB: plan.posts.B.anchor.floor * s,
    dims: [(x1 - x0) * s, (y1 - y0) * s, (z1 - z0) * s], volume: Math.abs(vol) * s * s * s / 1000,
  };
}
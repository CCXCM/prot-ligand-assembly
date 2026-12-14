import * as THREE from 'three';
import { AX, V3, clamp, aa } from '../units.js';
import { splitN, splitD, splitCenter, planeBasis } from './split.js';
import { magnetWorld } from '../connectors/magnets.js';

// One half of the receptor for the current split plane, with the cut face capped so the half is a closed solid.
// The surface is clipped per triangle; every cut triangle leaves one segment on the plane, the segments chain
// into closed loops (matched through the mesh edges they cut), and the loops are triangulated with earcut.
// Ported faithfully from the legacy core/clip.js; state/runtime are passed explicitly.
export function buildHalf(state, runtime, side, opts) {
  const split = state.project.split, fit = state.project.fit, scale = fit.scale;
  const cm = state.project.connectors.magnet;
  const center = splitCenter(runtime, state.session ? state.session.selectedLigand : 0);
  const n = splitN(split), d = splitD(split, center, scale), sgn = side === 'A' ? 1 : -1;
  const rec = runtime.receptor;
  const V = rec.positions, idx = rec.geo.index.array, nV = rec.n, nT = idx.length / 3;
  const s = new Float64Array(nV);
  for (let i = 0; i < nV; i++) s[i] = sgn * (V[3 * i] * n.x + V[3 * i + 1] * n.y + V[3 * i + 2] * n.z - d);
  const cutIndex = new Map(), cutPos = [], out = [], ids = [], segs = [];
  const getCut = (i, j) => {
    const lo = i < j ? i : j, hi = i < j ? j : i, key = lo * nV + hi;
    let c = cutIndex.get(key);
    if (c === undefined) {
      const t = s[lo] / (s[lo] - s[hi]), a = 3 * lo, b = 3 * hi;
      c = nV + cutPos.length / 3;
      cutPos.push(V[a] + (V[b] - V[a]) * t, V[a + 1] + (V[b + 1] - V[a + 1]) * t, V[a + 2] + (V[b + 2] - V[a + 2]) * t);
      cutIndex.set(key, c);
    }
    return c;
  };
  const emit = (a, b, c) => {
    ids.push(a, b, c);                    // vertex ids, kept so that pieces can be found by shared edges
    for (const v of [a, b, c]) {
      if (v < nV) out.push(V[3 * v], V[3 * v + 1], V[3 * v + 2]);
      else { const q = 3 * (v - nV); out.push(cutPos[q], cutPos[q + 1], cutPos[q + 2]); }
    }
  };
  const P3 = (v) => (v < nV ? V3(V[3 * v], V[3 * v + 1], V[3 * v + 2]) : V3(cutPos[3 * (v - nV)], cutPos[3 * (v - nV) + 1], cutPos[3 * (v - nV) + 2]));
  for (let t = 0; t < nT; t++) {
    const a = idx[3 * t], b = idx[3 * t + 1], c = idx[3 * t + 2];
    const ia = s[a] <= 0, ib = s[b] <= 0, ic = s[c] <= 0, cnt = ia + ib + ic;
    if (cnt === 3) { emit(a, b, c); continue; }
    if (cnt === 0) continue;
    const vs = [a, b, c], ins = [ia, ib, ic], poly = [];
    let c0 = -1, c1 = -1;
    for (let k = 0; k < 3; k++) {
      if (ins[k]) poly.push(vs[k]);
      if (ins[k] !== ins[(k + 1) % 3]) { const cv = getCut(vs[k], vs[(k + 1) % 3]); poly.push(cv); if (c0 < 0) c0 = cv; else c1 = cv; }
    }
    for (let k = 1; k + 1 < poly.length; k++) emit(poly[0], poly[k], poly[k + 1]);
    if (c1 >= 0) segs.push(c0, c1);
  }
  // chain the cut segments into closed loops
  const nC = cutPos.length / 3, at = new Map();
  for (let i = 0; i < segs.length; i += 2) for (const v of [segs[i], segs[i + 1]]) {
    const l = at.get(v);
    if (l) l.push(i); else at.set(v, [i]);
  }
  const used = new Uint8Array(segs.length / 2), loops = [], open = [];
  for (let i = 0; i < segs.length; i += 2) {
    if (used[i >> 1]) continue;
    const start = segs[i], loop = [start];
    let prev = segs[i + 1], closed = false;
    used[i >> 1] = 1;
    for (let guard = 0; guard <= segs.length; guard++) {
      if (prev === start) { closed = true; break; }
      const l = at.get(prev), next = l && l.find((x) => !used[x >> 1]);
      if (next === undefined) break;
      used[next >> 1] = 1;
      loop.push(prev);
      prev = next === i ? segs[i] : (segs[next] === prev ? segs[next + 1] : segs[next]);
    }
    (closed ? loops : open).push(loop);
  }
  // magnet pockets on the cut face (optional): a circle on the plane, a wall and a flat bottom
  const [t1, t2] = planeBasis(n), o = rec.center, circles = [], skipped = [];
  if (opts && opts.holes) {
    const dR = aa(fit.pocketOffset, scale), inw = n.clone().multiplyScalar(-sgn), NS = 32, w = { pos: V3(), axis: V3() };
    for (const m of state.project.connectors.magnets) {
      if (m.host !== side) continue;
      magnetWorld(m, state, runtime, w, true);
      const den = n.dot(w.axis);
      if (Math.abs(den) < 1e-6) { skipped.push(m.id); continue; }
      const p = w.pos.clone().addScaledVector(w.axis, (d - n.dot(w.pos)) / den);        // hole axis ∩ cut plane
      const r = m.radius + aa(cm.holeGap, scale), depth = aa(cm.holeDepth, scale);
      let ok = rec.sdf.at(p.x + inw.x * depth, p.y + inw.y * depth, p.z + inw.z * depth) + dR < -aa(0.2, scale);
      for (let k = 0; k < 24 && ok; k++) {
        const a = k / 24 * Math.PI * 2, cx = Math.cos(a) * r, cy = Math.sin(a) * r;
        for (const t of [depth * 0.5, depth]) {
          if (rec.sdf.at(p.x + inw.x * t + t1.x * cx + t2.x * cy, p.y + inw.y * t + t1.y * cx + t2.y * cy, p.z + inw.z * t + t1.z * cx + t2.z * cy) + dR > -aa(0.2, scale)) { ok = false; break; }
        }
      }
      if (!ok) { skipped.push(m.id); continue; }
      const rel = p.clone().sub(o);
      circles.push({ id: m.id, p, inw, r, depth, cu: rel.dot(t1), cw: rel.dot(t2), verts: [], pts: [] });
    }
    const bad = new Set();
    for (let i = 0; i < circles.length; i++) for (let j = i + 1; j < circles.length; j++) {
      if (Math.hypot(circles[i].cu - circles[j].cu, circles[i].cw - circles[j].cw) < circles[i].r + circles[j].r + 0.05) { bad.add(circles[i].id); bad.add(circles[j].id); }
    }
    for (let i = circles.length - 1; i >= 0; i--) if (bad.has(circles[i].id)) { skipped.push(circles[i].id); circles.splice(i, 1); }
    for (const c of circles) for (let k = 0; k < NS; k++) {
      const a = k / NS * Math.PI * 2, q = c.p.clone().addScaledVector(t1, Math.cos(a) * c.r).addScaledVector(t2, Math.sin(a) * c.r);
      c.verts.push(nV + cutPos.length / 3);
      c.pts.push(q);
      cutPos.push(q.x, q.y, q.z);
    }
  }
  // cap: 2D coordinates on the plane, nesting by point-in-polygon, earcut per outer loop with its holes
  const nAll = nV + cutPos.length / 3, uv = new Float64Array(cutPos.length / 3 * 2);
  for (let c = 0; c < cutPos.length / 3; c++) {
    const x = cutPos[3 * c] - o.x, y = cutPos[3 * c + 1] - o.y, z = cutPos[3 * c + 2] - o.z;
    uv[2 * c] = x * t1.x + y * t1.y + z * t1.z;
    uv[2 * c + 1] = x * t2.x + y * t2.y + z * t2.z;
  }
  const U = (v) => uv[2 * (v - nV)], W = (v) => uv[2 * (v - nV) + 1];      // loops hold global vertex ids, uv is indexed locally
  const inside = (px, py, loop) => {
    let c = false;
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
      const a = loop[i], b = loop[j], ay = W(a), by = W(b);
      if ((ay > py) !== (by > py) && px < (U(b) - U(a)) * (py - ay) / (by - ay) + U(a)) c = !c;
    }
    return c;
  };
  const depth = loops.map((L, i) => loops.reduce((acc, M, j) => (j !== i && inside(U(L[0]), W(L[0]), M) ? acc + 1 : acc), 0));
  const nearLoop = (c, loop) => {
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
      const ax = U(loop[j]), ay = W(loop[j]), dx = U(loop[i]) - ax, dy = W(loop[i]) - ay;
      const t = clamp(((c.cu - ax) * dx + (c.cw - ay) * dy) / (dx * dx + dy * dy || 1e-12), 0, 1);
      if (Math.hypot(c.cu - ax - dx * t, c.cw - ay - dy * t) < c.r + 0.05) return true;
    }
    return false;
  };
  for (const c of circles) {
    c.owner = loops.findIndex((L, i) => depth[i] % 2 === 0 && inside(c.cu, c.cw, L));
    if (c.owner < 0 || loops.some((L) => nearLoop(c, L))) { skipped.push(c.id); c.owner = -1; }
  }
  let capTris = 0, repaired = 0;
  const ekey = (a, b) => (a < b ? a * nAll + b : b * nAll + a), capEdges = new Map(), planar = [];
  const capTri = (a, b, c) => {
    planar.push(a, b, c);
    capTris++;
    for (const [p, q] of [[a, b], [b, c], [c, a]]) { const k = ekey(p, q), e = capEdges.get(k); if (e) e[0]++; else capEdges.set(k, [1, p, q]); }
  };
  for (let i = 0; i < loops.length; i++) {
    if (depth[i] % 2) continue;
    const outer = loops[i];
    const holes = loops.filter((L, j) => depth[j] === depth[i] + 1 && inside(U(L[0]), W(L[0]), outer));
    for (const c of circles) if (c.owner === i) holes.push(c.verts);
    // tiny deterministic jitter (1e-5 A) so that loops touching themselves become ordinary simple polygons
    const flat = outer.concat(...holes), v2 = (v) => new THREE.Vector2(U(v) + 1e-5 * Math.sin(v * 12.9898), W(v) + 1e-5 * Math.sin(v * 78.233));
    const faces = THREE.ShapeUtils.triangulateShape(outer.map(v2), holes.map((h) => h.map(v2)));
    for (const f of faces) {
      const a = flat[f[0]], b = flat[f[1]], c = flat[f[2]];
      const area = (U(b) - U(a)) * (W(c) - W(a)) - (U(c) - U(a)) * (W(b) - W(a));
      if ((area > 0) === (sgn > 0)) capTri(a, b, c); else capTri(a, c, b);
    }
  }
  // Where a loop pinches or touches itself earcut can drop a patch, which would leave the cap open.
  // Every interior edge must be used twice and every loop edge once: fill what is missing with fans.
  const loopEdges = new Set(), broken = [];
  for (const L of loops) for (let i = 0; i < L.length; i++) {
    const p = L[i], q = L[(i + 1) % L.length], k = ekey(p, q);
    loopEdges.add(k);
    if (!capEdges.has(k)) broken.push([p, q]);
  }
  for (const c of circles) for (let i = 0; i < c.verts.length; i++) loopEdges.add(ekey(c.verts[i], c.verts[(i + 1) % c.verts.length]));
  for (const [k, e] of capEdges) if (e[0] === 1 && !loopEdges.has(k)) broken.push([e[1], e[2]]);
  const adj = new Map();
  for (const [a, b] of broken) {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push(b); adj.get(b).push(a);
  }
  const seenV = new Set(), dR = aa(fit.pocketOffset, scale), inw = n.clone().multiplyScalar(-sgn);
  for (const start of adj.keys()) {
    if (seenV.has(start)) continue;
    const chain = [start];
    seenV.add(start);
    for (let cur = start; ;) {
      const nx = adj.get(cur).find((x) => !seenV.has(x));
      if (nx === undefined) break;
      seenV.add(nx); chain.push(nx); cur = nx;
    }
    // The patch is either solid material (cap it facing out) or a small cavity in the cross-section
    // (close it with a lid facing into the cavity); ask the distance field which one it is.
    const m3 = P3(chain[0]).add(P3(chain[1])).add(P3(chain[2])).multiplyScalar(1 / 3).addScaledVector(inw, 0.15);
    const want = rec.sdf.at(m3.x, m3.y, m3.z) + dR < 0 ? sgn : -sgn;
    for (let i = 1; i + 1 < chain.length; i++) {
      const a = chain[0], b = chain[i], c = chain[i + 1];
      const area = (U(b) - U(a)) * (W(c) - W(a)) - (U(c) - U(a)) * (W(b) - W(a));
      if ((area > 0) === (want > 0)) capTri(a, b, c); else capTri(a, c, b);
      repaired++;
    }
  }
  // Earcut can overlap triangles where the outline touches itself. A triangle whose centroid is deep in
  // the material (more than 0.5 A from any surface) must face out; triangles hugging the outline are left
  // as earcut wound them. (The winding is not propagated across shared edges: where two lobes of the
  // cross-section meet, both sides face out and run the shared edge in the same direction.)
  let flipped = 0;
  for (let i = 0; i < planar.length / 3; i++) {
    const a = planar[3 * i], b = planar[3 * i + 1], c = planar[3 * i + 2];
    const m3 = P3(a).add(P3(b)).add(P3(c)).multiplyScalar(1 / 3).addScaledVector(inw, 0.15);
    if (rec.sdf.at(m3.x, m3.y, m3.z) + dR < -0.5) {
      const facesOut = ((U(b) - U(a)) * (W(c) - W(a)) - (U(c) - U(a)) * (W(b) - W(a)) > 0) === (sgn > 0);
      if (!facesOut) { planar[3 * i + 1] = c; planar[3 * i + 2] = b; flipped++; }
    }
  }
  for (let i = 0; i < planar.length; i += 3) emit(planar[i], planar[i + 1], planar[i + 2]);
  // pocket walls (normals toward the hole axis) and flat bottoms (normal out of the solid)
  for (const c of circles) {
    const NS = c.verts.length, bot = [], axisMid = c.p.clone().addScaledVector(c.inw, c.depth * 0.5), outw = c.inw.clone().negate();
    for (let k = 0; k < NS; k++) { const q = c.pts[k].clone().addScaledVector(c.inw, c.depth); bot.push(nV + cutPos.length / 3); cutPos.push(q.x, q.y, q.z); }
    for (let k = 0; k < NS; k++) {
      const k2 = (k + 1) % NS, a = c.verts[k], b = bot[k], cc = bot[k2], dd = c.verts[k2];
      const A = P3(a), B = P3(b), C = P3(cc), D = P3(dd);
      const mid = A.clone().add(B).add(C).add(D).multiplyScalar(0.25);
      if (new THREE.Vector3().crossVectors(B.sub(A), C.sub(A)).dot(axisMid.clone().sub(mid)) > 0) { emit(a, b, cc); emit(a, cc, dd); } else { emit(a, cc, b); emit(a, dd, cc); }
    }
    for (let k = 1; k + 1 < NS; k++) {
      const A = P3(bot[0]), B = P3(bot[k]), C = P3(bot[k + 1]);
      if (new THREE.Vector3().crossVectors(B.sub(A), C.sub(A)).dot(outw) > 0) emit(bot[0], bot[k], bot[k + 1]); else emit(bot[0], bot[k + 1], bot[k]);
    }
  }
  return { tris: Float64Array.from(out), nTris: out.length / 9, loops: loops.length, open: open.length, capTris, repaired, flipped, segs: segs.length / 2, cutVerts: nC, holes: circles.length, skipped: Array.from(new Set(skipped)), ids: Int32Array.from(ids), nV, cutPos };
}

// rotate a half so its cut face lies on z = 0 facing straight down, centred in x/y (proper rotation, no mirroring)
export function orientFaceDown(tris, side, splitOrNormal) {
  const n = splitOrNormal && typeof splitOrNormal.x === 'number' ? splitOrNormal : splitN(splitOrNormal);
  const Z = n.clone().multiplyScalar(side === 'A' ? -1 : 1);                 // new +Z points from the cut face into the solid
  let X = new THREE.Vector3().crossVectors(AX.Z, Z);
  if (X.length() < 1e-3) X = new THREE.Vector3().crossVectors(AX.Y, Z);
  X.normalize();
  const Y = new THREE.Vector3().crossVectors(Z, X);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity;
  for (let i = 0; i < tris.length; i += 3) {
    const x = tris[i], y = tris[i + 1], z = tris[i + 2];
    const nx = x * X.x + y * X.y + z * X.z, ny = x * Y.x + y * Y.y + z * Y.z, nz = x * Z.x + y * Z.y + z * Z.z;
    tris[i] = nx; tris[i + 1] = ny; tris[i + 2] = nz;
    if (nx < x0) x0 = nx; if (nx > x1) x1 = nx; if (ny < y0) y0 = ny; if (ny > y1) y1 = ny; if (nz < z0) z0 = nz;
  }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  for (let i = 0; i < tris.length; i += 3) { tris[i] -= cx; tris[i + 1] -= cy; tris[i + 2] -= z0; }
  return tris;
}

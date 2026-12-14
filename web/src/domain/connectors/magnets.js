import { V3, aa, toArray3, normalizeArray3 } from '../units.js';
import { splitN, splitAnchor, planeBasis, splitCenter } from '../split/split.js';
import { ligSdfAt } from '../fit/fit.js';

// Magnet connector domain: entity helpers, world transforms and pocket wall checks.
// Magnet entities live in `state.project.connectors.magnets` as:
//   { id, host, pos:[x,y,z], axis:[x,y,z], radius, height, pole, uv:[u,v], pair:id|null, outer }
// radius/height are angstrom; pos/axis are in the host/base frame for 'rec' and 'lig:k' hosts;
// 'A'/'B' hosts use uv (plane-basis angstrom) and the current split plane/anchor.

// Index of the ligand a magnet sits in, or -1 for receptor/plane magnets ('rec', 'A', 'B').
export function hostLigand(m) {
  if (!m) return -1;
  if (m.host === 'lig') return 0;
  if (typeof m.host === 'string' && m.host.startsWith('lig:')) {
    const k = +m.host.slice(4);
    return Number.isInteger(k) && k >= 0 ? k : -1;
  }
  return -1;
}

// seated = true ignores the explode offset of the B half (used for the wall checks).
export function magnetWorld(m, state, runtime, out, seated) {
  const k = hostLigand(m);
  const fit = state.project.fit, split = state.project.split, scale = fit.scale;
  const mp = toArray3(m.pos), ma = toArray3(m.axis);
  if (k >= 0 && runtime && runtime.ligands && runtime.ligands[k]) {
    const L = runtime.ligands[k], st = fit.ligands[k];
    const s = st.scale, c = L.c, dL = aa(st.offset, scale), R = L.poseR, T = L.poseT;
    const dx = s * (mp[0] - c.x) - dL * ma[0], dy = s * (mp[1] - c.y) - dL * ma[1], dz = s * (mp[2] - c.z) - dL * ma[2];
    out.pos.set(c.x + R[0] * dx + R[1] * dy + R[2] * dz + T[0], c.y + R[3] * dx + R[4] * dy + R[5] * dz + T[1], c.z + R[6] * dx + R[7] * dy + R[8] * dz + T[2]);
    out.axis.set(R[0] * ma[0] + R[1] * ma[1] + R[2] * ma[2], R[3] * ma[0] + R[4] * ma[1] + R[5] * ma[2], R[6] * ma[0] + R[7] * ma[1] + R[8] * ma[2]);
  } else if (m.host === 'A' || m.host === 'B') {
    const n = splitN(split), [t1, t2] = planeBasis(n);
    const center = splitCenter(runtime, state.session ? state.session.selectedLigand : 0);
    const anchor = splitAnchor(split, center);
    out.pos.copy(anchor).addScaledVector(n, aa(split.offset, scale)).addScaledVector(t1, m.uv[0]).addScaledVector(t2, m.uv[1]);
    if (m.host === 'B' && !seated) out.pos.addScaledVector(n, aa(state.view ? state.view.explode : 0, scale));
    out.axis.copy(n);
  } else {
    out.pos.set(mp[0], mp[1], mp[2]);
    out.axis.set(ma[0], ma[1], ma[2]);
  }
  return out;
}

/** u,v coordinates of a world point in the current split plane basis, relative to the plane anchor. */
export function magnetUvAt(point, state, runtime) {
  const split = state.project.split;
  const n = splitN(split), [t1, t2] = planeBasis(n);
  const center = splitCenter(runtime, state.session ? state.session.selectedLigand : 0);
  const anchor = splitAnchor(split, center);
  const rel = V3(point.x, point.y, point.z).sub(anchor);
  return [rel.dot(t1), rel.dot(t2)];
}

/** Build a magnet entity without mutating state. `pos`/`axis` may be Vector3 or arrays. */
export function createMagnet(state, id, host, pos, axis, opts = {}) {
  const scale = state.project.fit.scale;
  const cm = state.project.connectors.magnet;
  const diameter = opts.diameter !== undefined ? opts.diameter : cm.diameter;
  const thickness = opts.thickness !== undefined ? opts.thickness : cm.thickness;
  const radius = opts.radius !== undefined ? opts.radius : aa(diameter / 2, scale);
  const height = opts.height !== undefined ? opts.height : aa(thickness, scale);
  const p = toArray3(pos);
  const a = normalizeArray3(axis);
  return {
    id, host, pos: p, axis: a, radius, height,
    pole: opts.pole === -1 ? -1 : 1,
    uv: Array.isArray(opts.uv) ? [opts.uv[0], opts.uv[1]] : [0, 0],
    pair: opts.pair !== undefined ? opts.pair : null,
    outer: opts.outer !== undefined ? opts.outer : -1,
  };
}

/** Append a new magnet entity to project.connectors.magnets (state-mutating helper). */
export function addMagnet(state, host, pos, axis, opts = {}) {
  const id = opts.id !== undefined ? opts.id : state.session.nextMagnetId;
  if (id >= state.session.nextMagnetId) state.session.nextMagnetId = id + 1;
  const m = createMagnet(state, id, host, pos, axis, opts);
  state.project.connectors.magnets.push(m);
  return m;
}

/** Add a paired A/B magnet on the split plane at world point `point`. Returns the A magnet. */
export function addPlanePair(state, runtime, point) {
  const split = state.project.split;
  const n = splitN(split), [t1, t2] = planeBasis(n);
  const center = splitCenter(runtime, state.session ? state.session.selectedLigand : 0);
  const anchor = splitAnchor(split, center);
  const p = point && typeof point.x === 'number' ? point : V3(point[0], point[1], point[2]);
  const rel = p.clone().sub(anchor);
  const uv = [rel.dot(t1), rel.dot(t2)];
  const idA = state.session.nextMagnetId;
  const a = addMagnet(state, 'A', p, n, { id: idA, uv: uv.slice(), outer: 1 });
  const b = addMagnet(state, 'B', p, n, { id: state.session.nextMagnetId, uv: uv.slice(), outer: -1 });
  a.pair = b.id; b.pair = a.id;
  return a;
}

/** Remove a magnet and its paired partner (by id or entity); returns removed ids. */
export function removeMagnet(state, idOrEntity) {
  const mags = state.project.connectors.magnets;
  const id = typeof idOrEntity === 'object' && idOrEntity ? idOrEntity.id : idOrEntity;
  const m = mags.find((x) => x.id === id);
  if (!m) return [];
  const ids = new Set([m.id]);
  if (m.pair != null) ids.add(m.pair);
  const removed = mags.filter((x) => ids.has(x.id)).map((x) => x.id);
  state.project.connectors.magnets = mags.filter((x) => !ids.has(x.id));
  return removed;
}

// Legacy UI behaviour: toggling a paired magnet flips its partner's pole (single magnets flip themselves).
export function toggleMagnetPole(state, idOrEntity) {
  const mags = state.project.connectors.magnets;
  const id = typeof idOrEntity === 'object' && idOrEntity ? idOrEntity.id : idOrEntity;
  const m = mags.find((x) => x.id === id);
  if (!m) return null;
  const pair = m.pair != null ? mags.find((x) => x.id === m.pair) : null;
  const target = pair || m;
  target.pole = target.pole === -1 ? 1 : -1;
  return target;
}

/** Per-entity physical dimensions in millimetres (used by project serialization). */
export function magnetDimensionsMm(m, scale) {
  return { diameter: m.radius * 2 * scale, thickness: m.height * scale };
}

export function hostSdf(m, state, runtime, x, y, z) {
  const k = hostLigand(m), fit = state.project.fit, scale = fit.scale;
  if (k >= 0 && runtime.ligands[k]) return ligSdfAt(runtime.ligands[k], fit.ligands[k], scale, x, y, z);
  return runtime.receptor.sdf.at(x, y, z) + aa(fit.pocketOffset, scale);
}

// sample points on the pocket the magnet sits in: from the interface (outer end of the magnet) inward by
// holeDepth, radius = magnet radius + gap. kinds: 0 lateral wall, 1 bottom
export function magnetSamples(m, state, runtime, w) {
  const pts = [], kinds = [];
  const cm = state.project.connectors.magnet, scale = state.project.fit.scale;
  const [t1, t2] = planeBasis(w.axis);
  const p0 = w.pos.clone().addScaledVector(w.axis, m.outer * m.height / 2), inw = w.axis.clone().multiplyScalar(-m.outer);
  const r = m.radius + aa(cm.holeGap, scale), depth = aa(cm.holeDepth, scale);
  const ring = (t, rad, cnt, kind) => {
    for (let k = 0; k < cnt; k++) {
      const a = k / cnt * Math.PI * 2;
      pts.push(p0.clone().addScaledVector(inw, t).addScaledVector(t1, Math.cos(a) * rad).addScaledVector(t2, Math.sin(a) * rad));
      kinds.push(kind);
    }
  };
  ring(depth * 0.5, r, 20, 0); ring(depth, r, 20, 0);
  ring(depth, 0, 1, 1); ring(depth, r * 0.5, 10, 1); ring(depth, r * 0.92, 14, 1);
  return { pts, kinds };
}

// lat / end: thinnest wall around the pocket; other: distance to the other part (the receptor for a magnet
// in a ligand, the nearest ligand for a magnet on the receptor; otherLig is that ligand's index)
export function checkMagnet(m, state, runtime, w) {
  const { pts, kinds } = magnetSamples(m, state, runtime, w), k = hostLigand(m);
  const fit = state.project.fit, scale = fit.scale, dR = aa(fit.pocketOffset, scale);
  let lat = Infinity, end = Infinity, other = Infinity, otherLig = -1, inside = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], sv = hostSdf(m, state, runtime, p.x, p.y, p.z);      // negative = inside the host solid
    if (sv <= 0.05) {
      inside++;
      const wall = -sv;
      if (kinds[i] === 0) { if (wall < lat) lat = wall; } else if (wall < end) end = wall;
    }
    if (k >= 0) { const o = runtime.receptor.sdf.at(p.x, p.y, p.z) + dR; if (o < other) other = o; }
    else for (let j = 0; j < runtime.ligands.length; j++) { const o = ligSdfAt(runtime.ligands[j], fit.ligands[j], scale, p.x, p.y, p.z); if (o < other) { other = o; otherLig = j; } }
  }
  return { lat: lat * scale, end: end * scale, other: other * scale, otherLig, embedded: inside / pts.length };
}

export function magnetStatus(m, state, check) {
  const c = check || null, nozzle = state.project.manufacturing.nozzle, wallMin = 3 * nozzle, onLig = hostLigand(m) >= 0;
  if (!c || c.embedded < 0.9) return 'bad';
  if (c.lat < nozzle || c.end < nozzle) return 'bad';
  if (!onLig && c.other < 0) return 'bad';
  if (c.lat < wallMin || c.end < wallMin || (!onLig && c.other < wallMin)) return 'warn';
  return 'ok';
}

/**
 * Compute derived entries for all magnets: seated world transform (no explode offset), display world
 * transform (with explode for the B half) and pocket checks.
 */
export function checkMagnets(state, runtime) {
  const w = { pos: V3(), axis: V3() };
  const mags = state.project.connectors.magnets;
  const byId = new Map(mags.map((m) => [m.id, m]));
  return mags.map((m) => {
    magnetWorld(m, state, runtime, w, true);
    const seatedPos = [w.pos.x, w.pos.y, w.pos.z], seatedAxis = [w.axis.x, w.axis.y, w.axis.z];
    const check = checkMagnet(m, state, runtime, w);
    const status = magnetStatus(m, state, check);
    const pair = m.pair != null ? byId.get(m.pair) : null;
    const repel = !!pair && pair.pole !== m.pole;
    magnetWorld(m, state, runtime, w, false);
    return {
      id: m.id, host: m.host, hostLigand: hostLigand(m),
      worldPos: [w.pos.x, w.pos.y, w.pos.z], worldAxis: [w.axis.x, w.axis.y, w.axis.z],
      seatedPos, seatedAxis,
      check, status, repel, pairId: m.pair != null ? m.pair : null, pole: m.pole,
      radius: m.radius, height: m.height, outer: m.outer,
    };
  });
}

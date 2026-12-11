import { S } from './state.js';
import { V3, AX, aa } from './util.js';
import { LIGS, SDFR, scene } from './ctx.js';
import { ligSdfAt } from './fit.js';
import { planeBasis, splitAnchor, splitN } from './split.js';
import { magnetMesh } from '../scene/magnets.js';

// Index of the ligand a magnet sits in, or -1 for magnets on the receptor ('rec', 'A', 'B').
// 'lig' means the first ligand (older configurations), 'lig:k' names ligand k.
export function hostLigand(m) {
  if (m.host === 'lig') return 0;
  return m.host.startsWith('lig:') ? +m.host.slice(4) : -1;
}

// seated = true ignores the explode / travel demo offsets (used for the wall checks)
export function magnetWorld(m, out, seated) {
  const k = hostLigand(m);
  if (k >= 0 && LIGS[k]) {
    const L = LIGS[k], st = S.ligands[k], s = st.scale, c = L.c, dL = aa(st.offset), R = L.poseR, T = L.poseT;
    const dx = s * (m.pos.x - c.x) - dL * m.axis.x, dy = s * (m.pos.y - c.y) - dL * m.axis.y, dz = s * (m.pos.z - c.z) - dL * m.axis.z;
    out.pos.set(c.x + R[0] * dx + R[1] * dy + R[2] * dz + T[0], c.y + R[3] * dx + R[4] * dy + R[5] * dz + T[1], c.z + R[6] * dx + R[7] * dy + R[8] * dz + T[2]);
    out.axis.set(R[0] * m.axis.x + R[1] * m.axis.y + R[2] * m.axis.z, R[3] * m.axis.x + R[4] * m.axis.y + R[5] * m.axis.z, R[6] * m.axis.x + R[7] * m.axis.y + R[8] * m.axis.z);
    if (S.split.on && !seated) out.pos.addScaledVector(splitN(), aa(S.split.travel));
  } else if (m.host === 'A' || m.host === 'B') {
    const n = splitN(), [t1, t2] = planeBasis(n);
    out.pos.copy(splitAnchor()).addScaledVector(n, aa(S.split.off)).addScaledVector(t1, m.uv[0]).addScaledVector(t2, m.uv[1]);
    if (m.host === 'B' && !seated) out.pos.addScaledVector(n, aa(S.split.explode));
    out.axis.copy(n);
  } else {
    out.pos.copy(m.pos);
    out.axis.copy(m.axis);
  }
  return out;
}

export function placeMagnets() {
  const w = { pos: V3(), axis: V3() }, sp = S.split;
  for (const m of S.magnets) {
    magnetWorld(m, w, false);
    m.group.position.copy(w.pos);
    m.group.quaternion.setFromUnitVectors(AX.Y, w.axis);
    const k = hostLigand(m);
    m.group.visible = S.showMag && (k < 0 || S.showLig[k]) && (!sp.on || (m.host === 'A' ? sp.showA : m.host === 'B' ? sp.showB : true));
  }
}

export function addMagnet(host, pos, axis) {
  const m = { id: S.nextMag++, host, pos: pos.clone(), axis: axis.clone().normalize(), r: aa(S.magD / 2), h: aa(S.magH), pole: 1, uv: [0, 0], pair: null, outer: -1, chk: null, st: 'ok' };
  m.group = magnetMesh(m);
  scene.add(m.group);
  S.magnets.push(m);
  return m;
}

export function addPlanePair(p) {
  const n = splitN(), [t1, t2] = planeBasis(n), rel = p.clone().sub(splitAnchor());
  const uv = [rel.dot(t1), rel.dot(t2)];
  const a = addMagnet('A', p, n), b = addMagnet('B', p, n);
  a.uv = uv.slice(); b.uv = uv.slice(); a.pair = b; b.pair = a; a.outer = 1; b.outer = -1;
  return a;
}

export function removeMagnet(m) {
  for (const x of m.pair ? [m, m.pair] : [m]) {
    const i = S.magnets.indexOf(x);
    if (i >= 0) S.magnets.splice(i, 1);
    scene.remove(x.group);
  }
}

export function hostSdf(m, x, y, z) {
  const k = hostLigand(m);
  return k >= 0 ? ligSdfAt(x, y, z, k) : SDFR.at(x, y, z) + aa(S.pocketOffset);
}

// sample points on the pocket the magnet sits in: from the interface (outer end of the magnet) inward by
// S.holeDepth, radius = magnet radius + gap. kinds: 0 lateral wall, 1 bottom
export function magnetSamples(m, w) {
  const pts = [], kinds = [];
  const [t1, t2] = planeBasis(w.axis);
  const p0 = w.pos.clone().addScaledVector(w.axis, m.outer * m.h / 2), inw = w.axis.clone().multiplyScalar(-m.outer);
  const r = m.r + aa(S.holeGap), depth = aa(S.holeDepth);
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
export function checkMagnet(m, w) {
  const { pts, kinds } = magnetSamples(m, w), k = hostLigand(m), dR = aa(S.pocketOffset);
  let lat = Infinity, end = Infinity, other = Infinity, otherLig = -1, inside = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], sv = hostSdf(m, p.x, p.y, p.z);      // negative = inside the host solid
    if (sv <= 0.05) {
      inside++;
      const wall = -sv;
      if (kinds[i] === 0) { if (wall < lat) lat = wall; } else if (wall < end) end = wall;
    }
    if (k >= 0) { const o = SDFR.at(p.x, p.y, p.z) + dR; if (o < other) other = o; }
    else for (let j = 0; j < LIGS.length; j++) { const o = ligSdfAt(p.x, p.y, p.z, j); if (o < other) { other = o; otherLig = j; } }
  }
  return { lat: lat * S.scale, end: end * S.scale, other: other * S.scale, otherLig, embedded: inside / pts.length };
}

export function magnetStatus(m) {
  const c = m.chk, wallMin = 3 * S.nozzle, onLig = hostLigand(m) >= 0;
  if (!c || c.embedded < 0.9) return 'bad';
  if (c.lat < S.nozzle || c.end < S.nozzle) return 'bad';
  if (!onLig && c.other < 0) return 'bad';
  if (c.lat < wallMin || c.end < wallMin || (!onLig && c.other < wallMin)) return 'warn';
  return 'ok';
}

export function checkMagnets() {
  const w = { pos: V3(), axis: V3() };
  for (const m of S.magnets) {
    magnetWorld(m, w, true);
    m.chk = checkMagnet(m, w);
    m.st = magnetStatus(m);
  }
}
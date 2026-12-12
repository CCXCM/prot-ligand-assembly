// Connected pieces of a half, from the cut geometry itself.
//
// The surface is clipped and capped exactly as for the STL export; triangles are joined when they share a
// mesh edge and every closed piece gets its volume. This is what the exported file contains, so thin necks
// count as connections and small pieces are found. (Scanning the distance field on a 1 A grid instead
// misses necks narrower than a voxel and loses pieces that hold only a few voxels.)
import { S } from './state.js';
import { REC } from './ctx.js';
import { splitN, splitD } from './split.js';
import { buildHalf } from './clip.js';

export const FRAG_MIN = 10;       // mm^3: loose pieces above this are reported as fragments
const NOISE = 1e-3;               // mm^3: smaller closed components are numerical noise
const WELD = 1e4;                 // cut points closer than 1e-4 A are the same point

export function halfFragments(side) {
  const h = buildHalf(side, { holes: false });
  const ids = h.ids, tris = h.tris, nT = ids.length / 3, nV = h.nV, cut = h.cutPos, nAll = nV + cut.length / 3;
  const V = REC.geo.attributes.position.array, n = splitN(), d = splitD(), sg = side === 'A' ? 1 : -1;

  // A cut point is created per mesh edge and a vertex lying exactly on the plane keeps its mesh id, so
  // distinct ids can sit on the same point where the outline pinches: weld them by position.
  const at = new Map(), remap = new Map();
  const weld = (v, x, y, z) => {
    const k = Math.round(x * WELD) + ',' + Math.round(y * WELD) + ',' + Math.round(z * WELD), w = at.get(k);
    if (w === undefined) at.set(k, v); else if (w !== v) remap.set(v, w);
  };
  for (let t = 0; t < nT; t++) for (let c = 0; c < 3; c++) {
    const v = ids[3 * t + c];
    if (v >= nV) { const q = 3 * (v - nV); weld(v, cut[q], cut[q + 1], cut[q + 2]); }
    else if (!remap.has(v)) {
      const x = V[3 * v], y = V[3 * v + 1], z = V[3 * v + 2];
      if (Math.abs(sg * (x * n.x + y * n.y + z * n.z - d)) < 1e-9) weld(v, x, y, z);
    }
  }

  // union-find over triangles that share an edge
  const parent = new Int32Array(nT);
  for (let t = 0; t < nT; t++) parent[t] = t;
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const edges = new Map();                      // edge key -> [first triangle, number of uses]
  for (let t = 0; t < nT; t++) {
    const vs = [0, 1, 2].map((c) => { const v = ids[3 * t + c], w = remap.get(v); return w === undefined ? v : w; });
    for (let c = 0; c < 3; c++) {
      const a = vs[c], b = vs[(c + 1) % 3], k = a < b ? a * nAll + b : b * nAll + a, e = edges.get(k);
      if (e === undefined) edges.set(k, [t, 1]);
      else { e[1]++; const ra = find(t), rb = find(e[0]); if (ra !== rb) parent[ra] = rb; }
    }
  }

  // signed volume of every component (closed and outward-oriented -> positive) and how many of its
  // triangles belong to the receptor surface rather than to the cut face
  const slot = new Map(), vol = [], open = [], shell = [], comp = new Int32Array(nT);
  for (let t = 0; t < nT; t++) {
    const r = find(t);
    let s = slot.get(r);
    if (s === undefined) { s = vol.length; slot.set(r, s); vol.push(0); open.push(0); shell.push(0); }
    comp[t] = s;
    const o = 9 * t;
    vol[s] += (tris[o] * (tris[o + 4] * tris[o + 8] - tris[o + 5] * tris[o + 7]) + tris[o + 1] * (tris[o + 5] * tris[o + 6] - tris[o + 3] * tris[o + 8]) + tris[o + 2] * (tris[o + 3] * tris[o + 7] - tris[o + 4] * tris[o + 6])) / 6;
    if (Math.abs(tris[o] * n.x + tris[o + 1] * n.y + tris[o + 2] * n.z - d) > 1e-6) shell[s]++;
  }
  for (const e of edges.values()) if (e[1] % 2) open[comp[e[0]]]++;

  // A component made only of cut-face triangles and not closed is a stray cap triangle, not a piece of the
  // solid. Open edges elsewhere (the receptor mesh itself may have a few) do not disqualify a piece.
  const k = Math.pow(S.scale, 3), vols = [];
  for (let s = 0; s < vol.length; s++) if (vol[s] * k >= NOISE && (!open[s] || shell[s] > 0)) vols.push(vol[s] * k);
  vols.sort((a, b) => b - a);
  const total = vols.reduce((a, b) => a + b, 0), loose = vols.slice(1);
  const frags = loose.filter((v) => v > FRAG_MIN).length, specks = loose.length - frags;
  return {
    pieces: vols.length, frags, specks,
    maxFrac: loose.length ? loose[0] / total : 0, maxVol: loose.length ? loose[0] : 0,
    speckMax: specks ? loose[frags] : 0, loose, total,
  };
}
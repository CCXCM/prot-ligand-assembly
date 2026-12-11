import { S, PRINTERS } from './state.js';
import { V3, clamp, aa } from './util.js';
import { LIG, scene } from './ctx.js';
import { splitN, splitD, planeBasis, setSplitNormal } from './split.js';
import { addMagnet, magnetWorld } from './magnets.js';
import { paintMagnet } from '../scene/magnets.js';
import { updatePose } from './fit.js';

// ------------------------------------------------------------------ configuration round trip
// Pure part: build the JSON document / restore it from a parsed object. The DOM wrappers live in ui/config.js.
export function buildConfig() {
  const n = splitN(), w = { pos: V3(), axis: V3() };
  return {
    format: 'asm-config-1',
    created: new Date().toISOString(),
    scale_mm_per_angstrom: S.scale,
    target_clearance_mm: S.target,
    fit: { ligand_scale: S.ligScale, ligand_offset_mm: S.ligOffset, pocket_offset_mm: S.pocketOffset },
    pose: { translate_mm: S.pose.t.slice(), rotate_deg: S.pose.r.slice() },
    holes: { depth_mm: S.holeDepth, gap_mm: S.holeGap, enabled: S.holes, face_down: S.faceDown },
    split: { enabled: S.split.on, normal: n.toArray().map((v) => +v.toFixed(5)), d_mm: +(splitD() * S.scale).toFixed(3), explode_mm: S.split.explode },
    ligand_centroid_angstrom: LIG.c.toArray(),
    magnets: S.magnets.map((m) => {
      magnetWorld(m, w);
      return { id: m.id, host: m.host, center_mm: w.pos.toArray().map((v) => +(v * S.scale).toFixed(3)), axis: w.axis.toArray().map((v) => +v.toFixed(4)), diameter_mm: S.magD, thickness_mm: S.magH, pole: m.pole };
    }),
    printer: { model: PRINTERS[S.printer][0], bed_mm: S.bed, nozzle_mm: S.nozzle },
  };
}

// restore everything that exportConfig() writes; returns the printer settings for the caller to apply to the UI
export function applyConfigData(cfg) {
  if (!cfg || cfg.format !== 'asm-config-1') throw new Error('不是装配检具导出的配置文件');
  if (!LIG.c) throw new Error('还没有载入模型');
  const val = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  const vec = (a) => (Array.isArray(a) && a.length === 3 && a.every((v) => typeof v === 'number' && isFinite(v)) ? V3(a[0], a[1], a[2]) : null);
  S.scale = clamp(val(cfg.scale_mm_per_angstrom, S.scale), 0.3, 2.5);
  S.target = clamp(val(cfg.target_clearance_mm, S.target), 0.05, 0.6);
  const f = cfg.fit || {};
  S.ligScale = clamp(val(f.ligand_scale, 1), 0.7, 1);
  S.ligOffset = clamp(val(f.ligand_offset_mm, 0), 0, 1.5);
  S.pocketOffset = clamp(val(f.pocket_offset_mm, 0), 0, 2);
  const ps = cfg.pose || {};
  S.pose.t = [0, 1, 2].map((i) => clamp(val(Array.isArray(ps.translate_mm) ? ps.translate_mm[i] : 0, 0), -5, 5));
  S.pose.r = [0, 1, 2].map((i) => clamp(val(Array.isArray(ps.rotate_deg) ? ps.rotate_deg[i] : 0, 0), -180, 180));
  updatePose();
  const ho = cfg.holes || {};
  S.holeDepth = clamp(val(ho.depth_mm, S.holeDepth), 0.5, 8);
  S.holeGap = clamp(val(ho.gap_mm, S.holeGap), 0, 0.6);
  S.holes = ho.enabled !== false;
  S.faceDown = ho.face_down !== false;
  const sp = cfg.split || {}, nrm = vec(sp.normal);
  if (nrm && nrm.length() > 1e-6) {
    setSplitNormal(nrm.normalize());
    if (typeof sp.d_mm === 'number') S.split.off = clamp(sp.d_mm - LIG.c.dot(splitN()) * S.scale, -25, 25);
  }
  S.split.on = !!sp.enabled;
  S.split.explode = clamp(val(sp.explode_mm, 0), 0, 40);
  S.split.travel = 0;

  for (const m of S.magnets) scene.remove(m.group);
  S.magnets.length = 0;
  let first = true;
  for (const cm of Array.isArray(cfg.magnets) ? cfg.magnets : []) {
    const pos = vec(cm && cm.center_mm), axis = vec(cm && cm.axis);
    if (!pos || !axis || axis.length() < 1e-6) continue;
    const host = ['A', 'B', 'rec', 'lig'].includes(cm.host) ? cm.host : 'rec';
    const d = clamp(val(cm.diameter_mm, S.magD), 2, 12), h = clamp(val(cm.thickness_mm, S.magH), 1, 5);
    const keep = [S.magD, S.magH];
    S.magD = d; S.magH = h;
    if (first) { keep[0] = d; keep[1] = h; first = false; }
    pos.multiplyScalar(1 / S.scale);
    axis.normalize();
    let m;
    if (host === 'lig') {
      // undo the manual pose, then the fit: world = c + R*(bound - c) + T, bound = c + s*(base - c) - dL*axis
      const c = LIG.c, s = S.ligScale, dL = aa(S.ligOffset), R = LIG.poseR, T = LIG.poseT;
      const dx = pos.x - c.x - T[0], dy = pos.y - c.y - T[1], dz = pos.z - c.z - T[2];
      const bx = c.x + R[0] * dx + R[3] * dy + R[6] * dz, by = c.y + R[1] * dx + R[4] * dy + R[7] * dz, bz = c.z + R[2] * dx + R[5] * dy + R[8] * dz;
      const ax = R[0] * axis.x + R[3] * axis.y + R[6] * axis.z, ay = R[1] * axis.x + R[4] * axis.y + R[7] * axis.z, az = R[2] * axis.x + R[5] * axis.y + R[8] * axis.z;
      m = addMagnet('lig', V3(c.x + (bx + dL * ax - c.x) / s, c.y + (by + dL * ay - c.y) / s, c.z + (bz + dL * az - c.z) / s), V3(ax, ay, az));
    } else {
      m = addMagnet(host, pos, axis);
    }
    S.magD = keep[0]; S.magH = keep[1];
    m.pole = cm.pole === -1 ? -1 : 1;
    paintMagnet(m);
    if (host === 'A' || host === 'B') {
      const [t1, t2] = planeBasis(splitN()), rel = pos.clone().sub(LIG.c);
      m.uv = [rel.dot(t1), rel.dot(t2)];
    }
  }
  for (const a of S.magnets) {
    if (a.host !== 'A' || a.pair) continue;
    const b = S.magnets.find((x) => x.host === 'B' && !x.pair && Math.hypot(x.uv[0] - a.uv[0], x.uv[1] - a.uv[1]) < 0.05);
    if (b) { a.pair = b; b.pair = a; a.outer = 1; b.outer = -1; }
  }

  const pr = cfg.printer || {};
  let printer = null;
  if (Array.isArray(pr.bed_mm) && pr.bed_mm.length === 3 && pr.bed_mm.every((v) => typeof v === 'number' && v > 0)) {
    printer = { key: Object.keys(PRINTERS).find((k) => PRINTERS[k][0] === pr.model) || 'custom', bed: pr.bed_mm.slice(0, 3) };
  }
  let nozzle = null;
  if ([0.2, 0.4, 0.6].includes(pr.nozzle_mm)) { S.nozzle = pr.nozzle_mm; nozzle = pr.nozzle_mm; }
  return { printer, nozzle };
}
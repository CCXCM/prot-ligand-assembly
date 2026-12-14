import { S, PRINTERS } from './state.js';
import { V3, clamp, aa } from './util.js';
import { LIG, LIGS, scene, setSelected } from './ctx.js';
import { splitN, splitD, splitAnchor, planeBasis, setSplitNormal } from './split.js';
import { addMagnet, hostLigand, magnetWorld } from './magnets.js';
import { paintMagnet } from '../scene/magnets.js';
import { updatePose } from './fit.js';

// ------------------------------------------------------------------ configuration round trip
// Pure part: build the JSON document / restore it from a parsed object. The DOM wrappers live in ui/config.js.
export function buildConfig() {
  const n = splitN(), w = { pos: V3(), axis: V3() };
  const first = S.ligands[0] || { scale: 1, offset: 0, pose: { t: [0, 0, 0], r: [0, 0, 0] } };
  return {
    format: 'asm-config-1',
    created: new Date().toISOString(),
    scale_mm_per_angstrom: S.scale,
    target_clearance_mm: S.target,
    // the first ligand's fit and pose stay at the top level so that older readers still understand the file
    fit: { ligand_scale: first.scale, ligand_offset_mm: first.offset, pocket_offset_mm: S.pocketOffset },
    pose: { translate_mm: first.pose.t.slice(), rotate_deg: first.pose.r.slice() },
    ligands: LIGS.map((L, k) => ({
      name: L.meta.name, scale: S.ligands[k].scale, offset: S.ligands[k].offset,
      pose: { translate_mm: S.ligands[k].pose.t.slice(), rotate_deg: S.ligands[k].pose.r.slice() },
    })),
    selected: S.sel,
    stand: {
      enabled: S.stand.on, type: S.stand.type, az_deg: S.stand.az, el_deg: S.stand.el, axis: S.stand.axis,
      post: { dia_mm: S.stand.post.dia, depth_mm: S.stand.post.depth, gap_mm: S.stand.post.gap, base_dia_mm: S.stand.post.baseDia, base_thk_mm: S.stand.post.baseThk },
      offset_x_mm: S.stand.offU, offset_y_mm: S.stand.offV, platform_frac: S.stand.platFrac, smooth_mm: S.stand.smooth, lift_mm: S.stand.lift,
      base_height_mm: S.stand.baseH, base_radius_mm: S.stand.baseR, stem_diameter_mm: S.stand.stemD,
      support_radius_mm: S.stand.supportR, support_thickness_mm: S.stand.supportT,
      clearance_mm: S.stand.clearance,
    },
    holes: { depth_mm: S.holeDepth, gap_mm: S.holeGap, enabled: S.holes, face_down: S.faceDown },
    split: { enabled: S.split.on, normal: n.toArray().map((v) => +v.toFixed(5)), d_mm: +(splitD() * S.scale).toFixed(3), explode_mm: S.split.explode },
    ligand_centroid_angstrom: LIG.c.toArray(),
    magnets: S.magnets.map((m) => {
      magnetWorld(m, w);
      const k = hostLigand(m);
      return { id: m.id, host: k >= 0 ? 'lig:' + k : m.host, center_mm: w.pos.toArray().map((v) => +(v * S.scale).toFixed(3)), axis: w.axis.toArray().map((v) => +v.toFixed(4)), diameter_mm: S.magD, thickness_mm: S.magH, pole: m.pole };
    }),
    printer: { model: PRINTERS[S.printer][0], bed_mm: S.bed, nozzle_mm: S.nozzle },
  };
}

// restore everything that exportConfig() writes; returns the printer settings for the caller to apply to the UI
export function applyConfigData(cfg) {
  if (!cfg || cfg.format !== 'asm-config-1') throw new Error('不是装配检具导出的配置文件');
  if (!LIGS.length) throw new Error('还没有载入模型');
  const val = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  const vec = (a) => (Array.isArray(a) && a.length === 3 && a.every((v) => typeof v === 'number' && isFinite(v)) ? V3(a[0], a[1], a[2]) : null);
  S.scale = clamp(val(cfg.scale_mm_per_angstrom, S.scale), 0.3, 2.5);
  S.target = clamp(val(cfg.target_clearance_mm, S.target), 0.05, 0.6);
  // per-ligand fit and pose: by position when the name agrees, otherwise by name; an old file has only the
  // top-level fit / pose, which belongs to the first ligand
  const f = cfg.fit || {}, list = Array.isArray(cfg.ligands) ? cfg.ligands : [];
  S.ligands.forEach((st, k) => {
    const name = LIGS[k].meta.name, here = list[k];
    let e = here && (!here.name || !name || here.name === name) ? here : list.find((x) => x && x.name === name);
    if (!e) e = k === 0 ? { scale: f.ligand_scale, offset: f.ligand_offset_mm, pose: cfg.pose } : {};
    st.scale = clamp(val(e.scale, 1), 0.7, 1);
    st.offset = clamp(val(e.offset, 0), 0, 1.5);
    const ps = e.pose || {};
    st.pose.t = [0, 1, 2].map((i) => clamp(val(Array.isArray(ps.translate_mm) ? ps.translate_mm[i] : 0, 0), -5, 5));
    st.pose.r = [0, 1, 2].map((i) => clamp(val(Array.isArray(ps.rotate_deg) ? ps.rotate_deg[i] : 0, 0), -180, 180));
  });
  S.pocketOffset = clamp(val(f.pocket_offset_mm, 0), 0, 2);
  const sd = cfg.stand || {};
  if (typeof sd.enabled === 'boolean') S.stand.on = sd.enabled;
  S.stand.az = clamp(val(sd.az_deg, S.stand.az), 0, 360);
  S.stand.el = clamp(val(sd.el_deg, S.stand.el), -90, 90);
  if (['com', 'mid', 'low'].includes(sd.axis)) S.stand.axis = sd.axis;
  if (sd.type === 'shape' || sd.type === 'post') S.stand.type = sd.type;
  const po = sd.post || {};
  S.stand.post.dia = clamp(val(po.dia_mm, S.stand.post.dia), 2, 12);
  S.stand.post.depth = clamp(val(po.depth_mm, S.stand.post.depth), 1, 8);
  S.stand.post.gap = clamp(val(po.gap_mm, S.stand.post.gap), 0, 0.5);
  S.stand.post.baseDia = clamp(val(po.base_dia_mm, S.stand.post.baseDia), 20, 120);
  S.stand.post.baseThk = clamp(val(po.base_thk_mm, S.stand.post.baseThk), 1, 8);
  S.stand.offU = clamp(val(sd.offset_x_mm, S.stand.offU), -60, 60);
  S.stand.offV = clamp(val(sd.offset_y_mm, S.stand.offV), -60, 60);
  S.stand.platFrac = clamp(val(sd.platform_frac, S.stand.platFrac), 0, 1);
  S.stand.smooth = clamp(val(sd.smooth_mm, S.stand.smooth), 0, 8);
  S.stand.lift = clamp(val(sd.lift_mm, S.stand.lift), 5, 60);
  S.stand.baseH = clamp(val(sd.base_height_mm, S.stand.baseH), 1, 12);
  S.stand.baseR = clamp(val(sd.base_radius_mm, S.stand.baseR), 8, 120);
  S.stand.stemD = clamp(val(sd.stem_diameter_mm, S.stand.stemD), 2, 40);
  S.stand.supportR = clamp(val(sd.support_radius_mm, S.stand.supportR), 5, 100);
  S.stand.supportT = clamp(val(sd.support_thickness_mm, S.stand.supportT), 1, 10);
  S.stand.clearance = clamp(val(sd.clearance_mm, S.stand.clearance), 0, 1);
  S.sel = clamp(Math.round(val(cfg.selected, 0)), 0, LIGS.length - 1);
  setSelected(S.sel);
  for (let k = 0; k < LIGS.length; k++) updatePose(k);
  const ho = cfg.holes || {};
  S.holeDepth = clamp(val(ho.depth_mm, S.holeDepth), 0.5, 8);
  S.holeGap = clamp(val(ho.gap_mm, S.holeGap), 0, 0.6);
  S.holes = ho.enabled !== false;
  S.faceDown = ho.face_down !== false;
  const sp = cfg.split || {}, nrm = vec(sp.normal);
  if (nrm && nrm.length() > 1e-6) {
    setSplitNormal(nrm.normalize());
    S.split.anchor = null;
    if (typeof sp.d_mm === 'number') S.split.off = clamp(sp.d_mm - LIG.c.dot(splitN()) * S.scale, -25, 25);
  }
  S.split.on = !!sp.enabled;
  S.split.explode = clamp(val(sp.explode_mm, 0), 0, 40);

  for (const m of S.magnets) scene.remove(m.group);
  S.magnets.length = 0;
  let first = true;
  for (const cm of Array.isArray(cfg.magnets) ? cfg.magnets : []) {
    const pos = vec(cm && cm.center_mm), axis = vec(cm && cm.axis);
    if (!pos || !axis || axis.length() < 1e-6) continue;
    const raw = cm.host, k = raw === 'lig' ? 0 : /^lig:\d+$/.test(raw || '') ? Math.min(+raw.slice(4), LIGS.length - 1) : -1;
    const host = k >= 0 ? 'lig:' + k : ['A', 'B', 'rec'].includes(raw) ? raw : 'rec';
    const d = clamp(val(cm.diameter_mm, S.magD), 2, 12), h = clamp(val(cm.thickness_mm, S.magH), 1, 5);
    const keep = [S.magD, S.magH];
    S.magD = d; S.magH = h;
    if (first) { keep[0] = d; keep[1] = h; first = false; }
    pos.multiplyScalar(1 / S.scale);
    axis.normalize();
    let m;
    if (k >= 0) {
      // undo the manual pose, then the fit: world = c + R*(bound - c) + T, bound = c + s*(base - c) - dL*axis
      const L = LIGS[k], st = S.ligands[k], c = L.c, s = st.scale, dL = aa(st.offset), R = L.poseR, T = L.poseT;
      const dx = pos.x - c.x - T[0], dy = pos.y - c.y - T[1], dz = pos.z - c.z - T[2];
      const bx = c.x + R[0] * dx + R[3] * dy + R[6] * dz, by = c.y + R[1] * dx + R[4] * dy + R[7] * dz, bz = c.z + R[2] * dx + R[5] * dy + R[8] * dz;
      const ax = R[0] * axis.x + R[3] * axis.y + R[6] * axis.z, ay = R[1] * axis.x + R[4] * axis.y + R[7] * axis.z, az = R[2] * axis.x + R[5] * axis.y + R[8] * axis.z;
      m = addMagnet(host, V3(c.x + (bx + dL * ax - c.x) / s, c.y + (by + dL * ay - c.y) / s, c.z + (bz + dL * az - c.z) / s), V3(ax, ay, az));
    } else {
      m = addMagnet(host, pos, axis);
    }
    S.magD = keep[0]; S.magH = keep[1];
    m.pole = cm.pole === -1 ? -1 : 1;
    paintMagnet(m);
    if (host === 'A' || host === 'B') {
      const [t1, t2] = planeBasis(splitN()), rel = pos.clone().sub(splitAnchor());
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
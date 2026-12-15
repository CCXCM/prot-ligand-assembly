import * as THREE from 'three';
import { V3, DEG, clamp, aa, normalizeArray3 } from '../domain/units.js';
import { splitN, normalAngles, planeBasis, splitAnchor } from '../domain/split/split.js';
import { magnetWorld, hostLigand } from '../domain/connectors/magnets.js';
import { PRINTERS, printerKeyFromLabel, printerLabel } from '../domain/manufacturing/printers.js';
import { createInitialState, PROJECT_FORMAT, PROJECT_VERSION } from './state.js';

// Project document v2 (`asm-project` v2) build/apply and legacy asm-config-1 migration.

const isNum = (v) => typeof v === 'number' && isFinite(v);
const val = (v, d) => (isNum(v) ? v : d);
const vec = (a) => (Array.isArray(a) && a.length === 3 && a.every(isNum) ? V3(a[0], a[1], a[2]) : null);
const rd = (v, nd) => { const x = Math.round(v * Math.pow(10, nd)) / Math.pow(10, nd); return Object.is(x, -0) ? 0 : x; };

function poseMatrices(pose, scale) {
  const r = pose && Array.isArray(pose.r) ? pose.r : [0, 0, 0];
  const t = pose && Array.isArray(pose.t) ? pose.t : [0, 0, 0];
  const e = new THREE.Euler((r[0] || 0) * DEG, (r[1] || 0) * DEG, (r[2] || 0) * DEG, 'XYZ');
  const m = new THREE.Matrix4().makeRotationFromEuler(e).elements;
  return {
    R: [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]],
    T: [aa(t[0] || 0, scale), aa(t[1] || 0, scale), aa(t[2] || 0, scale)],
  };
}

// Resolve a v1 ligand entry exactly like legacy applyConfigData: index-k if name agrees/absent,
// else search by name, else legacy top-level fit/pose for ligand 0.
function resolveV1Entry(cfg, list, name, k) {
  const f = cfg.fit || {};
  const here = list[k];
  let e = here && (!here.name || !name || here.name === name) ? here : list.find((x) => x && x.name === name);
  if (!e) e = k === 0 ? { scale: f.ligand_scale, offset: f.ligand_offset_mm, pose: cfg.pose } : {};
  return e || {};
}

// v2 ligand entry matching with consumed tracking: for ligand k with a model name prefer unused
// entry k when its name matches, else the first unused entry with that name; mark used. Without a
// matching name fall back to unused entry k; if none, defaults. Duplicate names map 1:1 in order.
function takeV2Entry(list, used, modelName, k) {
  const name = modelName != null ? String(modelName) : '';
  if (name) {
    const here = list[k];
    if (here && !used.has(k) && typeof here.name === 'string' && here.name === name) {
      used.add(k);
      return here;
    }
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (!used.has(i) && e && typeof e.name === 'string' && e.name === name) {
        used.add(i);
        return e;
      }
    }
  }
  if (list[k] && !used.has(k)) {
    used.add(k);
    return list[k];
  }
  return null;
}

const DEFAULT_TRIM = { enabled: false, receptorShare: 0.5, fillet: 1.5 };

function readTrimDoc(trimDoc, fallback) {
  const t = trimDoc && typeof trimDoc === 'object' ? trimDoc : null;
  const base = fallback || DEFAULT_TRIM;
  return {
    enabled: t && t.enabled !== undefined ? !!t.enabled : base.enabled,
    receptorShare: clamp(val(t && t.receptor_share, base.receptorShare), 0, 1),
    fillet: clamp(val(t && t.fillet_mm, base.fillet), 0, 5),
  };
}

function readPose(ps, clampValues) {
  const tm = ps && Array.isArray(ps.translate_mm) ? ps.translate_mm : [];
  const rm = ps && Array.isArray(ps.rotate_deg) ? ps.rotate_deg : [];
  const t = [0, 1, 2].map((i) => val(tm[i], 0));
  const r = [0, 1, 2].map((i) => val(rm[i], 0));
  if (!clampValues) return { translate_mm: t, rotate_deg: r };
  return {
    translate_mm: t.map((v) => clamp(v, -5, 5)),
    rotate_deg: r.map((v) => clamp(v, -180, 180)),
  };
}

/**
 * Migrate an old `asm-config-1` document to the v2 `asm-project` shape without clamping;
 * applyProjectDocument() applies the canonical clamps. `model` is optional and only used to
 * resolve ligand names and plane-magnet uv coordinates.
 */
export function migrateConfigV1(cfg, model) {
  if (!cfg || typeof cfg !== 'object' || cfg.format !== 'asm-config-1') throw new Error('不是装配检具导出的配置文件');
  const modelLigs = model && Array.isArray(model.ligands) ? model.ligands : null;
  const list = Array.isArray(cfg.ligands) ? cfg.ligands : [];
  const f = cfg.fit || {}, sd = cfg.stand || {}, po = sd.post || {}, ho = cfg.holes || {}, pr = cfg.printer || {};
  const scaleForUv = clamp(val(cfg.scale_mm_per_angstrom, 1), 0.3, 2.5);
  const nLig = modelLigs ? modelLigs.length : Math.max(list.length, (Object.keys(f).length || cfg.pose) ? 1 : 0);
  const migratedLigs = [];
  for (let k = 0; k < nLig; k++) {
    const name = modelLigs ? String(modelLigs[k].name != null ? modelLigs[k].name : '') : (list[k] && list[k].name ? String(list[k].name) : '');
    const e = modelLigs ? resolveV1Entry(cfg, list, name, k) : (list[k] || (k === 0 ? { scale: f.ligand_scale, offset: f.ligand_offset_mm, pose: cfg.pose } : {}));
    migratedLigs.push({
      name, scale: val(e.scale, 1), offset_mm: val(e.offset, 0),
      pose: readPose(e.pose, false),
      trim: { enabled: false, receptor_share: 0.5, fillet_mm: 1.5 },
    });
  }
  const sp = cfg.split || {};
  const normal = Array.isArray(sp.normal) && sp.normal.length === 3 ? sp.normal.slice(0, 3) : [1, 0, 0];
  const selected = val(cfg.selected, 0);
  const selectedIdx = modelLigs && modelLigs.length ? clamp(Math.round(selected), 0, modelLigs.length - 1) : 0;
  const nrm = vec(normal);
  const anchor = modelLigs && modelLigs[selectedIdx] && Array.isArray(modelLigs[selectedIdx].centroid) ? modelLigs[selectedIdx].centroid : null;
  const basis = nrm && nrm.length() > 1e-6 ? planeBasis(nrm.clone().normalize()) : null;
  const oldMags = Array.isArray(cfg.magnets) ? cfg.magnets : [];
  const first = oldMags.find((m) => m && typeof m === 'object') || null;
  const defaultDia = val(first && first.diameter_mm, 5);
  const defaultThk = val(first && first.thickness_mm, 2);
  const magnets = [];
  for (const cm of oldMags) {
    if (!cm || typeof cm !== 'object') continue;
    const pos = Array.isArray(cm.center_mm) && cm.center_mm.length >= 3 && cm.center_mm.slice(0, 3).every(isNum) ? cm.center_mm.slice(0, 3) : null;
    const axis = Array.isArray(cm.axis) && cm.axis.length >= 3 && cm.axis.slice(0, 3).every(isNum) ? cm.axis.slice(0, 3) : null;
    if (!pos || !axis) continue;
    const out = {
      id: cm.id, host: cm.host, center_mm: pos, axis,
      diameter_mm: val(cm.diameter_mm, defaultDia), thickness_mm: val(cm.thickness_mm, defaultThk),
      pole: cm.pole === -1 ? -1 : 1,
    };
    if (basis && anchor && (cm.host === 'A' || cm.host === 'B')) {
      const rel = [pos[0] - anchor[0] * scaleForUv, pos[1] - anchor[1] * scaleForUv, pos[2] - anchor[2] * scaleForUv];
      out.uv_mm = [rel[0] * basis[0].x + rel[1] * basis[0].y + rel[2] * basis[0].z, rel[0] * basis[1].x + rel[1] * basis[1].y + rel[2] * basis[1].z];
    }
    magnets.push(out);
  }
  const typePost = sd.type === 'post';
  const prValid = Array.isArray(pr.bed_mm) && pr.bed_mm.length === 3 && pr.bed_mm.every((v) => isNum(v) && v > 0);
  const printerKey = typeof pr.model === 'string' ? (printerKeyFromLabel(pr.model) || 'custom') : 'a1mini';
  return {
    format: PROJECT_FORMAT, version: PROJECT_VERSION, created: new Date().toISOString(),
    model: {
      receptor: model && model.receptor && model.receptor.name != null ? String(model.receptor.name) : '',
      ligands: modelLigs ? migratedLigs.map((l) => l.name) : migratedLigs.map((l) => l.name),
    },
    fit: {
      scale_mm_per_angstrom: val(cfg.scale_mm_per_angstrom, 1),
      target_clearance_mm: val(cfg.target_clearance_mm, 0.2),
      pocket_offset_mm: val(f.pocket_offset_mm, 0),
      selected,
      ligands: migratedLigs,
    },
    split: {
      enabled: !!sp.enabled, normal, d_mm: val(sp.d_mm, 0), explode_mm: val(sp.explode_mm, 0),
      show_a: true, show_b: true,
    },
    connectors: {
      magnet: {
        diameter_mm: defaultDia, thickness_mm: defaultThk,
        hole_depth_mm: val(ho.depth_mm, 2), hole_gap_mm: val(ho.gap_mm, 0.15), holes_enabled: ho.enabled !== false,
      },
      magnets,
      dowel: {
        enabled: typePost ? sd.enabled === true : false,
        az_deg: 0, el_deg: 90, axis: 'com', offset_u_mm: 0, offset_v_mm: 0,
        diameter_mm: val(po.dia_mm, 6), depth_mm: val(po.depth_mm, 3), gap_mm: val(po.gap_mm, 0.15),
        base_diameter_mm: val(po.base_dia_mm, 44), base_thickness_mm: val(po.base_thk_mm, 3),
      },
    },
    stand: {
      enabled: typePost ? false : sd.enabled === true,
      az_deg: val(sd.az_deg, 0), el_deg: val(sd.el_deg, 90),
      axis: ['com', 'mid', 'low'].includes(sd.axis) ? sd.axis : 'com',
      offset_u_mm: val(sd.offset_x_mm, 0), offset_v_mm: val(sd.offset_y_mm, 0),
      platform_frac: val(sd.platform_frac, 0.5), lift_mm: val(sd.lift_mm, 15),
      base_height_mm: val(sd.base_height_mm, 3), base_radius_mm: val(sd.base_radius_mm, 34),
      stem_diameter_mm: val(sd.stem_diameter_mm, 14), support_radius_mm: val(sd.support_radius_mm, 30),
      support_thickness_mm: val(sd.support_thickness_mm, 3), clearance_mm: val(sd.clearance_mm, 0.35),
      smooth_mm: val(sd.smooth_mm, 2),
    },
    manufacturing: {
      printer: printerKey, printer_model: typeof pr.model === 'string' ? pr.model : printerLabel(printerKey),
      nozzle_mm: [0.2, 0.4, 0.6].includes(pr.nozzle_mm) ? pr.nozzle_mm : 0.4,
      bed_mm: prValid ? pr.bed_mm.slice(0, 3) : [180, 180, 180],
      face_down: ho.face_down !== false,
    },
  };
}

/**
 * Build the serializable `asm-project` v2 document for state/runtime.
 * Requires a loaded model (runtime.model). Magnet dimensions are written per entity from each
 * magnet's own radius/height (not from the global connector defaults).
 */
export function buildProjectDocument(state, runtime) {
  const model = runtime && runtime.model;
  if (!model) throw new Error('还没有载入模型');
  const fit = state.project.fit, scale = fit.scale;
  const selected = clamp(Math.round((state.session && state.session.selectedLigand) || 0), 0, Math.max(0, model.ligands.length - 1));
  const split = state.project.split;
  const center = runtime.ligands[selected] && runtime.ligands[selected].c ? runtime.ligands[selected].c : V3(0, 0, 0);
  const n = splitN(split), anchor = splitAnchor(split, center);
  const d = anchor.x * n.x + anchor.y * n.y + anchor.z * n.z + aa(split.offset, scale);
  const magn = state.project.connectors.magnet, dowel = state.project.connectors.dowel;
  const stand = state.project.stand, man = state.project.manufacturing;
  const w = { pos: V3(), axis: V3() };
  const magnets = state.project.connectors.magnets.map((m) => {
    // Seated transform: project serialization never includes the visual B-half explode offset.
    magnetWorld(m, state, runtime, w, true);
    const k = hostLigand(m);
    const host = k >= 0 ? 'lig:' + k : m.host;
    return {
      id: m.id, host,
      center_mm: [rd(w.pos.x * scale, 3), rd(w.pos.y * scale, 3), rd(w.pos.z * scale, 3)],
      axis: [rd(w.axis.x, 4), rd(w.axis.y, 4), rd(w.axis.z, 4)],
      diameter_mm: rd(m.radius * 2 * scale, 6), thickness_mm: rd(m.height * scale, 6),
      pole: m.pole === -1 ? -1 : 1,
      uv_mm: [rd(m.uv[0] * scale, 6), rd(m.uv[1] * scale, 6)],
    };
  });
  return {
    format: PROJECT_FORMAT, version: PROJECT_VERSION, created: new Date().toISOString(),
    model: {
      receptor: model.receptor && model.receptor.name != null ? String(model.receptor.name) : '',
      ligands: model.ligands.map((l) => String(l.name != null ? l.name : '')),
    },
    fit: {
      scale_mm_per_angstrom: fit.scale,
      target_clearance_mm: fit.target,
      pocket_offset_mm: fit.pocketOffset,
      selected,
      ligands: fit.ligands.map((st, k) => ({
        name: model.ligands[k] && model.ligands[k].name != null ? String(model.ligands[k].name) : '',
        scale: st.scale, offset_mm: st.offset,
        pose: { translate_mm: st.pose.t.slice(), rotate_deg: st.pose.r.slice() },
        trim: {
          enabled: !!(st.trim && st.trim.enabled),
          receptor_share: st.trim && isNum(st.trim.receptorShare) ? st.trim.receptorShare : 0.5,
          fillet_mm: st.trim && isNum(st.trim.fillet) ? st.trim.fillet : 1.5,
        },
      })),
    },
    split: {
      enabled: !!split.enabled,
      normal: [rd(n.x, 5), rd(n.y, 5), rd(n.z, 5)],
      d_mm: rd(d * scale, 3),
      explode_mm: state.view ? state.view.explode : 0,
      show_a: state.view ? !!state.view.showA : true,
      show_b: state.view ? !!state.view.showB : true,
    },
    connectors: {
      magnet: {
        diameter_mm: magn.diameter, thickness_mm: magn.thickness,
        hole_depth_mm: magn.holeDepth, hole_gap_mm: magn.holeGap, holes_enabled: !!magn.holesEnabled,
      },
      magnets,
      dowel: {
        enabled: !!dowel.enabled,
        az_deg: isNum(dowel.az) ? dowel.az : 0, el_deg: isNum(dowel.el) ? dowel.el : 90,
        axis: dowel.axis || 'com',
        offset_u_mm: isNum(dowel.offU) ? dowel.offU : 0, offset_v_mm: isNum(dowel.offV) ? dowel.offV : 0,
        diameter_mm: dowel.diameter, depth_mm: dowel.depth, gap_mm: dowel.gap,
        base_diameter_mm: dowel.baseDiameter, base_thickness_mm: dowel.baseThickness,
      },
    },
    stand: {
      enabled: !!stand.enabled, az_deg: stand.az, el_deg: stand.el, axis: stand.axis,
      offset_u_mm: stand.offU, offset_v_mm: stand.offV, platform_frac: stand.platFrac,
      lift_mm: stand.lift, base_height_mm: stand.baseH, base_radius_mm: stand.baseR,
      stem_diameter_mm: stand.stemD, support_radius_mm: stand.supportR,
      support_thickness_mm: stand.supportT, clearance_mm: stand.clearance, smooth_mm: stand.smooth,
    },
    manufacturing: {
      printer: man.printer, printer_model: printerLabel(man.printer),
      nozzle_mm: man.nozzle, bed_mm: man.bed.slice(), face_down: !!man.faceDown,
    },
  };
}

function detectFormat(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('不是装配检具工程文件');
  if (data.format === 'asm-config-1') return 'v1';
  if (data.format === PROJECT_FORMAT) {
    if (Number(data.version) !== PROJECT_VERSION) throw new Error('不支持的工程文件版本：' + data.version);
    for (const key of ['model', 'fit', 'split', 'connectors', 'stand', 'manufacturing']) {
      if (data[key] !== undefined && (data[key] === null || typeof data[key] !== 'object' || Array.isArray(data[key]))) {
        throw new Error('工程文件结构无效：' + key);
      }
    }
    return 'v2';
  }
  throw new Error('不是装配检具工程文件（格式标记无效）');
}

function cloneViewAndSession(prev, next, nLig) {
  if (!prev) return;
  if (prev.session) {
    next.session.panel = prev.session.panel != null ? prev.session.panel : next.session.panel;
    next.session.pickMode = prev.session.pickMode != null ? prev.session.pickMode : null;
    if (prev.session.gizmoMode === 'translate' || prev.session.gizmoMode === 'rotate') next.session.gizmoMode = prev.session.gizmoMode;
    if (prev.session.showGizmo !== undefined) next.session.showGizmo = !!prev.session.showGizmo;
    next.session.imports = Array.isArray(prev.session.imports) ? prev.session.imports : [];
    next.session.nextImportId = prev.session.nextImportId || 1;
  }
  if (prev.view) {
    for (const key of ['recOpacity', 'ligOpacity', 'showRec', 'showCav', 'showMag', 'colorMode', 'projection', 'autoRotate', 'showBed', 'showAxes', 'wire', 'viewMode', 'highlightFragments']) {
      if (prev.view[key] !== undefined) next.view[key] = prev.view[key];
    }
    if (Array.isArray(prev.view.showLig) && prev.view.showLig.length === nLig) next.view.showLig = prev.view.showLig.slice();
    if (prev.view.explode !== undefined) next.view.explode = prev.view.explode;
    if (prev.view.showA !== undefined) next.view.showA = prev.view.showA;
    if (prev.view.showB !== undefined) next.view.showB = prev.view.showB;
  }
}

function applyMagnets(next, runtime, list) {
  const scale = next.project.fit.scale, nLig = runtime.model.ligands.length;
  const rawList = Array.isArray(list) ? list : [];
  const explicitIds = new Set();
  for (const cm of rawList) if (cm && Number.isInteger(cm.id) && cm.id > 0) explicitIds.add(cm.id);
  let nextAuto = explicitIds.size ? Math.max(...explicitIds) + 1 : 1;
  const used = new Set();
  const entities = [];
  const split = next.project.split;
  const selected = next.session.selectedLigand;
  const center = runtime.ligands[selected] && runtime.ligands[selected].c ? runtime.ligands[selected].c : V3(0, 0, 0);
  const nSplit = splitN(split), [t1, t2] = planeBasis(nSplit);
  const anchor = splitAnchor(split, center);
  const cmDefault = next.project.connectors.magnet;
  for (const cm of rawList) {
    if (!cm || typeof cm !== 'object') continue;
    const posDoc = vec(cm.center_mm), axisDoc = vec(cm.axis);
    if (!posDoc || !axisDoc || axisDoc.length() < 1e-6) continue;
    let id = Number.isInteger(cm.id) && cm.id > 0 && !used.has(cm.id) ? cm.id : nextAuto++;
    while (used.has(id)) id = nextAuto++;
    used.add(id);
    const rawHost = cm.host;
    let k = -1;
    if (rawHost === 'lig') k = 0;
    else if (typeof rawHost === 'string' && /^lig:\d+$/.test(rawHost)) k = Math.min(+rawHost.slice(4), Math.max(0, nLig - 1));
    if (k >= nLig) k = nLig - 1;
    const host = k >= 0 ? 'lig:' + k : (rawHost === 'A' || rawHost === 'B' || rawHost === 'rec' ? rawHost : 'rec');
    const diameter = clamp(val(cm.diameter_mm, cmDefault.diameter), 2, 12);
    const thickness = clamp(val(cm.thickness_mm, cmDefault.thickness), 1, 5);
    const radius = aa(diameter / 2, scale), height = aa(thickness, scale);
    const worldPos = posDoc.clone().multiplyScalar(1 / scale);
    const worldAxis = axisDoc.clone().normalize();
    let pos, axis, uv = [0, 0];
    if (k >= 0 && runtime.ligands[k]) {
      const L = runtime.ligands[k], st = next.project.fit.ligands[k];
      const c = L.c, scl = st.scale, dL = aa(st.offset, scale);
      const { R, T } = poseMatrices(st.pose, scale);
      const dx = worldPos.x - c.x - T[0], dy = worldPos.y - c.y - T[1], dz = worldPos.z - c.z - T[2];
      const bx = c.x + R[0] * dx + R[3] * dy + R[6] * dz, by = c.y + R[1] * dx + R[4] * dy + R[7] * dz, bz = c.z + R[2] * dx + R[5] * dy + R[8] * dz;
      const ax = R[0] * worldAxis.x + R[3] * worldAxis.y + R[6] * worldAxis.z;
      const ay = R[1] * worldAxis.x + R[4] * worldAxis.y + R[7] * worldAxis.z;
      const az = R[2] * worldAxis.x + R[5] * worldAxis.y + R[8] * worldAxis.z;
      pos = [c.x + (bx + dL * ax - c.x) / scl, c.y + (by + dL * ay - c.y) / scl, c.z + (bz + dL * az - c.z) / scl];
      axis = [ax, ay, az];
    } else if (host === 'A' || host === 'B') {
      pos = [worldPos.x, worldPos.y, worldPos.z];
      axis = [worldAxis.x, worldAxis.y, worldAxis.z];
      const rel = worldPos.clone().sub(anchor);
      const uvFromCenter = [rel.dot(t1), rel.dot(t2)];
      let useDoc = false;
      if (Array.isArray(cm.uv_mm) && cm.uv_mm.length === 2 && isNum(cm.uv_mm[0]) && isNum(cm.uv_mm[1])) {
        const uvDoc = [cm.uv_mm[0] / scale, cm.uv_mm[1] / scale];
        if (Math.hypot(uvDoc[0] - uvFromCenter[0], uvDoc[1] - uvFromCenter[1]) <= 0.01) { uv = uvDoc; useDoc = true; }
      }
      if (!useDoc) uv = uvFromCenter;
    } else {
      pos = [worldPos.x, worldPos.y, worldPos.z];
      axis = [worldAxis.x, worldAxis.y, worldAxis.z];
    }
    entities.push({
      id, host, pos, axis: normalizeArray3(axis), radius, height,
      pole: cm.pole === -1 ? -1 : 1, uv, pair: null, outer: -1,
    });
  }
  for (const a of entities) {
    if (a.host !== 'A' || a.pair != null) continue;
    const b = entities.find((x) => x.host === 'B' && x.pair == null && Math.hypot(x.uv[0] - a.uv[0], x.uv[1] - a.uv[1]) < 0.05);
    if (b) { a.pair = b.id; b.pair = a.id; a.outer = 1; b.outer = -1; }
  }
  const maxId = entities.reduce((m, e) => Math.max(m, e.id), 0);
  next.session.nextMagnetId = maxId + 1;
  next.project.connectors.magnets = entities;
}

/**
 * Apply a v2 project document (or migrate and apply an old asm-config-1 document) to the loaded
 * model. Returns a new state; does not mutate `state`. Throws Chinese Errors on invalid input.
 */
export function applyProjectDocument(state, runtime, data) {
  const kind = detectFormat(data);
  if (!runtime || !runtime.model) throw new Error('还没有载入模型');
  const model = runtime.model, nLig = model.ligands.length;
  const isV1 = kind === 'v1';
  const doc = isV1 ? migrateConfigV1(data, model) : data;
  const next = createInitialState(nLig);
  cloneViewAndSession(state, next, nLig);

  const fitDoc = doc.fit && typeof doc.fit === 'object' ? doc.fit : {};
  const fitState = next.project.fit;
  fitState.scale = clamp(val(fitDoc.scale_mm_per_angstrom, fitState.scale), 0.3, 2.5);
  fitState.target = clamp(val(fitDoc.target_clearance_mm, fitState.target), 0.05, 0.6);
  fitState.pocketOffset = clamp(val(fitDoc.pocket_offset_mm, 0), 0, 2);
  // Backward compatibility: old v2 documents stored one global fit.trim; new documents store
  // trim per ligand. A per-ligand trim object wins over the legacy top-level trim; entries lacking
  // trim inherit the legacy global trim (or defaults when none was present).
  const globalTrim = readTrimDoc(fitDoc.trim, DEFAULT_TRIM);
  const list = Array.isArray(fitDoc.ligands) ? fitDoc.ligands : [];
  const usedEntries = new Set();
  for (let k = 0; k < nLig; k++) {
    const name = model.ligands[k] && model.ligands[k].name != null ? String(model.ligands[k].name) : '';
    const e = takeV2Entry(list, usedEntries, name, k);
    const st = next.project.fit.ligands[k];
    if (e) {
      st.scale = clamp(val(e.scale, 1), 0.7, 1);
      st.offset = clamp(val(e.offset_mm !== undefined ? e.offset_mm : e.offset, 0), 0, 1.5);
      const ps = readPose(e.pose, true);
      st.pose.t = ps.translate_mm; st.pose.r = ps.rotate_deg;
    }
    const hasLigTrim = !!(e && e.trim && typeof e.trim === 'object');
    st.trim = hasLigTrim ? readTrimDoc(e.trim, DEFAULT_TRIM) : { ...globalTrim };
  }
  next.session.selectedLigand = nLig ? clamp(Math.round(val(fitDoc.selected, 0)), 0, nLig - 1) : 0;

  const spDoc = doc.split && typeof doc.split === 'object' ? doc.split : {};
  const split = next.project.split;
  const selected = next.session.selectedLigand;
  const center = runtime.ligands[selected] && runtime.ligands[selected].c ? runtime.ligands[selected].c : V3(0, 0, 0);
  const nrm = vec(spDoc.normal);
  if (nrm && nrm.length() > 1e-6) {
    nrm.normalize();
    const angles = normalAngles(nrm);
    split.az = angles.az; split.el = angles.el; split.anchor = null;
    if (isNum(spDoc.d_mm)) {
      const sn = splitN(split);
      // Keep the absolute plane d_mm; the offset relative to the selected ligand may exceed the
      // legacy UI slider range when the document was saved with a frozen anchor on another ligand.
      split.offset = spDoc.d_mm - center.dot(sn) * fitState.scale;
    }
  }
  split.enabled = !!spDoc.enabled;
  next.view.explode = clamp(val(spDoc.explode_mm, 0), 0, 40);
  if (!isV1) {
    if (typeof spDoc.show_a === 'boolean') next.view.showA = spDoc.show_a;
    if (typeof spDoc.show_b === 'boolean') next.view.showB = spDoc.show_b;
  }

  const connDoc = doc.connectors && typeof doc.connectors === 'object' ? doc.connectors : {};
  const cmDoc = connDoc.magnet && typeof connDoc.magnet === 'object' ? connDoc.magnet : {};
  const cm = next.project.connectors.magnet;
  cm.diameter = clamp(val(cmDoc.diameter_mm, cm.diameter), 2, 12);
  cm.thickness = clamp(val(cmDoc.thickness_mm, cm.thickness), 1, 5);
  cm.holeDepth = clamp(val(cmDoc.hole_depth_mm, cm.holeDepth), 0.5, 8);
  cm.holeGap = clamp(val(cmDoc.hole_gap_mm, cm.holeGap), 0, 0.6);
  cm.holesEnabled = cmDoc.holes_enabled !== false;

  const dwDoc = connDoc.dowel && typeof connDoc.dowel === 'object' ? connDoc.dowel : {};
  const dw = next.project.connectors.dowel;
  dw.enabled = !!dwDoc.enabled;
  dw.az = clamp(val(dwDoc.az_deg, dw.az), 0, 360);
  dw.el = clamp(val(dwDoc.el_deg, dw.el), -90, 90);
  if (['com', 'mid', 'low'].includes(dwDoc.axis)) dw.axis = dwDoc.axis;
  dw.offU = clamp(val(dwDoc.offset_u_mm, dw.offU), -60, 60);
  dw.offV = clamp(val(dwDoc.offset_v_mm, dw.offV), -60, 60);
  dw.diameter = clamp(val(dwDoc.diameter_mm, dw.diameter), 2, 12);
  dw.depth = clamp(val(dwDoc.depth_mm, dw.depth), 1, 8);
  dw.gap = clamp(val(dwDoc.gap_mm, dw.gap), 0, 0.5);
  dw.baseDiameter = clamp(val(dwDoc.base_diameter_mm, dw.baseDiameter), 20, 120);
  dw.baseThickness = clamp(val(dwDoc.base_thickness_mm, dw.baseThickness), 1, 8);

  const stDoc = doc.stand && typeof doc.stand === 'object' ? doc.stand : {};
  const st = next.project.stand;
  st.enabled = !!stDoc.enabled;
  st.az = clamp(val(stDoc.az_deg, st.az), 0, 360);
  st.el = clamp(val(stDoc.el_deg, st.el), -90, 90);
  if (['com', 'mid', 'low'].includes(stDoc.axis)) st.axis = stDoc.axis;
  st.offU = clamp(val(stDoc.offset_u_mm, st.offU), -60, 60);
  st.offV = clamp(val(stDoc.offset_v_mm, st.offV), -60, 60);
  st.platFrac = clamp(val(stDoc.platform_frac, st.platFrac), 0, 1);
  st.smooth = clamp(val(stDoc.smooth_mm, st.smooth), 0, 8);
  st.lift = clamp(val(stDoc.lift_mm, st.lift), 5, 60);
  st.baseH = clamp(val(stDoc.base_height_mm, st.baseH), 1, 12);
  st.baseR = clamp(val(stDoc.base_radius_mm, st.baseR), 8, 120);
  st.stemD = clamp(val(stDoc.stem_diameter_mm, st.stemD), 2, 40);
  st.supportR = clamp(val(stDoc.support_radius_mm, st.supportR), 5, 100);
  st.supportT = clamp(val(stDoc.support_thickness_mm, st.supportT), 1, 10);
  st.clearance = clamp(val(stDoc.clearance_mm, st.clearance), 0, 1);

  const manDoc = doc.manufacturing && typeof doc.manufacturing === 'object' ? doc.manufacturing : {};
  const man = next.project.manufacturing;
  let pkey = typeof manDoc.printer === 'string' && PRINTERS[manDoc.printer] ? manDoc.printer : null;
  if (!pkey && typeof manDoc.printer_model === 'string') pkey = printerKeyFromLabel(manDoc.printer_model);
  if (pkey) man.printer = pkey;
  else if (typeof manDoc.printer === 'string' && manDoc.printer) man.printer = 'custom';
  if (Array.isArray(manDoc.bed_mm) && manDoc.bed_mm.length === 3 && manDoc.bed_mm.every((v) => isNum(v) && v > 0)) man.bed = manDoc.bed_mm.slice(0, 3);
  if ([0.2, 0.4, 0.6].includes(manDoc.nozzle_mm)) man.nozzle = manDoc.nozzle_mm;
  man.faceDown = manDoc.face_down !== false;

  applyMagnets(next, runtime, connDoc.magnets);
  return next;
}

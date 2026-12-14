import { num, slug } from '../units.js';
import { buildHalf, orientFaceDown } from '../split/half.js';
import { standPlan } from '../stand/stand.js';
import { dowelPlan, dowelInfo, dowelBaseTris, dowelHalfSdfTris, dowelHalfSdfStats } from '../connectors/dowel.js';
import { trianglesFromGeometry } from './stl.js';
import { fitsBed } from './printers.js';

// OutputPart metadata and export geometry composition for all printable parts.
// IDs: receptor, ligand:0..n-1, ligands_all, halfA, halfB, stand, dowelBase.

export function fitTag(scale) { return 'fit_' + num(scale, 2) + 'mm-per-A'; }

// "配体 X77" / "辅因子 NADPH" / "配体 2 · SPH"
export function ligandLabel(meta, k, nLigands) {
  if (!meta) return '配体';
  const name = String(meta.name || '配体');
  if (meta.role) return meta.role + ' ' + name;
  return nLigands > 1 ? '配体 ' + (k + 1) + ' · ' + name : '配体 ' + name;
}

function scaleTris(tris, k) {
  const out = new Float64Array(tris.length);
  for (let i = 0; i < tris.length; i++) out[i] = tris[i] * k;
  return out;
}

function dimsOfPositions(pos, n, scale) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) { const v = pos[3 * i + a]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
  if (!isFinite(lo[0])) return [0, 0, 0];
  return hi.map((h, a) => (h - lo[a]) * scale);
}

export function ligandDims(state, runtime, k) {
  const L = runtime.ligands[k];
  if (!L) return [0, 0, 0];
  return dimsOfPositions(L.geo.attributes.position.array, L.n, state.project.fit.scale);
}

// Signed-mesh volume (abs, angstrom^3) of an indexed runtime geometry with its current (trimmed/fitted)
// vertex positions. Orientation is preserved by fit/trim transforms, so abs(signed volume) is the solid
// volume.
function geoVolume(geo, count) {
  const pos = geo.attributes.position.array;
  const idxAttr = geo.index;
  const idx = idxAttr && idxAttr.array ? idxAttr.array : null;
  const nT = idx ? idx.length / 3 : Math.floor((count || pos.length / 3) / 3);
  let vol = 0;
  for (let t = 0; t < nT; t++) {
    const a = idx ? idx[3 * t] : 3 * t, b = idx ? idx[3 * t + 1] : 3 * t + 1, c = idx ? idx[3 * t + 2] : 3 * t + 2;
    const ax = pos[3 * a], ay = pos[3 * a + 1], az = pos[3 * a + 2];
    const bx = pos[3 * b], by = pos[3 * b + 1], bz = pos[3 * b + 2];
    const cx = pos[3 * c], cy = pos[3 * c + 1], cz = pos[3 * c + 2];
    vol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
  }
  return Math.abs(vol);
}

// Bounding-box dims and solid volume of a triangle soup (angstrom, current/export frame).
function triSoupStats(tris) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity, vol = 0;
  for (let i = 0; i < tris.length; i += 9) {
    const ax = tris[i], ay = tris[i + 1], az = tris[i + 2];
    const bx = tris[i + 3], by = tris[i + 4], bz = tris[i + 5];
    const cx = tris[i + 6], cy = tris[i + 7], cz = tris[i + 8];
    if (ax < x0) x0 = ax; if (ax > x1) x1 = ax;
    if (bx < x0) x0 = bx; if (bx > x1) x1 = bx;
    if (cx < x0) x0 = cx; if (cx > x1) x1 = cx;
    if (ay < y0) y0 = ay; if (ay > y1) y1 = ay;
    if (by < y0) y0 = by; if (by > y1) y1 = by;
    if (cy < y0) y0 = cy; if (cy > y1) y1 = cy;
    if (az < z0) z0 = az; if (az > z1) z1 = az;
    if (bz < z0) z0 = bz; if (bz > z1) z1 = bz;
    if (cz < z0) z0 = cz; if (cz > z1) z1 = cz;
    vol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
  }
  if (!isFinite(x0)) return { dims: [0, 0, 0], volume: 0 };
  return { dims: [x1 - x0, y1 - y0, z1 - z0], volume: Math.abs(vol) };
}

// Geometry-derived metadata is memoized on the runtime object and keyed by the state slices that
// actually change the exported geometry: trim/fit (receptor/ligand mesh deformation), split plane,
// magnets/hole settings, faceDown, and dowel plan (base frame/bore). Bed/stand/view-only changes hit
// the cache. Cache values are immutable numbers/arrays; callers receive dims copies.
const basicStatsCache = new WeakMap(); // runtime -> { key, stats }
const halfStatsCache = new WeakMap(); // runtime -> { key, A, B }
const halfPlanCache = new WeakMap(); // runtime -> { key, plan }

function computeBasicStats(state, runtime) {
  const scale = state.project.fit.scale, s3 = scale * scale * scale;
  const rec = runtime.receptor;
  const recGeo = rec.geo;
  const recDims = recGeo ? dimsOfPositions(recGeo.attributes.position.array, rec.n, scale) : [0, 0, 0];
  const receptor = { dims: recDims, volume: recGeo ? geoVolume(recGeo, rec.n) * s3 : 0 };
  const ligands = [];
  const allLo = [Infinity, Infinity, Infinity], allHi = [-Infinity, -Infinity, -Infinity];
  let allVol = 0;
  for (let k = 0; k < runtime.ligands.length; k++) {
    const L = runtime.ligands[k];
    const pos = L.geo.attributes.position.array;
    const dims = dimsOfPositions(pos, L.n, scale);
    const volume = geoVolume(L.geo, L.n) * s3;
    allVol += volume;
    for (let i = 0; i < L.n; i++) for (let a = 0; a < 3; a++) {
      const v = pos[3 * i + a] * scale;
      if (v < allLo[a]) allLo[a] = v;
      if (v > allHi[a]) allHi[a] = v;
    }
    ligands.push({ dims, volume });
  }
  const allDims = isFinite(allLo[0]) ? allHi.map((h, a) => h - allLo[a]) : [0, 0, 0];
  return { receptor, ligands, all: { dims: allDims, volume: allVol } };
}

function getBasicStats(state, runtime) {
  const key = JSON.stringify(state.project.fit);
  const hit = basicStatsCache.get(runtime);
  if (hit && hit.key === key) return hit.stats;
  const stats = computeBasicStats(state, runtime);
  basicStatsCache.set(runtime, { key, stats });
  return stats;
}

function planFingerprint(plan) {
  if (!plan) return null;
  if (plan.valid === false) return 'invalid:' + (plan.reason || '');
  const f = plan.frame, A = plan.posts.A.anchor, B = plan.posts.B.anchor;
  return JSON.stringify([
    plan.valid, plan.auto, f.U, f.V, f.W, f.center_model,
    A.pole.x, A.pole.y, A.pole.z, A.mouth, A.floor, A.inward.x, A.inward.y, A.inward.z,
    B.pole.x, B.pole.y, B.pole.z, B.mouth, B.floor, B.inward.x, B.inward.y, B.inward.z,
    plan.baseR, plan.postR, plan.gap, plan.top, plan.bottom, plan.orientation,
  ]);
}

function resolvePlanForHalf(state, runtime, ctx) {
  const dw = state.project.connectors.dowel;
  if (!dw || !dw.enabled) return null;
  if (ctx && ctx.dowel !== undefined) return ctx.dowel;
  if (!state.project.split || !state.project.split.enabled) return null;
  const p = state.project;
  const selected = state.session ? state.session.selectedLigand : 0;
  const key = JSON.stringify([p.fit, p.split, selected, p.connectors.magnet, p.connectors.magnets, p.connectors.dowel]);
  const hit = halfPlanCache.get(runtime);
  if (hit && hit.key === key) return hit.plan;
  const plan = dowelPlan(state, runtime);
  halfPlanCache.set(runtime, { key, plan });
  return plan;
}

function halfStatKey(state, plan) {
  const p = state.project;
  const selected = state.session ? state.session.selectedLigand : 0;
  return JSON.stringify([
    p.fit, p.split, selected, p.connectors.magnet, p.connectors.magnets,
    p.manufacturing.faceDown, p.connectors.dowel, planFingerprint(plan),
  ]);
}

// Geometry of one exported half in its actual export frame:
//  - dowel enabled + valid plan: SDF-marched bore half in the base frame (U/V/W orientation);
//  - otherwise: capped clipped half (optional magnet pockets), face-down oriented when enabled.
function computeHalfStats(state, runtime, side, plan) {
  const scale = state.project.fit.scale, s3 = scale * scale * scale;
  const dw = state.project.connectors.dowel;
  if (dw && dw.enabled && plan && plan.valid !== false) {
    const st = dowelHalfSdfStats(state, runtime, side, plan);
    if (st) return { dims: st.dims.map((v) => v * scale), volume: st.volume * s3, dowel: true, faceDown: false };
  }
  const holesEnabled = !!(state.project.connectors.magnet && state.project.connectors.magnet.holesEnabled);
  const h = buildHalf(state, runtime, side, { holes: holesEnabled });
  const faceDown = !!state.project.manufacturing.faceDown;
  if (faceDown) orientFaceDown(h.tris, side, state.project.split);
  const st = triSoupStats(h.tris);
  return { dims: st.dims.map((v) => v * scale), volume: st.volume * s3, dowel: false, faceDown };
}

function getHalfStats(state, runtime, side, ctx = {}) {
  const plan = resolvePlanForHalf(state, runtime, ctx);
  const key = halfStatKey(state, plan);
  let entry = halfStatsCache.get(runtime);
  if (!entry || entry.key !== key) {
    entry = { key, A: null, B: null };
    halfStatsCache.set(runtime, entry);
  }
  let st = entry[side];
  if (!st) {
    st = computeHalfStats(state, runtime, side, plan);
    entry[side] = st;
  }
  return st;
}

/** Half export-frame bounding-box dims in mm (matches the STL exported by exportOutput). */
export function halfDims(state, runtime, side, ctx = {}) {
  if (!runtime || !runtime.receptor || !runtime.receptor.geo) return [0, 0, 0];
  const st = getHalfStats(state, runtime, side, ctx);
  return st ? st.dims.slice() : [0, 0, 0];
}

/**
 * Derived OutputPart metadata list for the current state/runtime.
 * ctx may carry cached { stand, dowel, split } derived values from the app derivation layer.
 * All dims (mm) and volumes (mm^3) are derived from the current exported geometry: trimmed runtime
 * receptor/ligand meshes, and A/B halves in their actual export frame (dowel base frame or face-down).
 */
export function outputMetadata(state, runtime, ctx = {}) {
  if (!runtime || !runtime.model || !runtime.receptor) return [];
  const bed = state.project.manufacturing.bed;
  const nLig = runtime.ligands.length;
  const basic = getBasicStats(state, runtime);
  const items = [];
  const rec = basic.receptor;
  items.push({
    id: 'receptor', label: '受体', kind: 'receptor', available: !!runtime.receptor.geo,
    reason: runtime.receptor.geo ? '' : '还没有载入模型',
    dims: rec.dims.slice(), volume: rec.volume, fitsBed: fitsBed(rec.dims, bed),
  });
  for (let k = 0; k < nLig; k++) {
    const L = runtime.ligands[k], ls = basic.ligands[k];
    items.push({
      id: 'ligand:' + k, label: ligandLabel(L.meta, k, nLig), kind: 'ligand', available: true, reason: '',
      dims: ls.dims.slice(), volume: ls.volume, fitsBed: fitsBed(ls.dims, bed),
    });
  }
  items.push({
    id: 'ligands_all', label: '全部配体', kind: 'ligands', available: nLig > 0, reason: nLig > 0 ? '' : '还没有载入模型',
    dims: basic.all.dims.slice(), volume: basic.all.volume, fitsBed: fitsBed(basic.all.dims, bed),
  });

  const splitOn = !!state.project.split.enabled;
  const dw = state.project.connectors.dowel;
  const dowelOn = !!dw.enabled;
  const halfCtx = dowelOn && splitOn ? { dowel: resolvePlanForHalf(state, runtime, ctx) } : ctx;
  for (const side of ['A', 'B']) {
    let reason = '';
    if (!runtime.receptor.geo) reason = '还没有载入模型';
    else if (!splitOn) reason = '先在“拆分”页启用拆分';
    const available = !!runtime.receptor.geo && splitOn;
    let dims = [0, 0, 0], volume = 0;
    if (available) {
      const hs = getHalfStats(state, runtime, side, halfCtx);
      dims = hs.dims.slice();
      volume = hs.volume;
    }
    items.push({
      id: side === 'A' ? 'halfA' : 'halfB', label: side === 'A' ? 'A 半' : 'B 半', kind: 'half', available, reason,
      dims, volume, fitsBed: fitsBed(dims, bed),
    });
  }

  const st = state.project.stand;
  const standOn = !!st.enabled;
  const stand = standOn ? (ctx.stand !== undefined ? ctx.stand : standPlan(state, runtime)) : null;
  const standAvail = standOn && !!stand;
  let standReason = '';
  if (!standOn) standReason = '先在“支架”页启用展示支架';
  else if (!stand) standReason = '还没有可用的模型';
  const standDims = stand ? [stand.size, stand.size, stand.topMax] : [0, 0, 0];
  items.push({
    id: 'stand', label: '展示支架', kind: 'stand', available: standAvail, reason: standReason,
    dims: standDims, volume: stand ? stand.volume : 0, fitsBed: fitsBed(standDims, bed),
  });

  const dowel = dowelOn && splitOn ? halfCtx.dowel : null;
  const dowelValid = !!dowel && dowel.valid !== false;
  const dowelAvail = dowelOn && splitOn && dowelValid;
  let dowelReason = '';
  if (!dowelOn) dowelReason = '先在“连接”页启用立柱';
  else if (!splitOn) dowelReason = '先在“拆分”页启用拆分';
  else if (!dowel) dowelReason = '当前切面无法生成立柱底板';
  else if (!dowelValid) dowelReason = dowel.reason || '当前切面无法生成立柱底板';
  let dowelDims = [0, 0, 0], dowelVol = 0, dowelWarnings = [];
  if (dowelValid) {
    const info = dowelInfo(state, runtime, dowel);
    if (info) {
      dowelDims = info.dims.slice();
      dowelVol = info.volume * 1000;
      dowelWarnings = (info.warnings || []).slice();
    }
  }
  items.push({
    id: 'dowelBase', label: '立柱底板', kind: 'dowelBase', available: dowelAvail, reason: dowelReason,
    dims: dowelDims, volume: dowelVol, fitsBed: fitsBed(dowelDims, bed), warnings: dowelWarnings,
  });
  return items;
}

function baseResult(id, filename, triangles, summary, warnings, info) {
  return { id, filename, triangles, summary, warnings, info };
}

/**
 * Compose the export data for one OutputPart id:
 *   { id, filename, triangles: Float64Array in mm, summary, warnings, info }
 * ctx may carry cached { stand, dowel, split } derived values. Throws a Chinese Error when unavailable.
 */
export function exportOutput(id, state, runtime, ctx = {}) {
  if (!runtime || !runtime.model || !runtime.receptor) throw new Error('还没有载入模型');
  const model = runtime.model, fit = state.project.fit, scale = fit.scale;
  const fitTagStr = fitTag(scale);
  const warnings = [];
  if (id === 'receptor') {
    const triangles = scaleTris(trianglesFromGeometry(runtime.receptor.geo), scale);
    const filename = 'receptor_' + slug(model.receptor.name) + '_' + fitTagStr + '.stl';
    const n = triangles.length / 9;
    return baseResult(id, filename, triangles, '已导出 ' + filename + '（' + n + ' 个三角形，单位 mm）', warnings, { triangles: n, kind: 'receptor' });
  }
  const ligMatch = /^ligand:([0-9]+)$/.exec(String(id));
  if (ligMatch) {
    const k = Number(ligMatch[1]);
    const L = runtime.ligands[k];
    if (!L) throw new Error('配体不存在：' + id);
    const triangles = scaleTris(trianglesFromGeometry(L.geo), scale);
    const filename = 'ligand_' + slug(L.meta.name) + '_' + fitTagStr + '.stl';
    const n = triangles.length / 9;
    return baseResult(id, filename, triangles, '已导出 ' + filename + '（' + n + ' 个三角形，单位 mm）', warnings,
      { triangles: n, k, name: L.meta.name, role: L.meta.role || '', kind: 'ligand' });
  }
  if (id === 'ligands_all') {
    if (!runtime.ligands.length) throw new Error('还没有载入模型');
    const parts = runtime.ligands.map((L) => trianglesFromGeometry(L.geo));
    const total = parts.reduce((n, t) => n + t.length, 0);
    const raw = new Float64Array(total);
    let off = 0;
    for (const t of parts) { raw.set(t, off); off += t.length; }
    const triangles = scaleTris(raw, scale);
    const filename = 'ligands_all_' + fitTagStr + '.stl';
    const n = triangles.length / 9;
    return baseResult(id, filename, triangles, '已导出 ' + filename + '（' + n + ' 个三角形，单位 mm）', warnings,
      { triangles: n, count: runtime.ligands.length, names: runtime.ligands.map((L) => L.meta.name), kind: 'ligands' });
  }
  if (id === 'halfA' || id === 'halfB') {
    if (!state.project.split.enabled) throw new Error('先在“拆分”页启用拆分');
    const side = id === 'halfA' ? 'A' : 'B';
    const holesEnabled = !!state.project.connectors.magnet.holesEnabled;
    const h = buildHalf(state, runtime, side, { holes: holesEnabled });
    let post = null;
    if (state.project.connectors.dowel.enabled) {
      const plan = ctx.dowel !== undefined ? ctx.dowel : dowelPlan(state, runtime);
      if (plan && plan.valid !== false) post = dowelHalfSdfTris(state, runtime, side, plan);
      if (!post) {
        const why = plan && plan.reason ? '：' + plan.reason : '';
        warnings.push('立柱底座不可用，未打立柱孔' + why);
      }
    }
    if (post) h.tris = post.tris;
    else if (state.project.manufacturing.faceDown) orientFaceDown(h.tris, side, state.project.split);
    const triangles = scaleTris(h.tris, scale);
    const filename = 'receptor_' + slug(model.receptor.name) + '_half' + side + (holesEnabled ? '_holes' : '') + (post ? '_post' : '')
      + (state.project.manufacturing.faceDown && !post ? '_facedown' : '') + '_' + fitTagStr + '.stl';
    let detail;
    if (post) {
      detail = (post.magnets ? '含 ' + post.magnets + ' 个磁铁孔、' : '') + '含 ⌀' + num(post.holeR * scale, 2) + ' mm 立柱孔（深 ' + num(post.depth * scale, 1) + ' mm）';
    } else {
      detail = (h.holes ? '含 ' + h.holes + ' 个磁铁孔' : '未打孔')
        + (h.repaired ? '，切面自动修补 ' + h.repaired + ' 处' : '')
        + (h.skipped.length ? '；磁铁 #' + h.skipped.join('、#') + ' 的孔会穿透或重叠，未导出' : '')
        + (h.open ? '；有 ' + h.open + ' 条轮廓未闭合，请检查' : '');
      if (h.skipped.length) warnings.push('磁铁 #' + h.skipped.join('、#') + ' 的孔会穿透或重叠，未导出');
      if (h.open) warnings.push('有 ' + h.open + ' 条轮廓未闭合，请检查');
    }
    const n = triangles.length / 9;
    const summary = '已导出 ' + filename + '（' + n + ' 个三角形，' + detail + '）';
    const info = {
      kind: 'half', side, triangles: n, holes: post ? post.magnets : h.holes,
      skipped: post ? [] : h.skipped, open: post ? 0 : h.open, loops: post ? 0 : h.loops,
      capTris: post ? 0 : h.capTris, repaired: post ? 0 : h.repaired, flipped: post ? 0 : h.flipped,
      dowel: !!post, faceDown: !post && !!state.project.manufacturing.faceDown,
      holeR: post ? post.holeR * scale : null, depth: post ? post.depth * scale : null,
    };
    return baseResult(id, filename, triangles, summary, warnings, info);
  }
  if (id === 'stand') {
    if (!state.project.stand.enabled) throw new Error('先在“支架”页启用展示支架');
    const plan = ctx.stand !== undefined ? ctx.stand : standPlan(state, runtime);
    if (!plan) throw new Error('还没有可用的模型');
    const triangles = Float64Array.from(plan.tris);
    const filename = 'stand_' + fitTagStr + '.stl';
    const n = triangles.length / 9;
    const summary = '已导出 ' + filename + '（' + n + ' 个三角形，' + num(plan.size, 1) + ' × ' + num(plan.topMax, 1) + ' mm，体积 '
      + num(plan.volume / 1000, 1) + ' cm³，底面 z=0）';
    return baseResult(id, filename, triangles, summary, warnings, {
      kind: 'stand', triangles: n, size: plan.size, topMax: plan.topMax, volume: plan.volume,
      stemLen: plan.stemLen, effLift: plan.effLift, baseH: plan.baseH, bottom: plan.bottom,
    });
  }
  if (id === 'dowelBase') {
    const dw = state.project.connectors.dowel;
    if (!dw.enabled) throw new Error('先在“连接”页启用立柱');
    if (!state.project.split.enabled) throw new Error('先在“拆分”页启用拆分');
    const plan = ctx.dowel !== undefined ? ctx.dowel : dowelPlan(state, runtime);
    if (!plan || plan.valid === false) throw new Error((plan && plan.reason) || '当前切面无法生成立柱底板');
    const r = dowelBaseTris(state, runtime, plan);
    const info = dowelInfo(state, runtime, plan);
    if (!r || !info) throw new Error((plan && plan.reason) || '当前切面无法生成立柱底板');
    const triangles = scaleTris(r.tris, scale);
    const filename = 'post_base_dia' + num(dw.diameter, 1) + '_depth' + num(dw.depth, 1) + '_' + fitTagStr + '.stl';
    const n = triangles.length / 9;
    const orient = info.orientation || { az: 0, el: 90 };
    const infoWarn = info.warnings || [];
    for (const w of infoWarn) warnings.push(w);
    const summary = '已导出 ' + filename + '（底板 ⌀' + num(info.baseR * 2, 1) + ' × ' + num(dw.baseThickness, 1)
      + ' mm，立柱 ⌀' + num(dw.diameter, 1) + ' mm，底面方位 ' + num(orient.az, 0) + '° / 仰角 ' + num(orient.el, 0)
      + '°，底面 z=0' + (infoWarn.length ? '；' + infoWarn.join('；') : '') + '）';
    return baseResult(id, filename, triangles, summary, warnings, { kind: 'dowelBase', triangles: n, ...info });
  }
  throw new Error('未知的导出项：' + id);
}

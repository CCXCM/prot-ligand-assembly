import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { V3, AX, aa, toVector3 } from '../domain/units.js';
import { decodeBundle } from '../domain/model/bundle.js';
import { createRuntime } from './runtime.js';
import { createInitialState, PROJECT_FILENAME } from './state.js';
import { normalAngles } from '../domain/split/split.js';
import { solveFitPlan } from '../domain/fit/fit.js';
import {
  addPlanePair as domainAddPlanePair, addMagnet, removeMagnet as domainRemoveMagnet,
  toggleMagnetPole as domainToggleMagnetPole,
} from '../domain/connectors/magnets.js';
import { buildProjectDocument as buildDoc, applyProjectDocument as applyDoc } from './project.js';

// Small deterministic palette for external-part style defaults (hex strings).
export const IMPORT_PALETTE = ['#2ed1c2', '#7aa2ff', '#c58bff', '#ff9e64', '#9be564', '#f78fb3'];

// Parse an imported STL / 3MF / OBJ file into a THREE object with dimensions and volume (headless).
async function parseImportFile(file, index, color) {
  const buf = await file.arrayBuffer(), ext = String(file.name).split('.').pop().toLowerCase();
  let obj;
  if (ext === 'stl') {
    let g = new STLLoader().parse(buf);
    g.deleteAttribute('normal');
    g = mergeVertices(g, 1e-4);
    g.computeVertexNormals();
    obj = new THREE.Mesh(g, null);
  } else if (ext === '3mf') {
    obj = new ThreeMFLoader().parse(buf);
  } else if (ext === 'obj') {
    obj = new OBJLoader().parse(new TextDecoder().decode(buf));
  } else {
    throw new Error('不支持的格式');
  }
  const mat = new THREE.MeshStandardMaterial({
    color: color ? new THREE.Color(color) : new THREE.Color().setHSL((index * 0.37) % 1, 0.55, 0.62),
    roughness: 0.55, metalness: 0.05,
  });
  let vol = 0;
  obj.traverse((o) => {
    if (!o.isMesh) return;
    o.material = mat;
    const p = o.geometry.attributes.position, ix = o.geometry.index, tri = ix ? ix.count : p.count;
    for (let i = 0; i < tri; i += 3) {
      const a = ix ? ix.getX(i) : i, b = ix ? ix.getX(i + 1) : i + 1, c = ix ? ix.getX(i + 2) : i + 2;
      const ax = p.getX(a), ay = p.getY(a), az = p.getZ(a), bx = p.getX(b), by = p.getY(b), bz = p.getZ(b), cx = p.getX(c), cy = p.getY(c), cz = p.getZ(c);
      vol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
    }
  });
  obj.updateMatrixWorld(true);
  const dims = new THREE.Box3().setFromObject(obj).getSize(new THREE.Vector3()).toArray();
  return { obj, dims, volume: Math.abs(vol) };
}

/**
 * Command API. All state changes go through store.update/replace with slice names so the app
 * derivation and subscribers run synchronously after each command.
 */
export function createActions(app) {
  const store = app.store;

  const actions = {
    async loadBundle(input) {
      const { model, sections } = await decodeBundle(input);
      const rt = createRuntime(model, sections);
      const prev = store.getState();
      const next = createInitialState(model.ligands.length);
      if (prev && prev.project && prev.project.manufacturing) {
        next.project.manufacturing.printer = prev.project.manufacturing.printer;
        next.project.manufacturing.nozzle = prev.project.manufacturing.nozzle;
        next.project.manufacturing.bed = prev.project.manufacturing.bed.slice();
      }
      const preset = model.splitPresets && model.splitPresets[0];
      if (preset && Array.isArray(preset.n) && preset.n.length === 3) {
        const angles = normalAngles(V3(preset.n[0], preset.n[1], preset.n[2]));
        next.project.split.az = angles.az;
        next.project.split.el = angles.el;
      }
      // Model loaded: session defaults to the import tab but loading switches to the fit tab.
      next.session.panel = 'fit';
      app._setRuntime(rt);
      store.replace(next, ['model', 'all']);
      return model;
    },

    selectLigand(k) {
      const state = store.getState(), rt = app.runtime;
      if (!rt || !rt.ligands[k]) return false;
      const current = state.session.selectedLigand;
      if (k === current) return false;
      const oldLig = rt.ligands[current] || rt.ligands[0];
      const freeze = !state.project.split.anchor && oldLig;
      store.update(freeze ? ['session', 'split'] : ['session'], (s) => {
        if (!s.project.split.anchor && oldLig) s.project.split.anchor = [oldLig.c.x, oldLig.c.y, oldLig.c.z];
        s.session.selectedLigand = k;
      });
      return true;
    },

    resetFit() {
      store.update(['fit'], (s) => {
        const fit = s.project.fit;
        fit.pocketOffset = 0;
        for (const st of fit.ligands) {
          st.scale = 1; st.offset = 0;
          st.trim = { enabled: false, receptorShare: 0.5, fillet: 1.5 };
        }
        delete fit.trim;
      });
    },

    solveFit(mode) {
      const state = store.getState(), rt = app.runtime;
      if (!rt || !rt.ligands.length) return null;
      const plan = solveFitPlan(rt, state, mode);
      if (!plan) return null;
      store.update(['fit'], (s) => {
        s.project.fit.pocketOffset = plan.pocketOffset;
        const st = s.project.fit.ligands[plan.selected];
        if (st) st.offset = plan.ligandOffset;
      });
      return plan;
    },

    setSplitPreset(name) {
      const key = String(name);
      if (key === 'flip') return actions.flipSplit();
      const rt = app.runtime;
      let n;
      if (key === 'x') n = AX.X;
      else if (key === 'y') n = AX.Y;
      else if (key === 'z') n = AX.Z;
      else {
        const idx = Number(key);
        const preset = rt && rt.model && rt.model.splitPresets ? rt.model.splitPresets[idx] : null;
        if (!Number.isInteger(idx) || idx < 0 || !preset || !Array.isArray(preset.n)) return false;
        n = V3(preset.n[0], preset.n[1], preset.n[2]);
      }
      const angles = normalAngles(n);
      store.update(['split'], (s) => {
        const sp = s.project.split;
        sp.az = angles.az; sp.el = angles.el; sp.offset = 0; sp.anchor = null; sp.enabled = true;
      });
      return true;
    },

    flipSplit() {
      store.update(['split'], (s) => {
        const sp = s.project.split;
        sp.az = sp.az > 0 ? sp.az - 180 : sp.az + 180;
        sp.el = -sp.el;
        sp.offset = -sp.offset;
      });
      return true;
    },

    addPlanePair(point) {
      const rt = app.runtime;
      if (!rt) return null;
      let entity = null;
      store.update(['connectors.magnets', 'session'], (s) => {
        entity = domainAddPlanePair(s, rt, point);
      });
      return entity;
    },

    addSurfaceMagnet(hit) {
      if (!hit || !hit.p || !hit.n) return null;
      const rt = app.runtime;
      if (!rt) return null;
      const state = store.getState(), scale = state.project.fit.scale;
      const hp = toVector3(hit.p), hn = toVector3(hit.n);
      const axisW = hn.clone().negate();
      const center = hp.clone().addScaledVector(axisW, aa(state.project.connectors.magnet.thickness / 2, scale));
      let entity = null;
      store.update(['connectors.magnets', 'session'], (s) => {
        if (hit.which === 'lig') {
          const k = hit.k != null ? hit.k : 0;
          const L = rt.ligands[k], st = s.project.fit.ligands[k];
          if (L && st) {
            const c = L.c, scl = st.scale, dL = aa(st.offset, scale), R = L.poseR, T = L.poseT;
            const dx = center.x - c.x - T[0], dy = center.y - c.y - T[1], dz = center.z - c.z - T[2];
            const bx = c.x + R[0] * dx + R[3] * dy + R[6] * dz, by = c.y + R[1] * dx + R[4] * dy + R[7] * dz, bz = c.z + R[2] * dx + R[5] * dy + R[8] * dz;
            const ax = R[0] * axisW.x + R[3] * axisW.y + R[6] * axisW.z;
            const ay = R[1] * axisW.x + R[4] * axisW.y + R[7] * axisW.z;
            const az = R[2] * axisW.x + R[5] * axisW.y + R[8] * axisW.z;
            const pos = [c.x + (bx + dL * ax - c.x) / scl, c.y + (by + dL * ay - c.y) / scl, c.z + (bz + dL * az - c.z) / scl];
            entity = addMagnet(s, 'lig:' + k, pos, [ax, ay, az]);
          } else {
            entity = addMagnet(s, 'rec', [center.x, center.y, center.z], [axisW.x, axisW.y, axisW.z]);
          }
        } else {
          entity = addMagnet(s, 'rec', [center.x, center.y, center.z], [axisW.x, axisW.y, axisW.z]);
        }
      });
      return entity;
    },

    removeMagnet(idOrEntity) {
      const id = typeof idOrEntity === 'object' && idOrEntity ? idOrEntity.id : idOrEntity;
      const exists = store.getState().project.connectors.magnets.some((m) => m.id === id);
      if (!exists) return [];
      let removed = [];
      store.update(['connectors.magnets'], (s) => { removed = domainRemoveMagnet(s, id); });
      return removed;
    },

    toggleMagnetPole(idOrEntity) {
      const id = typeof idOrEntity === 'object' && idOrEntity ? idOrEntity.id : idOrEntity;
      const exists = store.getState().project.connectors.magnets.some((m) => m.id === id);
      if (!exists) return null;
      let target = null;
      store.update(['connectors.magnets'], (s) => { target = domainToggleMagnetPole(s, id); });
      return target;
    },

    setMagnetPick(mode) {
      const cur = store.getState().session.pickMode;
      const next = cur === mode ? null : mode;
      store.update(['session'], (s) => { s.session.pickMode = next; });
      return next;
    },

    setPick(mode) {
      const next = mode === 'plane' || mode === 'surface' ? mode : null;
      store.update(['session'], (s) => { s.session.pickMode = next; });
      return next;
    },

    applyProjectDocument(data) {
      const rt = app.runtime;
      const cur = store.getState();
      const next = applyDoc(cur, rt, data);
      store.replace(next, ['all']);
      return next;
    },

    buildProjectDocument() {
      return buildDoc(store.getState(), app.runtime);
    },

    exportProject() {
      const document = actions.buildProjectDocument();
      const json = JSON.stringify(document, null, 2);
      return { filename: PROJECT_FILENAME, mime: 'application/json', json, document, blob: new Blob([json], { type: 'application/json' }) };
    },

    async importFiles(...inputs) {
      const files = [];
      const add = (f) => {
        if (f == null) return;
        if (Array.isArray(f)) { for (const x of f) add(x); return; }
        if (typeof f === 'object' && typeof f.name !== 'string' && typeof f.length === 'number') {
          for (let i = 0; i < f.length; i++) add(f[i]);
          return;
        }
        files.push(f);
      };
      for (const f of inputs) add(f);
      const state = store.getState();
      const scale = state.project.fit.scale;
      let nextId = state.session.nextImportId;
      const created = [], results = [];
      for (const file of files) {
        const id = nextId;
        const color = IMPORT_PALETTE[(id - 1) % IMPORT_PALETTE.length];
        try {
          const { obj, dims, volume } = await parseImportFile(file, id, color);
          const im = {
            id, name: file.name, obj, k: 1 / scale, t: [0, 0, 0], r: [0, 0, 0],
            dims, volume, visible: true, color, opacity: 1, wireframe: false,
          };
          nextId++;
          created.push(im);
          results.push({ ok: true, id, name: file.name, import: im });
        } catch (err) {
          results.push({ ok: false, name: file.name, error: err && err.message ? err.message : String(err) });
        }
      }
      if (created.length) {
        store.update(['session'], (s) => {
          s.session.imports.push(...created);
          s.session.nextImportId = Math.max(s.session.nextImportId, nextId);
        });
      }
      return results;
    },
  };
  return actions;
}

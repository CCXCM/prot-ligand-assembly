import * as THREE from 'three';
import { DEG, clamp, toVector3 } from '../domain/units.js';

const AXIS_DEFS = [
  { id: 'x', dir: new THREE.Vector3(1, 0, 0), color: 0xff5a4f },
  { id: 'y', dir: new THREE.Vector3(0, 1, 0), color: 0x36d6a2 },
  { id: 'z', dir: new THREE.Vector3(0, 0, 1), color: 0x5b8cff },
];
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const RING_RADIUS = 1.15;
const ARROW_LENGTH = 1.22;

// Transform gizmo for the selected ligand: X/Y/Z arrows (translate) and rings (rotate) with invisible
// raycast proxies. The root is placed at the ligand pivot (c + poseT, model angstrom) and scaled from
// camera distance each frame so it keeps a constant screen size. Picking/editing lives in ui/manipulator.js.
export function createTransformGizmo(ctx) {
  const root = new THREE.Group();
  root.visible = false;
  ctx.scene.add(root);
  const translateGroup = new THREE.Group();
  const rotateGroup = new THREE.Group();
  translateGroup.visible = false;
  rotateGroup.visible = false;
  root.add(translateGroup, rotateGroup);

  const visibleEntries = [];
  const translateProxies = [];
  const rotateProxies = [];
  const proxyMaterial = new THREE.MeshBasicMaterial({
    transparent: true, opacity: 0, depthWrite: false, depthTest: false, side: THREE.DoubleSide,
  });

  function makeMaterial(axisId, color) {
    const base = new THREE.Color(color);
    const mat = new THREE.MeshBasicMaterial({
      color: base.clone(), depthTest: false, depthWrite: false, transparent: true, opacity: 0.96, toneMapped: false,
    });
    visibleEntries.push({ axis: axisId, mat, base, hover: base.clone().lerp(new THREE.Color(0xffffff), 0.48) });
    return mat;
  }

  for (const def of AXIS_DEFS) {
    // ---- translate arrow (+ invisible cylinder hit proxy) ----
    const tMat = makeMaterial(def.id, def.color);
    const arrow = new THREE.Group();
    arrow.quaternion.setFromUnitVectors(Y_AXIS, def.dir);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.78, 10), tMat);
    shaft.position.y = 0.55; shaft.renderOrder = 200; shaft.frustumCulled = false;
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.28, 14), tMat);
    tip.position.y = 1.1; tip.renderOrder = 200; tip.frustumCulled = false;
    arrow.add(shaft, tip);
    const tProxy = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 1.15, 8), proxyMaterial);
    tProxy.position.y = 0.68;
    tProxy.userData.handle = def.id;
    tProxy.userData.kind = 'translate';
    arrow.add(tProxy);
    translateProxies.push(tProxy);
    translateGroup.add(arrow);

    // ---- rotate ring (+ invisible torus hit proxy) ----
    const rMat = makeMaterial(def.id, def.color);
    const ringQuat = new THREE.Quaternion().setFromUnitVectors(Z_AXIS, def.dir);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(RING_RADIUS, 0.024, 10, 96), rMat);
    ring.quaternion.copy(ringQuat); ring.renderOrder = 200; ring.frustumCulled = false;
    rotateGroup.add(ring);
    const rProxy = new THREE.Mesh(new THREE.TorusGeometry(RING_RADIUS, 0.1, 8, 72), proxyMaterial);
    rProxy.quaternion.copy(ringQuat);
    rProxy.userData.handle = def.id;
    rProxy.userData.kind = 'rotate';
    rotateGroup.add(rProxy);
    rotateProxies.push(rProxy);
  }

  const state = {
    visible: false, mode: 'translate', pivot: new THREE.Vector3(), scale: 1, hovered: null, k: 0,
  };

  function setHover(handle) {
    const h = handle === 'x' || handle === 'y' || handle === 'z' ? handle : null;
    if (state.hovered === h) return;
    state.hovered = h;
    for (const e of visibleEntries) e.mat.color.copy(e.axis === h ? e.hover : e.base);
    ctx.requestRender();
  }

  function updateScale(camera, canvas) {
    if (!state.visible || !camera) return;
    let visibleHeight;
    if (camera.isOrthographicCamera) {
      visibleHeight = (camera.top - camera.bottom) / (camera.zoom || 1);
    } else {
      const dist = camera.position.distanceTo(state.pivot);
      if (!(dist > 1e-6)) return;
      visibleHeight = 2 * dist * Math.tan(DEG * camera.fov / 2);
    }
    const s = Math.max(1e-4, visibleHeight * 0.11);
    if (Math.abs(s - state.scale) > 1e-7) {
      state.scale = s;
      root.scale.setScalar(s);
    }
    void canvas;
  }

  function pickHandle(origin, direction) {
    if (!state.visible) return null;
    root.updateMatrixWorld(true);
    const o = toVector3(origin);
    const d = toVector3(direction);
    if (d.lengthSq() < 1e-16) return null;
    d.normalize();
    const rc = new THREE.Raycaster(o, d);
    const proxies = state.mode === 'rotate' ? rotateProxies : translateProxies;
    const hits = rc.intersectObjects(proxies, false);
    for (const hit of hits) {
      const handle = hit.object && hit.object.userData ? hit.object.userData.handle : null;
      if (handle) return handle;
    }
    return null;
  }

  function sync(app, st, derived, runtime, runtimeChanged) {
    const session = (st && st.session) || {};
    const view = (st && st.view) || {};
    const n = runtime && runtime.ligands ? runtime.ligands.length : 0;
    const k = n ? clamp(Math.round(session.selectedLigand || 0), 0, n - 1) : 0;
    state.k = k;
    state.mode = session.gizmoMode === 'rotate' ? 'rotate' : 'translate';
    if (runtimeChanged && state.hovered !== null) setHover(null);
    const showLig = Array.isArray(view.showLig) ? view.showLig : [];
    const visible = !!(runtime && n && session.showGizmo !== false && !session.pickMode && showLig[k] !== false);
    if (!visible) {
      state.visible = false;
      root.visible = false;
      if (state.hovered !== null) setHover(null);
      ctx.requestRender();
      return;
    }
    const L = runtime.ligands[k];
    const T = L.poseT || [0, 0, 0];
    state.pivot.set(L.c.x + T[0], L.c.y + T[1], L.c.z + T[2]);
    root.position.copy(state.pivot);
    root.visible = true;
    state.visible = true;
    translateGroup.visible = state.mode === 'translate';
    rotateGroup.visible = state.mode === 'rotate';
    updateScale(ctx.camera, ctx.renderer.domElement);
    ctx.requestRender();
  }

  function axisVector(id) {
    const def = AXIS_DEFS.find((a) => a.id === id);
    return def ? def.dir.clone() : new THREE.Vector3();
  }

  // World point on a visible handle (useful for tests / synthetic pointer positioning).
  function handleWorldPoint(handle, kind) {
    const def = AXIS_DEFS.find((a) => a.id === handle);
    if (!def) return state.pivot.clone();
    const mode = kind === 'rotate' || kind === 'translate' ? kind : state.mode;
    const dir = def.dir;
    if (mode === 'translate') {
      return state.pivot.clone().addScaledVector(dir, ARROW_LENGTH * state.scale * 0.82);
    }
    let perp;
    if (handle === 'x') perp = new THREE.Vector3(0, Math.SQRT1_2, Math.SQRT1_2);
    else if (handle === 'y') perp = new THREE.Vector3(Math.SQRT1_2, 0, Math.SQRT1_2);
    else perp = new THREE.Vector3(Math.SQRT1_2, Math.SQRT1_2, 0);
    return state.pivot.clone().addScaledVector(perp, RING_RADIUS * state.scale);
  }

  // Client-pixel projection of a world point (diagnostics / e2e helpers).
  function screenPoint(world) {
    const v = toVector3(world);
    v.project(ctx.camera);
    const rect = ctx.renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + (v.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-v.y * 0.5 + 0.5) * rect.height,
      z: v.z,
    };
  }

  return {
    root,
    get visible() { return state.visible; },
    get mode() { return state.mode; },
    get scale() { return state.scale; },
    get hovered() { return state.hovered; },
    get pivotWorld() { return state.pivot.clone(); },
    get selectedLigand() { return state.k; },
    axisVector,
    handleWorldPoint,
    screenPoint,
    pickHandle,
    setHover,
    sync,
    updateScale,
  };
}

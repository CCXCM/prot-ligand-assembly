import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { S } from '../core/state.js';
import { AX, V3, aa } from '../core/util.js';
import { META, REC, LIG, scene, planeA, planeB, requestRender } from '../core/ctx.js';
import { splitN, splitD } from '../core/split.js';
import { placeMagnets } from '../core/magnets.js';
import { geometryFrom } from '../core/geometry.js';
import { refreshBed } from './bed.js';

// ------------------------------------------------------------------ receptor, ligand and cavity meshes
export function hatchTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 64, 64);
  g.strokeStyle = '#b9b2a4'; g.lineWidth = 7;
  g.beginPath(); g.moveTo(-8, 72); g.lineTo(72, -8); g.stroke();
  g.beginPath(); g.moveTo(-72, 72); g.lineTo(72, -72); g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export function stencilMat(plane, side, op) {
  return new THREE.MeshBasicMaterial({
    side, colorWrite: false, depthWrite: false, depthTest: false, transparent: true,
    clippingPlanes: [plane],
    stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc,
    stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: op,
  });
}

export function buildReceptor(sec) {
  const m = META.receptor;
  const geo = geometryFrom(sec[m.pos], m.bbox, sec[m.idx]);
  REC.geo = geo; REC.n = m.nVerts;
  REC.base = geo.attributes.position.array.slice();
  REC.nrm = geo.attributes.normal.array.slice();
  REC.col = new Float32Array(REC.n * 3);
  geo.setAttribute('color', new THREE.BufferAttribute(REC.col, 3));
  REC.lo = V3(...m.bbox[0]); REC.hi = V3(...m.bbox[1]);
  REC.center = REC.lo.clone().add(REC.hi).multiplyScalar(0.5);
  REC.radius = REC.hi.clone().sub(REC.lo).length() * 0.5;
  REC.volume = m.volume;
  geo.boundingSphere = new THREE.Sphere(REC.center.clone(), REC.radius + 6);
  REC.capTex = hatchTexture();
  const capGeo = new THREE.PlaneGeometry(1, 1);
  const mk = (plane, tint, order) => {
    const main = new THREE.MeshStandardMaterial({ color: tint, vertexColors: true, roughness: 0.62, metalness: 0.02, side: THREE.FrontSide, transparent: true, clippingPlanes: [plane] });
    const capMat = new THREE.MeshStandardMaterial({
      color: tint, map: REC.capTex, roughness: 0.85, metalness: 0, side: THREE.DoubleSide, transparent: true,
      stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
      stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
    });
    const half = new THREE.Mesh(geo, main);
    const back = new THREE.Mesh(geo, stencilMat(plane, THREE.BackSide, THREE.IncrementWrapStencilOp));
    const front = new THREE.Mesh(geo, stencilMat(plane, THREE.FrontSide, THREE.DecrementWrapStencilOp));
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.onAfterRender = (r) => r.clearStencil();
    for (const o of [half, back, front, cap]) { o.frustumCulled = false; scene.add(o); }
    back.renderOrder = front.renderOrder = order;
    cap.renderOrder = order + 1;
    half.renderOrder = order + 2;
    return { half, back, front, cap, main, capMat };
  };
  REC.A = mk(planeA, 0xffffff, 10);
  REC.B = mk(planeB, 0xdbe6ff, 20);
}

export function placeCap(cap, n, d) {
  cap.position.copy(REC.center).addScaledVector(n, d - REC.center.dot(n));
  cap.quaternion.setFromUnitVectors(AX.Z, n);
  cap.scale.setScalar(REC.radius * 2.1);
}

// ------------------------------------------------------------------ ligand
export function buildLigand(sec) {
  const m = META.ligand;
  const geo = geometryFrom(sec[m.pos], m.bbox, sec[m.idx]);
  LIG.geo = geo; LIG.n = m.nVerts;
  LIG.base = geo.attributes.position.array.slice();
  LIG.nrm = geo.attributes.normal.array.slice();
  LIG.clear = new Float32Array(LIG.n);
  LIG.col = new Float32Array(LIG.n * 3);
  geo.setAttribute('color', new THREE.BufferAttribute(LIG.col, 3));
  LIG.c = V3(...m.centroid);
  LIG.poseR = [1, 0, 0, 0, 1, 0, 0, 0, 1]; LIG.poseT = [0, 0, 0]; LIG.poseQ = new THREE.Quaternion();
  LIG.volume = m.volume;
  LIG.mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.05 });
  LIG.mesh = new THREE.Mesh(geo, LIG.mat);
  LIG.mesh.renderOrder = 30;
  scene.add(LIG.mesh);
}

export function buildSkel() {
  if (!META) return;
  const rStick = aa(S.stick), ext = Math.min(rStick * 0.6, 0.3);
  const parts = [];
  const q = new THREE.Quaternion(), col = new THREE.Color();
  for (const p of META.licorice) {
    const g = new THREE.CylinderGeometry(rStick, rStick, p.h + 2 * ext, 14, 1, false);
    g.applyQuaternion(q.setFromUnitVectors(AX.Y, V3(...p.axis)));
    g.translate(p.c[0], p.c[1], p.c[2]);
    col.setRGB(p.color[0], p.color[1], p.color[2], THREE.SRGBColorSpace);
    const arr = new Float32Array(g.attributes.position.count * 3);
    for (let i = 0; i < arr.length; i += 3) { arr[i] = col.r; arr[i + 1] = col.g; arr[i + 2] = col.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    parts.push(g);
  }
  if (LIG.skel) { scene.remove(LIG.skel); LIG.skel.geometry.dispose(); LIG.skel.material.dispose(); LIG.skel = null; }
  if (!parts.length) return;                      // no stick model in this bundle
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  LIG.skel = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.05 }));
  scene.add(LIG.skel);
}

export function buildCavity(sec) {
  const m = META.cavity;
  if (!m) return;
  const geo = geometryFrom(sec[m.pos], m.bbox, sec[m.idx]);
  REC.cav = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xc56bff, roughness: 0.5, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }));
  REC.cav.renderOrder = 6;
  scene.add(REC.cav);
}

export function setVis(H, on, whole) {
  H.half.visible = on;
  H.back.visible = H.front.visible = H.cap.visible = on && !whole;
}
export function applySplit() {
  const sp = S.split, n = splitN(), d = splitD(), e = aa(sp.explode), show = S.showRec;
  if (sp.on) {
    planeA.normal.copy(n).negate(); planeA.constant = d;
    planeB.normal.copy(n); planeB.constant = -(d + e);
    placeCap(REC.A.cap, n, d);
    placeCap(REC.B.cap, n, d + e);
    setVis(REC.A, show && sp.showA);
    setVis(REC.B, show && sp.showB);
  } else {
    planeA.normal.set(0, 0, 0); planeA.constant = 1;      // clips nothing, no shader rebuild
    setVis(REC.A, show, true);
    setVis(REC.B, false);
  }
  const off = sp.on ? aa(sp.travel) : 0;
  LIG.mesh.position.copy(n).multiplyScalar(off);
  if (LIG.skel) {
    const c = LIG.c, R = LIG.poseR, T = LIG.poseT;
    LIG.skel.quaternion.copy(LIG.poseQ);
    LIG.skel.position.set(c.x + T[0] - (R[0] * c.x + R[1] * c.y + R[2] * c.z), c.y + T[1] - (R[3] * c.x + R[4] * c.y + R[5] * c.z), c.z + T[2] - (R[6] * c.x + R[7] * c.y + R[8] * c.z)).addScaledVector(n, off);
  }
  placeMagnets();
  requestRender();
}

export function syncMaterials() {
  const o = S.recOpacity, solid = o > 0.995;
  for (const H of [REC.A, REC.B]) {
    H.main.opacity = o; H.main.depthWrite = solid; H.main.wireframe = S.wire;
    H.capMat.opacity = o; H.capMat.depthWrite = solid;
  }
  const lo = S.ligOpacity;
  if (LIG.mat.transparent !== (lo < 0.995)) { LIG.mat.transparent = lo < 0.995; LIG.mat.needsUpdate = true; }
  LIG.mat.opacity = lo;
  LIG.mesh.visible = S.showLig;
  if (LIG.skel) LIG.skel.visible = S.showSkel;
  if (REC.cav) REC.cav.visible = S.showCav;
  const rep = REC.radius * 2.1 / aa(1.6);
  REC.capTex.repeat.set(rep, rep);
  refreshBed(false);
}
// Remove every mesh that belongs to the current model and free its GPU resources.
export function disposeParts() {
  for (const H of [REC.A, REC.B]) {
    if (!H) continue;
    for (const o of [H.half, H.back, H.front, H.cap]) if (o) scene.remove(o);
    if (H.main) H.main.dispose();
    if (H.capMat) H.capMat.dispose();
    if (H.cap) H.cap.geometry.dispose();
  }
  REC.A = null; REC.B = null;
  if (REC.cav) { scene.remove(REC.cav); REC.cav.geometry.dispose(); REC.cav.material.dispose(); REC.cav = null; }
  if (REC.geo) { REC.geo.dispose(); REC.geo = null; }
  if (REC.capTex) { REC.capTex.dispose(); REC.capTex = null; }
  if (LIG.skel) { scene.remove(LIG.skel); LIG.skel.geometry.dispose(); LIG.skel.material.dispose(); LIG.skel = null; }
  if (LIG.mesh) { scene.remove(LIG.mesh); LIG.mat.dispose(); LIG.mesh = null; }
  if (LIG.geo) { LIG.geo.dispose(); LIG.geo = null; }
}

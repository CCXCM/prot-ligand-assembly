import * as THREE from 'three';
import { AX, V3, aa } from '../domain/units.js';
import { effectiveHalfVisibility } from '../domain/split/split.js';

// Hatched texture used on the stencil-capped cut face.
function hatchTexture() {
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

function stencilMat(plane, side, op) {
  return new THREE.MeshBasicMaterial({
    side, colorWrite: false, depthWrite: false, depthTest: false, transparent: true,
    clippingPlanes: [plane],
    stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc,
    stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: op,
  });
}

// Receptor halves A/B clipped by the split plane with a stencil-capped hatched cut face.
// All clipping parameters come from app.derived.split; no split math is done here.
export function createReceptorView(ctx) {
  const planeA = new THREE.Plane();
  const planeB = new THREE.Plane();
  const capTex = hatchTexture();
  const capGeo = new THREE.PlaneGeometry(1, 1);
  let runtimeRef = null;
  let A = null, B = null;

  function makeHalf(plane, tint, order) {
    const main = new THREE.MeshStandardMaterial({
      color: tint, vertexColors: true, roughness: 0.62, metalness: 0.02,
      side: THREE.FrontSide, transparent: true, clippingPlanes: [plane],
    });
    const capMat = new THREE.MeshStandardMaterial({
      color: tint, map: capTex, roughness: 0.85, metalness: 0, side: THREE.DoubleSide, transparent: true,
      stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
      stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
    });
    const geo = runtimeRef.receptor.geo;
    const half = new THREE.Mesh(geo, main);
    const back = new THREE.Mesh(geo, stencilMat(plane, THREE.BackSide, THREE.IncrementWrapStencilOp));
    const front = new THREE.Mesh(geo, stencilMat(plane, THREE.FrontSide, THREE.DecrementWrapStencilOp));
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.onAfterRender = (r) => r.clearStencil();
    for (const o of [half, back, front, cap]) { o.frustumCulled = false; ctx.scene.add(o); }
    back.renderOrder = front.renderOrder = order;
    cap.renderOrder = order + 1;
    half.renderOrder = order + 2;
    return { half, back, front, cap, main, capMat, backMat: back.material, frontMat: front.material };
  }

  function disposeHalf(H) {
    if (!H) return;
    for (const o of [H.half, H.back, H.front, H.cap]) if (o) ctx.scene.remove(o);
    if (H.main) H.main.dispose();
    if (H.capMat) H.capMat.dispose();
    if (H.backMat) H.backMat.dispose();
    if (H.frontMat) H.frontMat.dispose();
  }

  function clear() {
    const geo = runtimeRef && runtimeRef.receptor ? runtimeRef.receptor.geo : null;
    disposeHalf(A); disposeHalf(B);
    A = B = null;
    if (geo) geo.dispose();
  }

  function placeCap(cap, center, radius, n, d) {
    cap.position.copy(center).addScaledVector(n, d - center.dot(n));
    cap.quaternion.setFromUnitVectors(AX.Z, n);
    cap.scale.setScalar(radius * 2.1);
  }

  function setVis(H, on, whole) {
    H.half.visible = on;
    H.back.visible = H.front.visible = H.cap.visible = on && !whole;
  }

  return {
    sync(app, state, derived, runtime, _runtimeChanged) {
      if (runtime !== runtimeRef) {
        clear();
        runtimeRef = runtime;
        if (runtime && runtime.receptor && runtime.receptor.geo) {
          A = makeHalf(planeA, 0xffffff, 10);
          B = makeHalf(planeB, 0xdbe6ff, 20);
        }
      }
      if (!runtime || !A || !B) return;
      const rec = runtime.receptor;
      const view = state.view, scale = state.project.fit.scale;
      const ds = derived.split;
      const n = V3(ds.normal[0], ds.normal[1], ds.normal[2]);
      const d = ds.d;
      const e = aa(view.explode || 0, scale);
      const { splitOn, showA, showB } = effectiveHalfVisibility(state);
      const showRec = view.showRec !== false;

      if (splitOn) {
        // Translate the whole B half by the explode offset while clipping/capping it at d + e, so the
        // B solid, its cut cap, the fragment overlay and B magnets all occupy the same shifted frame.
        planeA.normal.copy(n).negate(); planeA.constant = d;
        planeB.normal.copy(n); planeB.constant = -(d + e);
        A.half.position.set(0, 0, 0); A.back.position.set(0, 0, 0); A.front.position.set(0, 0, 0);
        const shiftB = n.clone().multiplyScalar(e);
        B.half.position.copy(shiftB); B.back.position.copy(shiftB); B.front.position.copy(shiftB);
        placeCap(A.cap, rec.center, rec.radius, n, d);
        placeCap(B.cap, rec.center, rec.radius, n, d + e);
        setVis(A, showRec && showA, false);
        setVis(B, showRec && showB, false);
      } else {
        planeA.normal.set(0, 0, 0); planeA.constant = 1;
        for (const H of [A, B]) {
          H.half.position.set(0, 0, 0);
          H.back.position.set(0, 0, 0);
          H.front.position.set(0, 0, 0);
        }
        setVis(A, showRec, true);
        setVis(B, false, true);
      }

      const opacity = view.recOpacity != null ? view.recOpacity : 0.38;
      const solid = opacity > 0.995;
      const wire = !!view.wire;
      for (const H of [A, B]) {
        H.main.opacity = opacity; H.main.depthWrite = solid; H.main.wireframe = wire;
        H.capMat.opacity = opacity; H.capMat.depthWrite = solid; H.capMat.wireframe = wire;
      }
      const rep = (rec.radius * 2.1 * scale) / 1.6;
      capTex.repeat.set(rep, rep);
      ctx.requestRender();
    },
  };
}

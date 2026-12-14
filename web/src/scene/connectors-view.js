import * as THREE from 'three';
import { AX } from '../domain/units.js';
import { effectiveHalfVisibility } from '../domain/split/split.js';

// Magnet meshes (two-tone cylinder halves + x-ray shell) and the dowel base preview mesh.
export function createConnectorsView(ctx) {
  const cyl = new THREE.CylinderGeometry(1, 1, 1, 32, 1, false);
  const northMat = new THREE.MeshStandardMaterial({ color: 0xff4d4d, roughness: 0.32, metalness: 0.4 });
  const southMat = new THREE.MeshStandardMaterial({ color: 0x3d7bff, roughness: 0.32, metalness: 0.4 });
  const xrayMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.14, depthTest: false, depthWrite: false });

  const groups = new Map();
  let dowelMesh = null, dowelPlanRef = null;

  function makeGroup(entity) {
    const g = new THREE.Group();
    for (const s of [1, -1]) {
      const h = new THREE.Mesh(cyl, s * entity.pole > 0 ? northMat : southMat);
      h.position.y = s * entity.height / 4;
      g.add(h);
    }
    const x = new THREE.Mesh(cyl, xrayMat);
    x.renderOrder = 2;
    g.add(x);
    ctx.scene.add(g);
    return g;
  }

  function updateGroup(g, e) {
    const radius = e.radius, height = e.height;
    for (let i = 0; i < 2; i++) {
      const s = i === 0 ? 1 : -1;
      const h = g.children[i];
      h.scale.set(radius, height / 2, radius);
      h.position.y = s * height / 4;
      h.material = s * e.pole > 0 ? northMat : southMat;
    }
    const x = g.children[2];
    x.scale.set(radius * 1.03, height * 1.03, radius * 1.03);
    g.position.set(e.worldPos[0], e.worldPos[1], e.worldPos[2]);
    const axis = new THREE.Vector3(e.worldAxis[0], e.worldAxis[1], e.worldAxis[2]);
    if (axis.lengthSq() < 1e-12) axis.set(0, 0, 1);
    g.quaternion.setFromUnitVectors(AX.Y, axis.normalize());
  }

  function disposeDowel() {
    if (!dowelMesh) return;
    ctx.scene.remove(dowelMesh);
    if (dowelMesh.geometry) dowelMesh.geometry.dispose();
    if (dowelMesh.material) dowelMesh.material.dispose();
    dowelMesh = null;
    dowelPlanRef = null;
  }

  return {
    sync(app, state, derived, runtime, runtimeChanged) {
      if (runtimeChanged) {
        for (const g of groups.values()) ctx.scene.remove(g);
        groups.clear();
        disposeDowel();
      }
      if (!runtime) return;
      const view = state.view;
      const { splitOn, showA, showB } = effectiveHalfVisibility(state);
      const showLig = Array.isArray(view.showLig) ? view.showLig : [];

      const seen = new Set();
      for (const e of derived.magnets) {
        seen.add(e.id);
        let g = groups.get(e.id);
        if (!g) { g = makeGroup(e); groups.set(e.id, g); }
        updateGroup(g, e);
        const k = e.hostLigand;
        let visible = view.showMag !== false && (k < 0 || showLig[k] !== false);
        if (splitOn) {
          if (e.host === 'A') visible = visible && showA;
          else if (e.host === 'B') visible = visible && showB;
        }
        g.visible = visible;
      }
      for (const [id, g] of Array.from(groups)) {
        if (!seen.has(id)) {
          ctx.scene.remove(g);
          groups.delete(id);
        }
      }

      const rawPlan = state.project.connectors.dowel.enabled ? derived.dowel : null;
      const validPlan = rawPlan && rawPlan.valid !== false ? rawPlan : null;
      const matrix = validPlan && typeof app.dowelMatrix === 'function' ? app.dowelMatrix() : null;
      if (!validPlan || !matrix) {
        disposeDowel();
      } else if (validPlan !== dowelPlanRef) {
        disposeDowel();
        const preview = app.dowelPreviewTris();
        if (preview && preview.tris && preview.tris.length) {
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(preview.tris), 3));
          geo.computeVertexNormals();
          const mat = new THREE.MeshStandardMaterial({ color: 0xffb224, roughness: 0.55, metalness: 0.05, side: THREE.FrontSide });
          dowelMesh = new THREE.Mesh(geo, mat);
          dowelMesh.matrixAutoUpdate = false;
          dowelMesh.matrix.copy(matrix);
          dowelMesh.matrixWorldNeedsUpdate = true;
          ctx.scene.add(dowelMesh);
          dowelPlanRef = validPlan;
        } else {
          dowelPlanRef = validPlan;
        }
      }
      ctx.requestRender();
    },
  };
}

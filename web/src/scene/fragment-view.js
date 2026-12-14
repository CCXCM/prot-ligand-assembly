import * as THREE from 'three';
import { FRAGMENT_COLOR } from '../domain/palette.js';
import { effectiveHalfVisibility } from '../domain/split/split.js';
import { V3, aa } from '../domain/units.js';

// 3D highlight overlay for loose fragments/specks, built from derived.fragments[side].looseTriangles.
// The geometry is in model coordinates (angstrom); the B mesh is shifted by the visual explode offset.
export function createFragmentView(ctx) {
  const material = new THREE.MeshStandardMaterial({
    color: FRAGMENT_COLOR,
    emissive: new THREE.Color(FRAGMENT_COLOR),
    emissiveIntensity: 0.28,
    roughness: 0.5,
    metalness: 0.08,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const meshes = { A: null, B: null };
  const refs = { A: null, B: null };
  const visible = { A: false, B: false };

  function disposeSide(side) {
    const mesh = meshes[side];
    if (mesh) {
      ctx.scene.remove(mesh);
      if (mesh.geometry) mesh.geometry.dispose();
      meshes[side] = null;
    }
    refs[side] = null;
    visible[side] = false;
  }

  function setFragments(side, frag) {
    if (frag === refs[side]) return;
    disposeSide(side);
    refs[side] = frag || null;
    if (!frag || !frag.looseTriangles || !frag.looseTriangles.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(frag.looseTriangles), 3));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, material);
    mesh.renderOrder = 35;
    mesh.frustumCulled = false;
    mesh.visible = false;
    ctx.scene.add(mesh);
    meshes[side] = mesh;
  }

  return {
    material,
    sync(app, state, derived, runtime, runtimeChanged) {
      if (runtimeChanged) {
        disposeSide('A');
        disposeSide('B');
      }
      if (!runtime) {
        visible.A = false;
        visible.B = false;
        ctx.requestRender();
        return;
      }
      const frags = (derived && derived.fragments) || { A: null, B: null };
      setFragments('A', frags.A);
      setFragments('B', frags.B);

      const view = state.view || {};
      const { splitOn, showA, showB } = effectiveHalfVisibility(state);
      const highlight = !!view.highlightFragments;
      const showRec = view.showRec !== false;
      const scale = state.project.fit.scale;
      const n = derived && derived.split && Array.isArray(derived.split.normal)
        ? V3(derived.split.normal[0], derived.split.normal[1], derived.split.normal[2])
        : V3(0, 0, 1);
      const shift = splitOn ? n.clone().multiplyScalar(aa(view.explode || 0, scale)) : V3(0, 0, 0);
      for (const side of ['A', 'B']) {
        const mesh = meshes[side];
        if (!mesh) { visible[side] = false; continue; }
        if (side === 'B') mesh.position.copy(shift);
        else mesh.position.set(0, 0, 0);
        const on = splitOn && highlight && showRec && (side === 'A' ? showA : showB);
        mesh.visible = on;
        visible[side] = on;
      }
      ctx.requestRender();
    },
    overlayState() { return { A: !!visible.A, B: !!visible.B }; },
    meshPosition(side) {
      const mesh = meshes[side];
      return mesh ? [mesh.position.x, mesh.position.y, mesh.position.z] : null;
    },
  };
}

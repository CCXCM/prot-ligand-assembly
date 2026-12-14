import * as THREE from 'three';

// Ligand meshes and the optional cavity mesh. Geometry and vertex colours live in app.runtime and
// are updated in place by the fit derivation; this view only owns materials and scene membership.
export function createLigandView(ctx) {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.05 });
  const cavityMaterial = new THREE.MeshStandardMaterial({
    color: 0xc56bff, roughness: 0.5, transparent: true, opacity: 0.8,
    side: THREE.DoubleSide, depthWrite: false,
  });
  let runtimeRef = null;
  let meshes = [];
  let cavityMesh = null;

  function clear() {
    for (const m of meshes) {
      ctx.scene.remove(m);
      if (m.geometry) m.geometry.dispose();
    }
    meshes = [];
    if (cavityMesh) {
      ctx.scene.remove(cavityMesh);
      if (cavityMesh.geometry) cavityMesh.geometry.dispose();
      cavityMesh = null;
    }
  }

  return {
    sync(app, state, derived, runtime, _runtimeChanged) {
      if (runtime !== runtimeRef) {
        clear();
        runtimeRef = runtime;
        if (runtime) {
          for (const L of runtime.ligands) {
            const mesh = new THREE.Mesh(L.geo, material);
            mesh.renderOrder = 30;
            ctx.scene.add(mesh);
            meshes.push(mesh);
          }
          if (runtime.cavity) {
            cavityMesh = new THREE.Mesh(runtime.cavity.geo, cavityMaterial);
            cavityMesh.renderOrder = 6;
            ctx.scene.add(cavityMesh);
          }
        }
      }
      if (!runtime) return;
      const view = state.view;
      const opacity = view.ligOpacity != null ? view.ligOpacity : 1;
      const transparent = opacity < 0.995;
      if (material.transparent !== transparent) { material.transparent = transparent; material.needsUpdate = true; }
      material.opacity = opacity;
      const showLig = Array.isArray(view.showLig) ? view.showLig : [];
      for (let k = 0; k < meshes.length; k++) meshes[k].visible = showLig[k] !== false;
      if (cavityMesh) cavityMesh.visible = !!view.showCav;
      ctx.requestRender();
    },
  };
}

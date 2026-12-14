import * as THREE from 'three';

// Opaque preview of the shape-matched display stand: plan.tris are in the stand frame (mm) and are
// placed in model coordinates with standMatrix(plan). Opaque so the translucent receptor blends right.
export function createStandView(ctx) {
  let planRef = null, mesh = null;

  function dispose() {
    if (!mesh) return;
    ctx.scene.remove(mesh);
    if (mesh.geometry) mesh.geometry.dispose();
    if (mesh.material) mesh.material.dispose();
    mesh = null;
    planRef = null;
  }

  return {
    sync(app, state, derived) {
      const plan = state.project.stand.enabled ? derived.stand : null;
      if (!plan || !plan.tris || !plan.tris.length) {
        dispose();
        ctx.requestRender();
        return;
      }
      if (plan !== planRef || !mesh) {
        dispose();
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(plan.tris), 3));
        geo.computeVertexNormals();
        const mat = new THREE.MeshStandardMaterial({ color: 0xffb224, roughness: 0.55, metalness: 0.05, side: THREE.FrontSide });
        mesh = new THREE.Mesh(geo, mat);
        mesh.matrixAutoUpdate = false;
        const matrix = app.standMatrix();
        if (matrix) mesh.matrix.copy(matrix);
        ctx.scene.add(mesh);
        planRef = plan;
      }
      ctx.requestRender();
    },
  };
}

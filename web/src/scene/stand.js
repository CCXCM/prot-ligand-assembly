// Preview of the shape-matched display stand: the generated stand-frame mesh (mm) is placed in the
// model frame with a matrix, so it sits under the complex in the chosen display orientation.
import * as THREE from 'three';
import { scene } from '../core/ctx.js';
import { S } from '../core/state.js';
import { standPlan, standMatrix } from '../core/stand.js';
import { postPreviewTris } from '../core/post.js';

let mesh = null;

export function disposeStand() {
  if (!mesh) return;
  scene.remove(mesh);
  mesh.geometry.dispose();
  mesh.material.dispose();
  mesh = null;
}

export function updateStandPreview() {
  disposeStand();
  if (!S.stand.on) return;
  const post = S.stand.type === 'post' ? postPreviewTris() : null;
  if (S.stand.type === 'post') {
    if (!post || !post.tris.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(post.tris), 3));
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color: 0xffb224, roughness: 0.55, metalness: 0.05, side: THREE.FrontSide });
    mesh = new THREE.Mesh(geo, mat);
    mesh.matrixAutoUpdate = false;
    scene.add(mesh);
    return;
  }
  const plan = standPlan();
  if (!plan || !plan.tris.length) return;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(plan.tris), 3));
  geo.computeVertexNormals();
  // Opaque and depth-writing: the receptor is translucent (and writes no depth), so a translucent stand
  // would be blended in the wrong order and appear to cut through the model. Opaque keeps the occlusion
  // correct; hide the receptor to inspect the stand itself.
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffb224, roughness: 0.55, metalness: 0.05, side: THREE.FrontSide,
  });
  mesh = new THREE.Mesh(geo, mat);
  mesh.matrixAutoUpdate = false;
  mesh.matrix.copy(standMatrix(plan));
  scene.add(mesh);
}
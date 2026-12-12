import * as THREE from 'three';
import { S } from '../core/state.js';
import { AX, V3 } from '../core/util.js';
import { GIZ, camera, controls, renderer } from '../core/ctx.js';

// ------------------------------------------------------------------ axis gizmo
export function letterSprite(ch, color) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  g.font = '700 44px monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = color; g.fillText(ch, 32, 35);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false }));
}
export function buildGizmo() {
  GIZ.scene = new THREE.Scene();
  GIZ.cam = new THREE.PerspectiveCamera(36, 1, 0.1, 20);
  const axes = [['X', 0xff5a4f, V3(1, 0, 0)], ['Y', 0x36d6a2, V3(0, 1, 0)], ['Z', 0x5b8cff, V3(0, 0, 1)]];
  for (const [name, color, dir] of axes) {
    const mat = new THREE.MeshBasicMaterial({ color });
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1, 10), mat);
    rod.position.copy(dir).multiplyScalar(0.5);
    rod.quaternion.setFromUnitVectors(AX.Y, dir);
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.22, 12), mat);
    tip.position.copy(dir).multiplyScalar(1.1);
    tip.quaternion.copy(rod.quaternion);
    const lab = letterSprite(name, '#' + color.toString(16).padStart(6, '0'));
    lab.position.copy(dir).multiplyScalar(1.42); lab.scale.setScalar(0.42);
    GIZ.scene.add(rod, tip, lab);
  }
}
export function renderGizmo() {
  if (!S.showAxes) return;
  const el = renderer.domElement, w = el.clientWidth, h = el.clientHeight, s = 78;
  GIZ.cam.position.copy(camera.position).sub(controls.target).normalize().multiplyScalar(4.2);
  GIZ.cam.up.copy(camera.up);
  GIZ.cam.lookAt(0, 0, 0);
  renderer.clearDepth();
  renderer.setScissorTest(true);
  renderer.setViewport(w - s - 12, 30, s, s);
  renderer.setScissor(w - s - 12, 30, s, s);
  renderer.render(GIZ.scene, GIZ.cam);
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, w, h);
}

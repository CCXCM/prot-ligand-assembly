import * as THREE from 'three';
import { MAG } from '../core/ctx.js';

// ------------------------------------------------------------------ magnet mesh assets
// ------------------------------------------------------------------ magnets
export function initMagAssets() {
  MAG.cyl = new THREE.CylinderGeometry(1, 1, 1, 32, 1, false);
  MAG.nMat = new THREE.MeshStandardMaterial({ color: 0xff4d4d, roughness: 0.32, metalness: 0.4 });
  MAG.sMat = new THREE.MeshStandardMaterial({ color: 0x3d7bff, roughness: 0.32, metalness: 0.4 });
  MAG.xray = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.14, depthTest: false, depthWrite: false });
}
export function magnetMesh(m) {
  const g = new THREE.Group();
  for (const s of [1, -1]) {
    const h = new THREE.Mesh(MAG.cyl, s * m.pole > 0 ? MAG.nMat : MAG.sMat);
    h.scale.set(m.r, m.h / 2, m.r);
    h.position.y = s * m.h / 4;
    g.add(h);
  }
  const x = new THREE.Mesh(MAG.cyl, MAG.xray);
  x.scale.set(m.r * 1.03, m.h * 1.03, m.r * 1.03);
  x.renderOrder = 2;
  g.add(x);
  return g;
}
export function paintMagnet(m) {
  m.group.children[0].material = m.pole > 0 ? MAG.nMat : MAG.sMat;
  m.group.children[1].material = m.pole > 0 ? MAG.sMat : MAG.nMat;
}

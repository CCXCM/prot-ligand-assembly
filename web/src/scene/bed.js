import * as THREE from 'three';
import { S } from '../core/state.js';
import { BED, REC, scene } from '../core/ctx.js';

// ------------------------------------------------------------------ print bed
// ------------------------------------------------------------------ bed + gizmo
export function bedTexture() {
  const [bx, by] = S.bed, mx = Math.max(bx, by);
  const W = Math.round(1024 * bx / mx), H = Math.round(1024 * by / mx), ppm = W / bx;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(22,26,31,0.72)'; g.fillRect(0, 0, W, H);
  g.lineWidth = 1;
  for (let x = 0; x <= bx; x += 10) { g.strokeStyle = x % 50 === 0 ? 'rgba(255,255,255,0.20)' : 'rgba(255,255,255,0.07)'; g.beginPath(); g.moveTo(x * ppm, 0); g.lineTo(x * ppm, H); g.stroke(); }
  for (let y = 0; y <= by; y += 10) { g.strokeStyle = y % 50 === 0 ? 'rgba(255,255,255,0.20)' : 'rgba(255,255,255,0.07)'; g.beginPath(); g.moveTo(0, y * ppm); g.lineTo(W, y * ppm); g.stroke(); }
  g.strokeStyle = 'rgba(255,178,36,0.85)'; g.lineWidth = 3; g.strokeRect(1.5, 1.5, W - 3, H - 3);
  g.fillStyle = 'rgba(255,178,36,0.75)'; g.font = '600 ' + Math.round(7 * ppm) + 'px monospace'; g.textBaseline = 'bottom';
  g.fillText(bx + ' × ' + by + ' mm', 5 * ppm, H - 4 * ppm);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

export function buildBed() {
  BED.tex = bedTexture();
  BED.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: BED.tex, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
  BED.mesh.renderOrder = 1;
  scene.add(BED.mesh);
}
export function refreshBed(retex) {
  if (!REC.center) return;
  if (retex) { BED.tex.dispose(); BED.tex = bedTexture(); BED.mesh.material.map = BED.tex; BED.mesh.material.needsUpdate = true; }
  const k = 1 / S.scale;
  BED.mesh.scale.set(S.bed[0] * k, S.bed[1] * k, 1);
  BED.mesh.position.set(REC.center.x, REC.center.y, REC.lo.z - 0.4);
  BED.mesh.visible = S.showBed;
}

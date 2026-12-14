import * as THREE from 'three';

// Print bed plate textured with a 10 mm grid and labelled with the current bed size (mm).
function bedTexture(bed) {
  const [bx, by] = bed, mx = Math.max(bx, by);
  const W = Math.round(1024 * bx / mx), H = Math.round(1024 * by / mx), ppm = W / bx;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(22,26,31,0.72)'; g.fillRect(0, 0, W, H);
  g.lineWidth = 1;
  for (let x = 0; x <= bx; x += 10) {
    g.strokeStyle = x % 50 === 0 ? 'rgba(255,255,255,0.20)' : 'rgba(255,255,255,0.07)';
    g.beginPath(); g.moveTo(x * ppm, 0); g.lineTo(x * ppm, H); g.stroke();
  }
  for (let y = 0; y <= by; y += 10) {
    g.strokeStyle = y % 50 === 0 ? 'rgba(255,255,255,0.20)' : 'rgba(255,255,255,0.07)';
    g.beginPath(); g.moveTo(0, y * ppm); g.lineTo(W, y * ppm); g.stroke();
  }
  g.strokeStyle = 'rgba(255,178,36,0.85)'; g.lineWidth = 3; g.strokeRect(1.5, 1.5, W - 3, H - 3);
  g.fillStyle = 'rgba(255,178,36,0.75)'; g.font = '600 ' + Math.round(7 * ppm) + 'px monospace'; g.textBaseline = 'bottom';
  g.fillText(bx + ' × ' + by + ' mm', 5 * ppm, H - 4 * ppm);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

export function createBedView(ctx) {
  const geo = new THREE.PlaneGeometry(1, 1);
  const mat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 1;
  mesh.visible = false;
  ctx.scene.add(mesh);
  let texture = null, texKey = '';

  return {
    sync(app, state, derived, runtime) {
      if (!runtime || !runtime.receptor) { mesh.visible = false; return; }
      const bed = state.project.manufacturing.bed;
      const key = bed.join('x');
      if (key !== texKey) {
        if (texture) texture.dispose();
        texture = bedTexture(bed);
        texKey = key;
        mat.map = texture;
        mat.needsUpdate = true;
      }
      const k = 1 / state.project.fit.scale;
      mesh.scale.set(bed[0] * k, bed[1] * k, 1);
      mesh.position.set(runtime.receptor.center.x, runtime.receptor.center.y, runtime.receptor.lo.z - 0.4);
      mesh.visible = state.view.showBed !== false;
      ctx.requestRender();
    },
  };
}

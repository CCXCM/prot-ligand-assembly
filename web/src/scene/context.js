import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { V3 } from '../domain/units.js';

// Low-level three.js presentation context: renderer, scene, camera, orbit controls, raycaster and
// render-on-demand scheduling. It knows nothing about the domain state; renderer.js drives it.
export function createContext(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, stencil: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.localClippingEnabled = true;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 1, 4000);
  camera.up.set(0, 0, 1);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.14;

  const hemi = new THREE.HemisphereLight(0xffffff, 0x2b3038, 1.05);
  hemi.position.set(0, 0, 1);
  scene.add(hemi);
  const key = new THREE.DirectionalLight(0xffffff, 1.9);
  key.position.set(-0.5, -0.7, 1).multiplyScalar(400);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xbcd0ff, 0.6);
  fill.position.set(0.8, 0.5, -0.2).multiplyScalar(400);
  scene.add(fill);

  const raycaster = new THREE.Raycaster();
  let needsRender = true;
  const requestRender = () => { needsRender = true; };
  controls.addEventListener('change', requestRender);

  const ctx = {
    renderer, scene, camera, controls, raycaster,
    requestRender,
    beforeRender: null,
    afterRender: null,

    render() {
      needsRender = false;
      if (ctx.beforeRender) ctx.beforeRender();
      renderer.render(scene, camera);
      if (ctx.afterRender) ctx.afterRender();
    },
    renderIfNeeded() { if (needsRender) ctx.render(); },
    renderNow() { ctx.render(); },
    start(tick) { renderer.setAnimationLoop(tick); },

    resize() {
      const parent = canvas.parentElement;
      const w = parent ? parent.clientWidth : 0, h = parent ? parent.clientHeight : 0;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      requestRender();
    },

    // Standard views keep +Z as the camera up vector; position is target + dir * dist.
    viewDir(dir, dist) {
      camera.up.set(0, 0, 1);
      const d = V3(dir.x, dir.y, dir.z).normalize();
      camera.position.copy(controls.target).addScaledVector(d, dist);
      camera.lookAt(controls.target);
      controls.update();
      requestRender();
    },

    // View with a custom up vector (display orientation / bottom view).
    viewFrom(up, dir, dist) {
      camera.up.copy(up).normalize();
      const d = V3(dir.x, dir.y, dir.z).normalize();
      camera.position.copy(controls.target).addScaledVector(d, dist);
      camera.lookAt(controls.target);
      controls.update();
      requestRender();
    },
  };

  const resizeObserver = new ResizeObserver(() => ctx.resize());
  resizeObserver.observe(canvas.parentElement);
  ctx.resize();
  return ctx;
}

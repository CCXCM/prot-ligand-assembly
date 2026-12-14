import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { V3, DEG } from '../domain/units.js';

// Low-level three.js presentation context: renderer, scene, perspective + orthographic cameras,
// orbit controls, raycaster and render-on-demand scheduling. It knows nothing about the domain state;
// renderer.js drives it. Switching projection swaps controls.object while preserving the view pose.
export function createContext(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, stencil: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.localClippingEnabled = true;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const perspective = new THREE.PerspectiveCamera(30, 1, 1, 4000);
  perspective.up.set(0, 0, 1);
  const orthographic = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 5000);
  orthographic.up.set(0, 0, 1);
  let activeCamera = perspective;
  let projection = 'perspective';
  let aspect = 1;
  let orthoHeight = 100;

  const controls = new OrbitControls(perspective, canvas);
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

  function syncOrthoProjection() {
    const halfH = orthoHeight / 2;
    orthographic.left = -halfH * aspect;
    orthographic.right = halfH * aspect;
    orthographic.top = halfH;
    orthographic.bottom = -halfH;
    orthographic.updateProjectionMatrix();
  }
  syncOrthoProjection();

  function setProjection(mode) {
    const next = mode === 'orthographic' ? 'orthographic' : 'perspective';
    if (next === projection) return;
    const oldCam = activeCamera;
    const newCam = next === 'orthographic' ? orthographic : perspective;
    newCam.position.copy(oldCam.position);
    newCam.quaternion.copy(oldCam.quaternion);
    newCam.up.copy(oldCam.up);
    if (next === 'orthographic') {
      const dist = Math.max(1e-3, oldCam.position.distanceTo(controls.target));
      orthoHeight = 2 * dist * Math.tan(DEG * perspective.fov / 2);
      orthographic.zoom = 1;
      syncOrthoProjection();
    } else {
      perspective.aspect = aspect;
      perspective.updateProjectionMatrix();
    }
    activeCamera = newCam;
    controls.object = newCam;
    newCam.updateMatrixWorld();
    controls.update();
    projection = next;
    requestRender();
  }

  function setOrthoHeight(height) {
    if (!(height > 0) || !isFinite(height)) return;
    orthoHeight = height;
    orthographic.zoom = 1;
    syncOrthoProjection();
    requestRender();
  }

  function setAutoRotate(on) {
    controls.autoRotate = !!on;
    if (controls.autoRotate) requestRender();
  }

  const ctx = {
    renderer, scene, controls, raycaster, perspective, orthographic,
    get camera() { return activeCamera; },
    get projection() { return projection; },
    requestRender,
    setProjection,
    setOrthoHeight,
    setAutoRotate,
    beforeRender: null,
    afterRender: null,

    render() {
      needsRender = false;
      if (ctx.beforeRender) ctx.beforeRender();
      renderer.render(scene, activeCamera);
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
      aspect = w / h;
      perspective.aspect = aspect;
      perspective.updateProjectionMatrix();
      syncOrthoProjection();
      requestRender();
    },

    // Standard views keep +Z as the camera up vector; position is target + dir * dist.
    viewDir(dir, dist) {
      activeCamera.up.set(0, 0, 1);
      const d = V3(dir.x, dir.y, dir.z).normalize();
      activeCamera.position.copy(controls.target).addScaledVector(d, dist);
      activeCamera.lookAt(controls.target);
      activeCamera.updateMatrixWorld();
      controls.update();
      requestRender();
    },

    // View with a custom up vector (display orientation / bottom view).
    viewFrom(up, dir, dist) {
      activeCamera.up.copy(up).normalize();
      const d = V3(dir.x, dir.y, dir.z).normalize();
      activeCamera.position.copy(controls.target).addScaledVector(d, dist);
      activeCamera.lookAt(controls.target);
      activeCamera.updateMatrixWorld();
      controls.update();
      requestRender();
    },
  };

  const resizeObserver = new ResizeObserver(() => ctx.resize());
  resizeObserver.observe(canvas.parentElement);
  ctx.resize();
  return ctx;
}

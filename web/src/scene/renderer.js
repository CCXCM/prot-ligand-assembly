import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { DEG, V3 } from '../core/util.js';
import { REC, scene, camera, controls, renderer, needsRender, requestRender, rendered, setSceneCtx } from '../core/ctx.js';
import { renderGizmo } from './gizmo.js';

// ------------------------------------------------------------------ renderer / camera
export function initScene(canvas) {
  const r = new THREE.WebGLRenderer({ canvas, antialias: true, stencil: true, alpha: true, preserveDrawingBuffer: true });
  r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  r.localClippingEnabled = true;
  r.setClearColor(0x000000, 0);
  const sc = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(30, 1, 1, 4000);
  cam.up.set(0, 0, 1);
  const ctl = new OrbitControls(cam, canvas);
  ctl.enableDamping = true;
  ctl.dampingFactor = 0.14;
  ctl.addEventListener('change', requestRender);
  const hemi = new THREE.HemisphereLight(0xffffff, 0x2b3038, 1.05);
  hemi.position.set(0, 0, 1);
  sc.add(hemi);
  const key = new THREE.DirectionalLight(0xffffff, 1.9);
  key.position.set(-0.5, -0.7, 1).multiplyScalar(400);
  sc.add(key);
  const fill = new THREE.DirectionalLight(0xbcd0ff, 0.6);
  fill.position.set(0.8, 0.5, -0.2).multiplyScalar(400);
  sc.add(fill);
  setSceneCtx(r, sc, cam, ctl, new THREE.Raycaster());
  new ResizeObserver(resize).observe(canvas.parentElement);
}

export function resize() {
  const st = renderer.domElement.parentElement, w = st.clientWidth, h = st.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  requestRender();
}

function render() {
  rendered();
  renderer.render(scene, camera);
  renderGizmo();
}

export function renderIfNeeded() { if (needsRender) render(); }

export function renderNow() { render(); }

export function startRenderLoop(fn) { renderer.setAnimationLoop(fn); }

export function viewDir(dir, dist) {
  camera.up.set(0, 0, 1);
  camera.position.copy(controls.target).addScaledVector(dir.clone().normalize(), dist);
  camera.lookAt(controls.target);
  controls.update();
  requestRender();
}

export function resetView() {
  if (!REC.center) return;
  controls.target.copy(REC.center);
  viewDir(V3(-0.42, -0.78, 0.46), REC.radius / Math.sin(camera.fov * DEG / 2) * 1.12);
}
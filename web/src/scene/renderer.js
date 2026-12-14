import { DEG, V3 } from '../domain/units.js';
import { createContext } from './context.js';
import { createReceptorView } from './receptor-view.js';
import { createLigandView } from './ligand-view.js';
import { createConnectorsView } from './connectors-view.js';
import { createStandView } from './stand-view.js';
import { createBedView } from './bed.js';
import { createGizmo } from './gizmo.js';
import { createImportsView } from './imports.js';
import { createFragmentView } from './fragment-view.js';
import { createTransformGizmo } from './transform-gizmo.js';

// Scene composition root: owns the presentation context, the domain views and the camera helpers.
// main.js subscribes to the app store and calls sync() after each derivation; view modules only
// read state/derived/runtime and never run domain algorithms.
export function createScene(canvas, app) {
  const ctx = createContext(canvas);
  const axesGizmo = createGizmo(ctx);
  const fragmentView = createFragmentView(ctx);
  const transformGizmo = createTransformGizmo(ctx);
  ctx.beforeRender = () => transformGizmo.updateScale(ctx.camera, ctx.renderer.domElement);
  ctx.afterRender = () => axesGizmo.render();
  const layers = [
    createReceptorView(ctx),
    createLigandView(ctx),
    createConnectorsView(ctx),
    createStandView(ctx),
    createBedView(ctx),
    createImportsView(ctx),
    fragmentView,
    transformGizmo,
    axesGizmo,
  ];
  let runtimeRef = null;

  function fitDistance() {
    const rt = app.runtime;
    if (!rt || !rt.receptor) return 100;
    return rt.receptor.radius / Math.sin(ctx.perspective.fov * DEG / 2) * 1.12;
  }

  function viewDir(dir, dist) {
    if (!app.runtime) return;
    ctx.viewDir(dir, dist !== undefined ? dist : fitDistance());
  }

  function resetView() {
    const rt = app.runtime;
    if (!rt || !rt.receptor) return;
    const dist = fitDistance();
    if (ctx.projection === 'orthographic') {
      ctx.setOrthoHeight(2 * dist * Math.tan(DEG * ctx.perspective.fov / 2));
    }
    ctx.controls.target.copy(rt.receptor.center);
    viewDir(V3(-0.42, -0.78, 0.46), dist);
  }

  // Display-frame view for the stand panel: W (the display frame up) becomes camera up, so the
  // complex appears in the orientation it would have on the stand.
  function standView(up) {
    if (!app.runtime) return;
    const W = V3(up[0], up[1], up[2]);
    if (W.lengthSq() < 1e-12) return;
    W.normalize();
    const H = V3(-0.55, -0.75, 0).projectOnPlane(W);
    if (H.lengthSq() < 1e-6) H.set(1, 0, 0).projectOnPlane(W);
    H.normalize();
    const dist = Math.max(40, ctx.camera.position.distanceTo(ctx.controls.target));
    ctx.viewFrom(W, H, dist);
  }

  // Bottom view along the base orientation W (look from below, camera up projected perpendicular to W).
  function bottomView(W, up) {
    if (!app.runtime) return;
    let w = W ? V3(W[0], W[1], W[2]) : V3(0, 0, 1);
    if (w.lengthSq() < 1e-12) w = V3(0, 0, 1);
    w.normalize();
    let upv = up ? V3(up[0], up[1], up[2]) : V3(0, 1, 0);
    if (upv.lengthSq() < 1e-12) upv = V3(0, 1, 0);
    upv.projectOnPlane(w);
    if (upv.lengthSq() < 1e-6) upv.set(1, 0, 0).projectOnPlane(w);
    if (upv.lengthSq() < 1e-6) upv.set(0, 0, 1).projectOnPlane(w);
    upv.normalize();
    const dist = Math.max(40, ctx.camera.position.distanceTo(ctx.controls.target));
    ctx.viewFrom(upv, w.clone().negate(), dist);
  }

  // Ray from a browser pointer event, for UI picking / gizmo (raycaster lives in the scene context).
  function pickRay(clientX, clientY) {
    const rect = ctx.renderer.domElement.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    ctx.camera.updateMatrixWorld();
    ctx.raycaster.setFromCamera({ x: ndcX, y: ndcY }, ctx.camera);
    const ray = ctx.raycaster.ray;
    return { origin: ray.origin.clone(), direction: ray.direction.clone() };
  }

  return {
    ctx,
    canvas,
    controls: ctx.controls,
    gizmo: transformGizmo,
    fragmentView,
    fragments: fragmentView,
    fragmentOverlay() { return fragmentView.overlayState(); },
    resize() { ctx.resize(); },
    requestRender() { ctx.requestRender(); },
    renderNow() { ctx.renderNow(); },
    start() {
      ctx.start(() => {
        if (ctx.controls.autoRotate) ctx.requestRender();
        ctx.controls.update();
        ctx.renderIfNeeded();
      });
    },
    sync(appArg, state, derived, changed) {
      const runtime = appArg.runtime;
      const runtimeChanged = runtime !== runtimeRef;
      if (runtimeChanged) runtimeRef = runtime;
      const view = state.view || {};
      ctx.setProjection(view.projection === 'orthographic' ? 'orthographic' : 'perspective');
      ctx.setAutoRotate(!!view.autoRotate);
      for (const layer of layers) layer.sync(appArg, state, derived, runtime, runtimeChanged, changed);
      if (runtimeChanged && runtime && runtime.receptor) resetView();
      ctx.requestRender();
    },
    viewDir,
    resetView,
    standView,
    bottomView,
    pickRay,
  };
}

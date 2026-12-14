// Viewport transform gizmo interaction: pointer drag on gizmo handles (before OrbitControls/picking),
// snapping via GIZMO_STEPS, Esc cancel, W/E mode shortcuts, hover cursors and #gizmo-bar syncing.
import { $ } from './dom.js';
import { V3, aa, clamp } from '../domain/units.js';
import { GIZMO_STEPS, translatePose, rotatePose } from '../domain/fit/manipulation.js';
import { ligandLabel } from '../domain/manufacturing/outputs.js';

function clonePose(pose) {
  return { t: (pose.t || [0, 0, 0]).slice(), r: (pose.r || [0, 0, 0]).slice() };
}

function selectedIndex(state, runtime) {
  const n = runtime && runtime.ligands ? runtime.ligands.length : 0;
  if (!n) return 0;
  return clamp(Math.round((state.session && state.session.selectedLigand) || 0), 0, n - 1);
}

// Coordinate along the axis line pivot + s * axis of the closest point to the pointer ray.
function rayAxisParam(origin, dir, pivot, axis) {
  const b = axis.dot(dir);
  const denom = 1 - b * b;
  if (Math.abs(denom) < 1e-6) return null;
  const w = pivot.clone().sub(origin);
  const aw = axis.dot(w), dw = dir.dot(w);
  return (b * dw - aw) / denom;
}

function rayPlaneHit(origin, dir, pivot, planeNormal) {
  const den = planeNormal.dot(dir);
  if (Math.abs(den) < 1e-6) return null;
  const t = pivot.clone().sub(origin).dot(planeNormal) / den;
  if (!(t > 1e-6)) return null;
  return origin.clone().addScaledVector(dir, t);
}

function isTypingTarget(e) {
  const t = e.target;
  if (!t) return false;
  const tag = t.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable === true;
}

export function createManipulator(app, scene) {
  let drag = null;

  function finishDrag(cancel) {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (cancel) {
      app.store.update(['fit'], (s) => {
        const st = s.project.fit.ligands[d.k];
        if (st) st.pose = clonePose(d.snapshot);
      });
    }
    const ctl = scene.ctx && scene.ctx.controls;
    if (ctl) ctl.enabled = true;
    const canvas = $('#gl');
    if (canvas) {
      try {
        if (canvas.hasPointerCapture && canvas.hasPointerCapture(d.pointerId)) canvas.releasePointerCapture(d.pointerId);
      } catch { /* ignore */ }
      canvas.style.cursor = '';
    }
    if (scene.gizmo) scene.gizmo.setHover(null);
    if (scene.requestRender) scene.requestRender();
  }

  function applyDrag(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const ray = scene.pickRay(e.clientX, e.clientY);
    const step = GIZMO_STEPS[drag.mode][e.shiftKey ? 'coarse' : 'fine'];
    let pose;
    if (drag.mode === 'translate') {
      const s = rayAxisParam(ray.origin, ray.direction, drag.pivot, drag.axis);
      if (s === null) { e.preventDefault(); e.stopPropagation(); return; }
      const rawMm = (s - drag.startValue) * drag.scale;
      const snapped = Math.round(rawMm / step) * step;
      const deltaMm = Number(snapped.toFixed(6));
      pose = translatePose(drag.snapshot, drag.axis, deltaMm);
      // Keep the gizmo translation inside the pose slider/project range (±5 mm per component).
      pose.t = pose.t.map((v) => clamp(v, -5, 5));
    } else {
      const hit = rayPlaneHit(ray.origin, ray.direction, drag.pivot, drag.axis);
      if (!hit) { e.preventDefault(); e.stopPropagation(); return; }
      const v0 = drag.startValue.clone().sub(drag.pivot);
      const v1 = hit.clone().sub(drag.pivot);
      if (v0.lengthSq() < 1e-12 || v1.lengthSq() < 1e-12) { e.preventDefault(); e.stopPropagation(); return; }
      const cross = V3().crossVectors(v0, v1);
      const angleDeg = Math.atan2(cross.dot(drag.axis), v0.dot(v1)) * 180 / Math.PI;
      const snapped = Math.round(angleDeg / step) * step;
      const deltaDeg = Number(snapped.toFixed(6));
      pose = rotatePose(drag.snapshot, drag.axis, deltaDeg);
      // Keep Euler angles within the pose slider/project range (-180..180 degrees).
      pose.r = pose.r.map((v) => clamp(v, -180, 180));
    }
    e.preventDefault();
    e.stopPropagation();
    const k = drag.k;
    app.store.update(['fit'], (s) => {
      const st = s.project.fit.ligands[k];
      if (st) st.pose = { t: pose.t.slice(), r: pose.r.slice() };
    });
  }

  function onPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    const canvas = $('#gl');
    if (!canvas || e.target !== canvas || drag) return;
    const st = app.state;
    if (!app.ready || st.session.pickMode) return;
    const gz = scene.gizmo;
    if (!gz || !gz.visible) return;
    if (scene.ctx && scene.ctx.camera && scene.ctx.renderer) gz.updateScale(scene.ctx.camera, scene.ctx.renderer.domElement);
    const ray = scene.pickRay(e.clientX, e.clientY);
    const handle = gz.pickHandle(ray.origin, ray.direction);
    if (!handle) return;
    const k = selectedIndex(st, app.runtime);
    const fitSt = st.project.fit.ligands[k];
    if (!fitSt) return;
    const mode = st.session.gizmoMode === 'rotate' ? 'rotate' : 'translate';
    const axis = gz.axisVector(handle);
    const scale = st.project.fit.scale;
    const snapshot = clonePose(fitSt.pose);
    const L = app.runtime.ligands[k];
    const pivot = V3(
      L.c.x + aa(snapshot.t[0], scale),
      L.c.y + aa(snapshot.t[1], scale),
      L.c.z + aa(snapshot.t[2], scale),
    );
    let startValue;
    if (mode === 'translate') {
      startValue = rayAxisParam(ray.origin, ray.direction, pivot, axis);
      if (startValue === null) return;
    } else {
      startValue = rayPlaneHit(ray.origin, ray.direction, pivot, axis);
      if (!startValue) return;
    }
    drag = { pointerId: e.pointerId, handle, mode, axis, k, snapshot, scale, pivot, startValue };
    if (scene.ctx && scene.ctx.controls) scene.ctx.controls.enabled = false;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    gz.setHover(handle);
    canvas.style.cursor = 'grabbing';
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    scene.requestRender();
  }

  function onWindowPointerMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    applyDrag(e);
  }

  function onPointerUp(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    finishDrag(false);
  }

  function onPointerCancel(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    finishDrag(true);
  }

  function onCanvasPointerMove(e) {
    if (drag) return;
    const canvas = e.currentTarget;
    const gz = scene.gizmo;
    const st = app.state;
    if (!gz || !gz.visible || !app.ready || st.session.pickMode || e.buttons !== 0) {
      if (gz && gz.hovered !== null) gz.setHover(null);
      if (canvas && !drag) canvas.style.cursor = '';
      return;
    }
    const ray = scene.pickRay(e.clientX, e.clientY);
    const handle = gz.pickHandle(ray.origin, ray.direction);
    if (handle !== gz.hovered) gz.setHover(handle);
    canvas.style.cursor = handle ? 'grab' : '';
  }

  function onCanvasPointerLeave() {
    if (drag) return;
    const gz = scene.gizmo;
    if (gz && gz.hovered !== null) gz.setHover(null);
    const canvas = $('#gl');
    if (canvas) canvas.style.cursor = '';
  }

  function onKeyDown(e) {
    if (drag) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        finishDrag(true);
      }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (isTypingTarget(e)) return;
    const key = typeof e.key === 'string' ? e.key.toLowerCase() : '';
    if (key === 'w' || key === 'e') {
      const mode = key === 'w' ? 'translate' : 'rotate';
      if (app.state.session.gizmoMode !== mode) {
        app.store.update(['session'], (s) => { s.session.gizmoMode = mode; });
      }
      e.preventDefault();
    }
  }

  function setMode(mode) {
    if (app.state.session.gizmoMode !== mode) {
      app.store.update(['session'], (s) => { s.session.gizmoMode = mode; });
    }
  }

  function bind() {
    const canvas = $('#gl');
    canvas.addEventListener('pointermove', onCanvasPointerMove);
    canvas.addEventListener('pointerleave', onCanvasPointerLeave);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointermove', onWindowPointerMove, true);
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('pointercancel', onPointerCancel, true);
    window.addEventListener('keydown', onKeyDown, true);
    $('#b-gizmo-move').addEventListener('click', () => setMode('translate'));
    $('#b-gizmo-rotate').addEventListener('click', () => setMode('rotate'));
    $('#c-gizmo').addEventListener('change', (e) => {
      app.store.update(['session'], (s) => { s.session.showGizmo = e.target.checked; });
    });
  }

  function sync(state, runtime) {
    const bar = $('#gizmo-bar');
    const n = runtime && runtime.ligands ? runtime.ligands.length : 0;
    const hasLig = n > 0;
    const pick = !!state.session.pickMode;
    const showBar = hasLig && !pick;
    bar.hidden = !showBar;
    const mode = state.session.gizmoMode === 'rotate' ? 'rotate' : 'translate';
    $('#b-gizmo-move').classList.toggle('on', mode === 'translate');
    $('#b-gizmo-rotate').classList.toggle('on', mode === 'rotate');
    const cg = $('#c-gizmo');
    if (cg) cg.checked = state.session.showGizmo !== false;
    const target = $('#gizmo-target');
    const sw = bar.querySelector('.gizmo-target .sw');
    if (hasLig) {
      const k = selectedIndex(state, runtime);
      const L = runtime.ligands[k];
      target.textContent = ligandLabel(L.meta, k, n);
      if (sw) sw.style.background = '#' + L.tint.getHexString();
    } else {
      target.textContent = '配体';
      if (sw) sw.style.background = '';
    }
    const canvas = $('#gl');
    if (canvas && !drag && (pick || !hasLig || !scene.gizmo || !scene.gizmo.visible)) {
      if (scene.gizmo && scene.gizmo.hovered !== null) scene.gizmo.setHover(null);
      canvas.style.cursor = '';
    }
  }

  bind();
  return { sync };
}

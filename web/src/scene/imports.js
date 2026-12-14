import { DEG } from '../domain/units.js';

// Imported STL / 3MF / OBJ objects living in state.session.imports; the scene adds/removes them and
// applies their presentation transform (scale, position, rotation in degrees, visibility) plus the
// per-part style fields (color, opacity, wireframe).
export function createImportsView(ctx) {
  const tracked = new Set();

  function disposeObject(obj) {
    ctx.scene.remove(obj);
    obj.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        if (Array.isArray(o.material)) o.material.forEach((m) => m.dispose());
        else o.material.dispose();
      }
    });
  }

  function applyMaterial(material, im) {
    if (!material) return;
    const opacity = im.opacity != null && isFinite(im.opacity) ? Math.min(1, Math.max(0.05, im.opacity)) : 1;
    const transparent = opacity < 0.995;
    if (im.color && material.color) material.color.set(im.color);
    if (material.transparent !== transparent) { material.transparent = transparent; material.needsUpdate = true; }
    material.opacity = opacity;
    material.depthWrite = !transparent;
    if ('wireframe' in material) material.wireframe = !!im.wireframe;
  }

  function applyStyle(obj, im) {
    obj.traverse((o) => {
      if (!o.isMesh || !o.material) return;
      if (Array.isArray(o.material)) o.material.forEach((m) => applyMaterial(m, im));
      else applyMaterial(o.material, im);
    });
  }

  return {
    sync(app, state, derived, runtime, runtimeChanged) {
      const imports = (state.session && state.session.imports) || [];
      const present = new Set(imports);
      for (const obj of Array.from(tracked)) {
        if (!present.has(obj)) {
          disposeObject(obj);
          tracked.delete(obj);
        }
      }
      for (const im of imports) {
        if (!im.obj) continue;
        if (!tracked.has(im.obj)) {
          tracked.add(im.obj);
          ctx.scene.add(im.obj);
        }
        im.obj.scale.setScalar(im.k);
        im.obj.position.set(im.t[0], im.t[1], im.t[2]);
        im.obj.rotation.set(im.r[0] * DEG, im.r[1] * DEG, im.r[2] * DEG);
        im.obj.visible = im.visible !== false;
        applyStyle(im.obj, im);
      }
      if (runtimeChanged || imports.length) ctx.requestRender();
    },
  };
}

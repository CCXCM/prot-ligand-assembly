import { DEG } from '../domain/units.js';

// Imported STL / 3MF / OBJ objects living in state.session.imports; the scene only adds/removes and
// applies their presentation transform (scale, position, rotation in degrees, visibility).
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
      }
      if (runtimeChanged || imports.length) ctx.requestRender();
    },
  };
}

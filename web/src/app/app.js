import { V3 } from '../domain/units.js';
import { splitN, splitAnchor, splitCenter, splitD } from '../domain/split/split.js';
import { standMatrix as domainStandMatrix, standUp as domainStandUp } from '../domain/stand/stand.js';
import { buildHalf } from '../domain/split/half.js';
// Namespace import keeps the app compatible while dowel-core rolls out the generalized dowel API.
import * as dowelDomain from '../domain/connectors/dowel.js';
import { exportOutput } from '../domain/manufacturing/outputs.js';
import { march as domainMarch, visibleRec as domainVisibleRec } from '../domain/picking.js';
import { createStore } from './store.js';
import { createInitialState } from './state.js';
import { createDeriver } from './derive.js';
import { createActions } from './actions.js';

/**
 * Compose the application: store + runtime + derivation + actions. `app.derived` is the current
 * derivation snapshot; `app.subscribe(fn)` listeners run after every derivation as fn(state, changed, derived).
 */
export function createApp() {
  const store = createStore(createInitialState(0));
  const deriver = createDeriver();
  deriver.reset(null);
  const listeners = new Set();
  let runtime = null;
  let derived = deriver.update(store.getState(), ['all']);

  function notify(state, changed, nextDerived) {
    for (const fn of Array.from(listeners)) fn(state, changed, nextDerived);
  }

  store.subscribe((state, changed) => {
    derived = deriver.update(state, changed);
    notify(state, changed, derived);
  });

  const app = {
    store,
    actions: null,
    get runtime() { return runtime; },
    get model() { return runtime ? runtime.model : null; },
    get sections() { return runtime ? runtime.sections : null; },
    get state() { return store.getState(); },
    get derived() { return derived; },
    get ready() { return !!runtime; },

    subscribe(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },

    // Internal: called by loadBundle after creating a new runtime; the following store.replace triggers derive.
    _setRuntime(rt) {
      runtime = rt || null;
      deriver.reset(runtime);
    },

    emit(changed = ['all']) {
      const list = Array.isArray(changed) ? changed.slice() : [String(changed)];
      const state = store.getState();
      derived = deriver.update(state, list);
      notify(state, list, derived);
      return derived;
    },

    refresh() { return app.emit(['all']); },

    getSplitPlane() {
      const state = store.getState(), sp = state.project.split, scale = state.project.fit.scale;
      const center = runtime ? splitCenter(runtime, state.session.selectedLigand) : V3(0, 0, 0);
      const normal = splitN(sp), anchor = splitAnchor(sp, center), d = splitD(sp, center, scale);
      return { normal, d, anchor };
    },

    buildHalf(side, opts) {
      if (!runtime) return null;
      return buildHalf(store.getState(), runtime, side, opts);
    },

    fragments(side) {
      if (!runtime) return null;
      return deriver.fragments(store.getState(), side);
    },

    /**
     * Compute/refresh both half fragment reports (cached by the deriver; recomputes only changed sides),
     * update derived.fragments and notify app subscribers with changed=['fragments'].
     * @returns {{A: object|null, B: object|null}}
     */
    ensureFragments() {
      if (!runtime) return { A: null, B: null };
      const state = store.getState();
      const frags = deriver.ensureFragments(state);
      derived = deriver.get() || derived;
      notify(state, ['fragments'], derived);
      return frags;
    },

    standPlan() { return derived.stand; },
    standMatrix() { return derived.stand ? domainStandMatrix(derived.stand) : null; },
    standUp() { return domainStandUp(store.getState().project.stand); },
    dowelPlan() { return derived.dowel; },
    dowelMatrix() {
      if (!derived.dowel) return null;
      return typeof dowelDomain.dowelMatrix === 'function' ? dowelDomain.dowelMatrix(derived.dowel) : null;
    },
    dowelInfo() {
      if (!runtime || !derived.dowel) return null;
      return dowelDomain.dowelInfo(store.getState(), runtime, derived.dowel);
    },
    dowelBaseTris() {
      if (!runtime || !derived.dowel) return null;
      return dowelDomain.dowelBaseTris(store.getState(), runtime, derived.dowel);
    },
    dowelPreviewTris() {
      if (!runtime || !derived.dowel) return null;
      return dowelDomain.dowelPreviewTris(store.getState(), runtime, derived.dowel);
    },
    dowelHalfSdfTris(side) {
      if (!runtime || !derived.dowel) return null;
      return dowelDomain.dowelHalfSdfTris(store.getState(), runtime, side, derived.dowel);
    },

    exportData(id) {
      if (!runtime) throw new Error('还没有载入模型');
      return exportOutput(id, store.getState(), runtime, { stand: derived.stand, dowel: derived.dowel, split: derived.split });
    },

    march(origin, direction, which) {
      if (!runtime) return null;
      return domainMarch(store.getState(), runtime, origin, direction, which);
    },
    visibleRec(x, y, z) {
      if (!runtime) return true;
      return domainVisibleRec(store.getState(), runtime, x, y, z);
    },
  };
  app.halfFragments = app.fragments;
  app.actions = createActions(app);
  return app;
}

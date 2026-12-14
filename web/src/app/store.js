// Tiny synchronous state store: mutating updates with slice-change metadata and subscribers.
export function createStore(initialState) {
  let state = initialState;
  const listeners = new Set();
  const normalizeChanged = (changed) => (Array.isArray(changed) ? changed.slice() : changed == null ? ['all'] : [String(changed)]);
  return {
    getState() { return state; },
    subscribe(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    update(changed, mutator) {
      if (typeof changed === 'function' && mutator === undefined) { mutator = changed; changed = ['all']; }
      if (typeof mutator !== 'function') throw new Error('store.update requires a mutator function');
      mutator(state);
      const list = normalizeChanged(changed);
      for (const fn of Array.from(listeners)) fn(state, list);
      return state;
    },
    replace(nextState, changed = ['all']) {
      state = nextState;
      const list = normalizeChanged(changed);
      for (const fn of Array.from(listeners)) fn(state, list);
      return state;
    },
  };
}

// Top-bar view buttons, right-hand tab switching and global drag-and-drop routing.
import { $, $$, flash } from './dom.js';
import { V3 } from '../domain/units.js';

const TABS = ['import', 'fit', 'split', 'connectors', 'stand', 'output'];

export function createEvents(app, scene, ctx, helpers) {
  let activeCamera = null;
  let runtimeRef = null;

  function syncViews(state) {
    const rt = app.runtime;
    if (rt !== runtimeRef) { runtimeRef = rt; activeCamera = null; }
    const splitOn = !!state.project.split.enabled;
    let active = activeCamera;
    if (!active) {
      const mode = splitOn ? (state.view.viewMode || 'assembly') : 'assembly';
      active = mode === 'halfA' || mode === 'halfB' ? mode : 'assembly';
    }
    for (const b of $$('#views button')) b.classList.toggle('on', b.dataset.view === active);
  }

  function syncTabs(state) {
    const active = TABS.includes(state.session.panel) ? state.session.panel : 'import';
    for (const b of $$('#tabs button')) b.classList.toggle('on', b.dataset.tab === active);
    for (const sec of $$('.tab')) sec.classList.toggle('on', sec.dataset.tab === active);
  }

  function sync(state) {
    syncViews(state);
    syncTabs(state);
  }

  function bind() {
    $('#tabs').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const tab = b.dataset.tab;
      if (!TABS.includes(tab)) return;
      app.store.update(['session'], (s) => { s.session.panel = tab; });
    });

    $('#views').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const v = b.dataset.view;
      if (v === 'assembly') {
        activeCamera = null;
        app.store.update(['view'], (s) => { s.view.viewMode = 'assembly'; });
        return;
      }
      if (v === 'halfA' || v === 'halfB') {
        if (!app.state.project.split.enabled) {
          flash('先在“拆分”页启用拆分，再查看 A/B 半');
          return;
        }
        activeCamera = null;
        app.store.update(['view'], (s) => { s.view.viewMode = v; });
        const n = app.getSplitPlane().normal.clone();
        if (v === 'halfB') n.negate();
        scene.viewDir(n);
        return;
      }
      if (!app.ready) return;
      if (v === 'top') { activeCamera = 'top'; scene.viewDir(V3(0, -0.001, 1)); }
      else if (v === 'front') { activeCamera = 'front'; scene.viewDir(V3(0, -1, 0)); }
      else if (v === 'side') { activeCamera = 'side'; scene.viewDir(V3(1, 0, 0)); }
      else if (v === 'reset') { activeCamera = null; scene.resetView(); }
      syncViews(app.state);
    });

    // Unified drag-drop routing: .blob loads a model (anywhere), .json loads a project document,
    // .stl/.3mf/.obj add external reference parts.
    function routeFiles(files) {
      const list = Array.from(files || []);
      if (!list.length) return false;
      const blobFile = list.find((f) => /\.blob$/i.test(f.name));
      if (blobFile) { helpers.loadBlobFile(blobFile); return true; }
      const cfg = list.filter((f) => /\.json$/i.test(f.name));
      const meshes = list.filter((f) => /\.(stl|3mf|obj)$/i.test(f.name));
      for (const x of cfg) helpers.loadConfigFile(x);
      if (meshes.length) helpers.importFiles(meshes);
      return cfg.length + meshes.length > 0;
    }

    const stage = $('#stage');
    stage.addEventListener('dragover', (e) => { e.preventDefault(); });
    stage.addEventListener('drop', (e) => {
      e.preventDefault();
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      if (files.length) routeFiles(files);
    });

    window.addEventListener('dragover', (e) => { e.preventDefault(); }, true);
    window.addEventListener('drop', (e) => {
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      if (!files.length) return;
      const handled = routeFiles(files);
      e.preventDefault();
      if (handled) e.stopPropagation();
    }, true);
    void ctx;
  }

  bind();
  return { sync };
}
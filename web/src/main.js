// Composition root: create the app, wire the scene and UI adapters, expose the debug API.
// The viewer is model-free: it boots with the welcome overlay and loads a .blob / project file
// on demand (file input, drag-drop, server form or window.__asm.loadBundle).
import { createApp } from './app/app.js';
import { createScene } from './scene/renderer.js';
import { createUI } from './ui/refresh.js';
import { initLayout } from './ui/layout.js';
import { $ } from './ui/dom.js';
import { initServerImport, forgetBlob } from './ui/server-import.js';

function hideFatal() {
  const f = $('#fatal');
  if (!f) return;
  f.hidden = true;
  f.classList.remove('info');
}

function showFatal(err) {
  console.error(err);
  const f = $('#fatal');
  if (!f) return;
  const msg = err && err.message ? err.message : String(err);
  f.hidden = false;
  f.classList.remove('info');
  if (/webgl/i.test(msg)) {
    f.innerHTML = '<b>浏览器没有可用的 WebGL2，三维视图无法启动。</b><br>Firefox 的 WebGL 依赖 GPU 进程：启动时退回 X11、或 GPU 进程中途退出，都会让 WebGL 不可用。<br>请重启 Firefox 后重试；也可在 <code>about:support</code> 的“图形”里确认 WebGL 驱动，或改用 Chrome / Edge / Chromium 打开本文件。';
  } else {
    f.textContent = '加载失败：' + msg;
  }
}

const app = createApp();
let sceneController = null;

const ctx = {
  async loadModel(input) {
    try {
      const model = await app.actions.loadBundle(input);
      hideFatal();
      return model;
    } catch (err) {
      showFatal(err);
      throw err;
    }
  },
};

// Debug / test API described in docs/REFACTOR_V2.md section 5 and REFACTOR_V2_ROUND2.md section 1.2.
const api = {
  loadBundle: (input) => ctx.loadModel(input),
  ensureFragments: () => app.ensureFragments(),
  buildHalf: (side, opts) => app.buildHalf(side, opts),
  halfFragments: (side) => app.fragments(side),
  standPlan: () => app.standPlan(),
  dowelPlan: () => app.dowelPlan(),
  dowelInfo: () => app.dowelInfo(),
  dowelMatrix: () => app.dowelMatrix(),
  exportData: (id) => app.exportData(id),
  splitPlane: () => app.getSplitPlane(),
  selectLigand: (k) => app.actions.selectLigand(k),
  refresh: () => app.refresh(),
};
Object.defineProperties(api, {
  ready: { get: () => app.ready, enumerable: true },
  app: { get: () => app, enumerable: true },
  state: { get: () => app.state, enumerable: true },
  actions: { get: () => app.actions, enumerable: true },
  model: { get: () => app.model, enumerable: true },
  runtime: { get: () => app.runtime, enumerable: true },
  derived: { get: () => app.derived, enumerable: true },
  store: { get: () => app.store, enumerable: true },
  scene: { get: () => sceneController, enumerable: true },
});
window.__asm = api;

async function boot() {
  initLayout();
  const scene = createScene($('#gl'), app);
  sceneController = scene;
  const ui = createUI(app, scene, ctx);

  app.subscribe((state, changed, derived) => {
    if (changed.includes('model')) forgetBlob();
    scene.sync(app, state, derived, changed);
    ui.refresh(state, derived, changed);
  });

  scene.sync(app, app.state, app.derived, ['all']);
  ui.refresh(app.state, app.derived, ['all']);
  scene.start();
  scene.resize();

  const initServer = () => {
    if (!window.__ASM_SERVER__) return;
    try { initServerImport(app, ctx); } catch (err) { showFatal(err); }
  };
  initServer();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initServer, { once: true });
  }
}

boot().catch(showFatal);

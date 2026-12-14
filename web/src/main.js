// Entry point: initialise the app once, wire the presentation hooks, then load the embedded model.
import { META, SDFR, SDFL, REC, LIGS, camera, raycaster, controls, hooks, hasModel } from './core/ctx.js';
import { S, stats } from './core/state.js';
import { V3 } from './core/util.js';
import { splitN, splitD } from './core/split.js';
import { solveFit } from './core/fit.js';
import { addMagnet, addPlanePair } from './core/magnets.js';
import { march, visibleRec } from './core/picking.js';
import { buildHalf } from './core/clip.js';
import { standPlan } from './core/stand.js';
import { postPlan, postInfo, postBaseTris, postHalfSdfTris } from './core/post.js';
import { halfFragments } from './core/fragments.js';
import { initScene, resize, startRenderLoop, renderIfNeeded } from './scene/renderer.js';
import { buildBed } from './scene/bed.js';
import { buildGizmo } from './scene/gizmo.js';
import { initMagAssets } from './scene/magnets.js';
import { $, flash } from './ui/dom.js';
import { initUI } from './ui/events.js';
import { refresh, selectLigand } from './ui/refresh.js';
import { syncNames } from './ui/panels.js';
import { setPick, syncPickUi } from './ui/picking.js';
import { loadBundle } from './ui/loader.js';
import { markImportsDirty } from './ui/imports.js';
import { initServerImport } from './ui/server-import.js';
import { initLayout } from './ui/layout.js';

// Presentation callbacks the core modules call instead of touching the DOM themselves.
hooks.refresh = refresh;
hooks.syncNames = syncNames;
hooks.syncPickUi = syncPickUi;
hooks.sessionReset = markImportsDirty;

// window.__asm: debug / test hook described in ARCHITECTURE.md.
const api = {
  S, stats, REC,
  splitN, splitD, refresh, addPlanePair, addMagnet, setPick, solveFit, selectLigand,
  march, visibleRec, buildHalf, halfFragments, standPlan, postPlan, postInfo, postBaseTris, postHalfSdfTris, V3, loadBundle,
};
Object.defineProperties(api, {
  LIG: { get: () => LIGS[0], enumerable: true },          // the first ligand; LIGS holds all of them
  LIGS: { get: () => LIGS, enumerable: true },
  META: { get: () => META, enumerable: true },
  SDFR: { get: () => SDFR, enumerable: true },
  SDFL: { get: () => SDFL, enumerable: true },
  camera: { get: () => camera, enumerable: true },
  raycaster: { get: () => raycaster, enumerable: true },
  ready: { get: () => hasModel(), enumerable: true },
});
window.__asm = api;

function showFatal(err) {
  console.error(err);
  const f = $('#fatal'), msg = err && err.message ? err.message : String(err);
  f.hidden = false;
  if (/webgl/i.test(msg)) {
    f.innerHTML = '<b>浏览器没有可用的 WebGL2，三维视图无法启动。</b><br>Firefox 的 WebGL 依赖 GPU 进程：启动时退回 X11、或 GPU 进程中途退出，都会让 WebGL 不可用。<br>请重启 Firefox 后重试；也可在 <code>about:support</code> 的“图形”里确认 WebGL 驱动，或改用 Chrome / Edge / Chromium 打开本文件。';
  } else {
    f.textContent = '加载失败：' + msg;
  }
}

function showEmpty() {
  const f = $('#fatal');
  f.hidden = false;
  f.classList.add('info');
  f.innerHTML = '<b>没有嵌入模型数据</b>三维视图需要模型数据才能显示。请用左侧的“导入模型数据 (.blob)”按钮，或把 asmfit 生成的 .blob 文件拖进页面。';
  flash('没有嵌入模型数据：请导入 .blob 模型文件');
}

function tick() {
  controls.update();
  renderIfNeeded();
}

async function boot() {
  initLayout();
  initScene($('#gl'));
  initMagAssets();
  buildBed();
  buildGizmo();
  initUI();
  // Server mode: the flag script is injected just before </body>, i.e. after this bundle has run.
  // Check once now (flag present early) and again when parsing finishes (flag added later).
  if (window.__ASM_SERVER__) initServerImport();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { if (window.__ASM_SERVER__) initServerImport(); }, { once: true });
  }
  resize();
  startRenderLoop(tick);
  const script = $('#asm-data');
  const data = script ? script.textContent : '';
  if (!data.trim()) { showEmpty(); return; }
  try {
    await loadBundle(data);
  } catch (err) {
    showFatal(err);
  }
}

boot().catch(showFatal);
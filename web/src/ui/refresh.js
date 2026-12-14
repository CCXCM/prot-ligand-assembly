// UI composition root: builds every panel controller and defines the refresh pass that runs after
// each app derivation (store updates and app.refresh()).
import { $, setText, fitState } from './dom.js';
import { num, sgn } from '../domain/units.js';
import { createPartsPanel } from './parts-panel.js';
import { createImportPanel } from './import-panel.js';
import { createFitPanel } from './fit-panel.js';
import { createSplitPanel } from './split-panel.js';
import { createConnectorsPanel } from './connectors-panel.js';
import { createStandPanel } from './stand-panel.js';
import { createOutputPanel } from './output-panel.js';
import { createProjectIO } from './project-io.js';
import { createPickingPanel } from './picking.js';
import { createScreenshot } from './screenshot.js';
import { createEvents } from './events.js';
import { createManipulator } from './manipulator.js';

export function createUI(app, scene, ctx) {
  const importPanel = createImportPanel(app, ctx);
  const parts = createPartsPanel(app);
  const fit = createFitPanel(app);
  const split = createSplitPanel(app, scene);
  const connectors = createConnectorsPanel(app, scene);
  const stand = createStandPanel(app, scene);
  const output = createOutputPanel(app);
  const projectIO = createProjectIO(app, ctx);
  const picking = createPickingPanel(app, scene);
  const manipulator = createManipulator(app, scene);
  createScreenshot(app, scene);
  const events = createEvents(app, scene, ctx, {
    importFiles: importPanel.importFiles,
    loadConfigFile: projectIO.loadConfigFile,
    loadBlobFile: importPanel.loadBlobFile,
  });

  function syncWelcome(state, runtime) {
    const welcome = $('#welcome');
    if (welcome) welcome.hidden = !!runtime;
    if (window.__ASM_SERVER__) {
      const btn = $('#b-welcome-import');
      if (btn) btn.hidden = true;
      const hint = $('#welcome-server-hint');
      if (hint) hint.hidden = false;
    }
  }

  function syncHeader(state, runtime) {
    if (!runtime) {
      document.title = '装配检具 — 3D 打印前预览';
      $('#brand-sub').textContent = '装配检具 · 打印前预览';
      return;
    }
    const recName = runtime.receptor && runtime.receptor.name != null && runtime.receptor.name !== ''
      ? String(runtime.receptor.name) : '受体';
    const names = runtime.ligands.map((L) => String(L.meta && L.meta.name != null && L.meta.name !== '' ? L.meta.name : '配体'));
    const short = names.length > 2 ? names.slice(0, 2).join('、') + ' 等 ' + names.length + ' 个' : names.join('、');
    document.title = recName + ' · ' + short + ' 装配检具 — 3D 打印前预览';
    $('#brand-sub').textContent = names.length > 1
      ? recName + ' · ' + short + ' · 打印前预览'
      : recName + ' 受体 · ' + short + ' 配体 · 打印前预览';
  }

  function syncStatus(state, derived, runtime) {
    if (!runtime) {
      setText('st-scale', '—');
      setText('st-size', '—');
      setText('st-clear', '—');
      setText('st-mag', '—');
      $('#st-clear-cell').dataset.s = '';
      $('#st-mag-cell').dataset.s = '';
      $('#hud-scale').textContent = '1 Å = — mm';
      return;
    }
    const fitCfg = state.project.fit, scale = fitCfg.scale, rec = runtime.receptor;
    const rd = [rec.hi.x - rec.lo.x, rec.hi.y - rec.lo.y, rec.hi.z - rec.lo.z].map((x) => x * scale);
    const dfit = derived.fit;
    const wc = dfit.minClear, sFit = fitState(wc, fitCfg.target);
    const mags = state.project.connectors.magnets;
    const dm = derived.magnets || [];
    const bad = dm.filter((m) => m.status === 'bad').length;
    const warn = dm.filter((m) => m.status === 'warn').length;
    const sMag = !mags.length ? 'idle' : bad ? 'bad' : warn ? 'warn' : 'ok';
    setText('st-scale', '1 Å = ' + num(scale, 2) + ' mm');
    setText('st-size', rd.map((x) => num(x, 1)).join(' × ') + ' mm');
    setText('st-clear', sgn(wc, 2) + ' mm');
    $('#st-clear-cell').dataset.s = sFit;
    setText('st-mag', !mags.length ? '未放置' : mags.length + ' 个 · ' + (bad ? bad + ' 不合格' : warn ? warn + ' 偏薄' : '达标'));
    $('#st-mag-cell').dataset.s = sMag;
    $('#hud-scale').textContent = '1 Å = ' + num(scale, 2) + ' mm · 床面网格 10 mm';
  }

  function refresh(state, derived, changed) {
    const runtime = app.runtime;
    syncWelcome(state, runtime);
    syncHeader(state, runtime);
    importPanel.sync(state, derived, runtime);
    parts.sync(state, derived, runtime);
    fit.sync(state, derived, runtime);
    split.sync(state, derived, runtime);
    connectors.sync(state, derived, runtime);
    stand.sync(state, derived, runtime);
    output.sync(state, derived, runtime);
    picking.sync(state);
    manipulator.sync(state, runtime);
    events.sync(state);
    syncStatus(state, derived, runtime);
    void changed;
  }

  return { refresh };
}
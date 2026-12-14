// Project document v2 export/import (left panel) and JSON config parsing for drag-and-drop.
import { $, flash, download } from './dom.js';
import { num } from '../domain/units.js';

export function createProjectIO(app) {
  async function loadConfigFile(file) {
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch {
      flash('导入工程失败：文件不是有效的 JSON');
      return false;
    }
    try {
      app.actions.applyProjectDocument(data);
    } catch (err) {
      flash('导入工程失败：' + (err && err.message ? err.message : String(err)));
      return false;
    }
    const p = app.state.project;
    flash('已导入工程：1 Å = ' + num(p.fit.scale, 2) + ' mm，磁铁 ' + p.connectors.magnets.length + ' 个' +
      (p.split.enabled ? '，已启用拆分' : '') +
      (p.stand.enabled ? '，已启用展示支架' : '') +
      (p.connectors.dowel.enabled ? '，已启用立柱底座' : ''));
    return true;
  }

  function exportConfig() {
    if (!app.ready) { flash('还没有载入模型'); return; }
    try {
      const out = app.actions.exportProject();
      download(out.blob, out.filename);
      flash('已导出工程 ' + out.filename);
    } catch (err) {
      flash('导出工程失败：' + (err && err.message ? err.message : String(err)));
    }
  }

  function bind() {
    $('#b-config').addEventListener('click', exportConfig);
    $('#b-config-in').addEventListener('click', () => $('#f-config').click());
    $('#f-config').addEventListener('change', (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) loadConfigFile(file);
    });
  }

  bind();
  return { loadConfigFile };
}

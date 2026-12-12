// Configuration file export / import (the JSON itself is built and restored in core/config.js).
import { $, download, flash } from './dom.js';
import { num } from '../core/util.js';
import { S } from '../core/state.js';
import { META } from '../core/ctx.js';
import { applyConfigData, buildConfig } from '../core/config.js';
import { applyPrinter } from './panels.js';
import { refresh } from './refresh.js';

export function exportConfig() {
  if (!META) { flash('还没有载入模型'); return; }
  download(new Blob([JSON.stringify(buildConfig(), null, 2)], { type: 'application/json' }), 'asm-config.json');
}

// restore everything that exportConfig() writes
export function applyConfig(cfg) {
  const out = applyConfigData(cfg);
  if (out.printer) applyPrinter(out.printer.key, out.printer.bed);
  if (out.nozzle !== null) $('#s-nozzle').value = String(out.nozzle);
  refresh();
}

export async function loadConfigFile(file) {
  try {
    applyConfig(JSON.parse(await file.text()));
    flash('已导入配置：1 Å = ' + num(S.scale, 2) + ' mm，磁铁 ' + S.magnets.length + ' 个' + (S.split.on ? '，已启用拆分' : ''));
  } catch (err) {
    console.warn(err);
    flash('导入配置失败：' + (err && err.message ? err.message : err));
  }
}
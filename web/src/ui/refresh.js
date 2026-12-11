// Recompute everything from S and push it into the scene and the panels.
import { META, requestRender } from '../core/ctx.js';
import { updateFit } from '../core/fit.js';
import { pathCheck } from '../core/split.js';
import { checkMagnets } from '../core/magnets.js';
import { applySplit, syncMaterials } from '../scene/parts.js';
import { syncUI, syncReadouts, syncPrint, renderMagnets } from './panels.js';
import { renderImports } from './imports.js';
import { syncFragments } from './fragments.js';

export function refresh() {
  if (!META) { renderImports(); requestRender(); return; }
  updateFit();
  syncMaterials();
  applySplit();
  pathCheck();
  checkMagnets();
  syncUI();
  syncReadouts();
  syncPrint();
  syncFragments();
  renderMagnets();
  renderImports();
  requestRender();
}
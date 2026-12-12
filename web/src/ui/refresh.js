// Recompute everything from S and push it into the scene and the panels.
import { META, LIG, requestRender, setSelected } from '../core/ctx.js';
import { S, stats } from '../core/state.js';
import { updateFit } from '../core/fit.js';
import { splitN, splitD, volumeFraction } from '../core/split.js';
import { checkMagnets } from '../core/magnets.js';
import { applySplit, syncMaterials } from '../scene/parts.js';
import { updateStandPreview } from '../scene/stand.js';
import { syncUI, syncReadouts, syncPrint, renderMagnets } from './panels.js';
import { renderImports } from './imports.js';
import { syncFragments } from './fragments.js';

// The fit and pose sliders, the split plane and the magnet list follow the selected ligand.
export function selectLigand(k) {
  if (!S.ligands[k] || k === S.sel) return;
  // keep the plane, and the magnets on it, where they are: the point its offset is measured from stays at
  // the centre of the ligand that was selected until now
  if (!S.split.anchor) S.split.anchor = LIG.c.toArray();
  S.sel = k;
  setSelected(k);
  refresh();
}

export function refresh() {
  if (!META) { updateStandPreview(); renderImports(); requestRender(); return; }
  updateFit();
  syncMaterials();
  applySplit();
  updateStandPreview();
  stats.fracA = S.split.on ? volumeFraction(splitN(), splitD()) : 0.5;
  checkMagnets();
  syncUI();
  syncReadouts();
  syncPrint();
  syncFragments();
  renderMagnets();
  renderImports();
  requestRender();
}
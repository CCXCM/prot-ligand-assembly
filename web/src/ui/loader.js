// Thin wrapper around core/model.js: also clears the "no model" overlay.
import { $ } from './dom.js';
import { loadBundle as loadModel } from '../core/model.js';

export async function loadBundle(input) {
  const meta = await loadModel(input);
  const fatal = $('#fatal');
  if (fatal) { fatal.hidden = true; fatal.classList.remove('info'); }
  return meta;
}
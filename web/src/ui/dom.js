// DOM helpers shared by every panel: lookups, flashing status messages, range/readout formatting,
// verdict cards and file downloads.
import { num } from '../domain/units.js';

export const $ = (s, r) => (r || document).querySelector(s);
export const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

let flashTimer = 0;
export function flash(msg) {
  const el = $('#st-msg');
  if (!el) return;
  el.textContent = msg;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { el.textContent = ''; }, 4500);
}

export function setRange(id, value, text) {
  const el = $('#' + id);
  if (el) {
    el.value = value;
    const min = parseFloat(el.min), max = parseFloat(el.max);
    const pct = Number.isFinite(min) && Number.isFinite(max) && max > min
      ? Math.min(100, Math.max(0, (value - min) / (max - min) * 100))
      : 0;
    el.style.setProperty('--fill', pct.toFixed(1) + '%');
  }
  const outId = id.replace(/^r-/, 'o-');
  const out = $('#' + outId);
  if (out) out.textContent = text;
}

export function setText(id, text, s) {
  const el = $('#' + id);
  if (!el) return;
  el.textContent = text;
  if (s !== undefined) el.dataset.s = s;
}

export function verdict(id, s, text) {
  const el = $('#' + id);
  if (!el) return;
  el.dataset.s = s;
  const v = el.querySelector('.v');
  if (v) v.textContent = text;
}

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fmm = (x) => (isFinite(x) ? num(x, 2) + ' mm' : '—');
export const dim3 = (d) => d.map((x) => num(x, 1)).join(' × ');

export const FIT_TEXT = { bad: '有干涉', warn: '间隙不足', ok: '可装配' };
export const fitState = (mc, tgt) => (mc < -0.005 ? 'bad' : mc < tgt - 0.005 ? 'warn' : 'ok');
export const wallState = (x, nozzle) => (x < nozzle ? 'bad' : x < 3 * nozzle ? 'warn' : 'ok');

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}

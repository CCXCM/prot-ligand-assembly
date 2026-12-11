// DOM helpers: lookups, flash messages, read-out formatting and downloads.
import { num } from '../core/util.js';

export const $ = (s, r) => (r || document).querySelector(s);
export const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

let flashTimer = 0;
export function flash(msg) {
  const el = $('#st-msg');
  el.textContent = msg;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { el.textContent = ''; }, 4500);
}
export function setRange(id, value, text) {
  const el = $('#' + id), out = $('#' + id.replace(/^r-/, 'o-'));
  if (el) {
    el.value = value;
    el.style.setProperty('--fill', ((value - el.min) / (el.max - el.min) * 100).toFixed(1) + '%');
  }
  if (out) out.textContent = text;
}
export function setText(id, text, s) {
  const el = $('#' + id);
  el.textContent = text;
  if (s !== undefined) el.dataset.s = s;
}
export function verdict(id, s, text) {
  const el = $('#' + id);
  el.dataset.s = s;
  el.querySelector('.v').textContent = text;
}
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fmm = (x) => (isFinite(x) ? num(x, 2) + ' mm' : '—');
export const dim3 = (d) => d.map((x) => num(x, 1)).join(' × ');

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}

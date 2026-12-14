import * as THREE from 'three';

// Small numeric and vector helpers shared by every domain module. DOM-free by construction.
export const DEG = Math.PI / 180;
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
// Fixed-precision decimal string, with negative zero normalised to 0.
export const num = (x, nd) => { const v = Math.round(x * Math.pow(10, nd)) / Math.pow(10, nd); return (Object.is(v, -0) ? 0 : v).toFixed(nd); };
export const sgn = (x, nd) => (x < -0.5 * Math.pow(10, -nd) ? '−' : '+') + num(Math.abs(x), nd);
export const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
export const AX = { X: V3(1, 0, 0), Y: V3(0, 1, 0), Z: V3(0, 0, 1) };
// File-name fragment for a model name: lower-case, everything outside [a-z0-9] becomes '-'.
export const slug = (name) => String(name == null ? '' : name).toLowerCase().replace(/[^a-z0-9]/g, '-');

// Unit conversions. The project fit scale (mm per angstrom) is always passed explicitly.
/** @param {number} a angstrom  @param {number} scale mm per angstrom */
export const mm = (a, scale) => a * scale;
/** @param {number} m millimetres @param {number} scale mm per angstrom */
export const aa = (m, scale) => m / scale;

// Accept both THREE.Vector3-like objects and [x,y,z] arrays where APIs take a point/vector.
export function toVector3(v) {
  if (v && typeof v.x === 'number') return new THREE.Vector3(v.x, v.y, v.z);
  if (Array.isArray(v)) return new THREE.Vector3(v[0] || 0, v[1] || 0, v[2] || 0);
  return new THREE.Vector3(0, 0, 0);
}
export function toArray3(v) {
  if (Array.isArray(v)) return [Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0];
  if (v && typeof v.x === 'number') return [v.x, v.y, v.z];
  return [0, 0, 0];
}
export function normalizeArray3(v) {
  const a = toArray3(v);
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : a;
}

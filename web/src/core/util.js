import * as THREE from 'three';
import { S } from './state.js';

// Small numeric and vector helpers shared by every module. This file must stay DOM-free.
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const num = (x, nd) => { const v = Math.round(x * Math.pow(10, nd)) / Math.pow(10, nd); return (Object.is(v, -0) ? 0 : v).toFixed(nd); };
export const sgn = (x, nd) => (x < -0.5 * Math.pow(10, -nd) ? '−' : '+') + num(Math.abs(x), nd);
export const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
export const AX = { X: V3(1, 0, 0), Y: V3(0, 1, 0), Z: V3(0, 0, 1) };
export const DEG = Math.PI / 180;
// File-name fragment for a model name: lower-case, everything outside [a-z0-9] becomes '-'.
export const slug = (name) => String(name == null ? '' : name).toLowerCase().replace(/[^a-z0-9]/g, '-');
export const mm = (a) => a * S.scale;      // angstrom -> mm
export const aa = (m) => m / S.scale;      // mm -> angstrom
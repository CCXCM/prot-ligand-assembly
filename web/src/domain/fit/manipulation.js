import * as THREE from 'three';
import { DEG } from '../units.js';

// Gizmo manipulation helpers for ligand poses (mm / degrees).
// Pose convention matches domain/fit/fit.js updatePose: Euler XYZ degrees -> quaternion/R matrix about
// the ligand pivot, translation T fixed in mm (model/angstrom conversion happens in fit).

/** Default pointer drag steps per gizmo mode: fine movement/drag (Shift switches to coarse). */
export const GIZMO_STEPS = { translate: { fine: 0.1, coarse: 1.0 }, rotate: { fine: 1, coarse: 15 } };

const vec3 = (axis) => (axis && typeof axis.x === 'number' ? axis : new THREE.Vector3(axis[0] || 0, axis[1] || 0, axis[2] || 0));
// Round away floating-point noise (~1e-12 deg) and normalise -0 so axis-aligned rotations read cleanly.
const cleanDeg = (rad) => { const d = Math.round((rad / DEG) * 1e12) / 1e12; return Object.is(d, -0) ? 0 : d; };

/**
 * Translate a pose by deltaMm along a unit world axis; returns a new pose (inputs untouched).
 * @param {{t:number[], r:number[]}} pose
 * @param {THREE.Vector3} axis unit vector in model/world coordinates
 * @param {number} deltaMm millimetres
 * @returns {{t:number[], r:number[]}}
 */
export function translatePose(pose, axis, deltaMm) {
  const a = vec3(axis);
  const t = pose && Array.isArray(pose.t) ? pose.t : [0, 0, 0];
  const r = pose && Array.isArray(pose.r) ? pose.r : [0, 0, 0];
  return {
    t: [t[0] + a.x * deltaMm, t[1] + a.y * deltaMm, t[2] + a.z * deltaMm],
    r: r.slice(),
  };
}

/**
 * Rotate a pose by angleDeg around a world-space unit axis about the ligand pivot.
 * The orientation is pre-multiplied in world space (new R = Q(axis, angleDeg) * R0) while the
 * translation T stays fixed; the resulting rotation matrix is converted back to Euler XYZ degrees.
 * @param {{t:number[], r:number[]}} pose
 * @param {THREE.Vector3} axis unit vector in model/world coordinates
 * @param {number} angleDeg degrees
 * @returns {{t:number[], r:number[]}}
 */
export function rotatePose(pose, axis, angleDeg) {
  const t = pose && Array.isArray(pose.t) ? pose.t.slice() : [0, 0, 0];
  const r = pose && Array.isArray(pose.r) ? pose.r.slice() : [0, 0, 0];
  if (!angleDeg) return { t, r };
  const a = vec3(axis);
  const r0 = new THREE.Matrix4().makeRotationFromEuler(
    new THREE.Euler(r[0] * DEG, r[1] * DEG, r[2] * DEG, 'XYZ'),
  );
  const q = new THREE.Quaternion().setFromAxisAngle(a, angleDeg * DEG);
  const r1 = new THREE.Matrix4().makeRotationFromQuaternion(q).multiply(r0);
  const e = new THREE.Euler().setFromRotationMatrix(r1, 'XYZ');
  return { t, r: [cleanDeg(e.x), cleanDeg(e.y), cleanDeg(e.z)] };
}

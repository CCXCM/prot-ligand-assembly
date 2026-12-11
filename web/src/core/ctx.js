import * as THREE from 'three';

// Shared mutable context. Everything here is created once and wired by main.js.
export let META = null, SDFR = null, SDFL = null, INS = null;
export let renderer = null, scene = null, camera = null, controls = null, raycaster = null;
export let needsRender = true;
export const REC = {}, LIG = {}, BED = {}, GIZ = {}, MAG = {};
export const planeA = new THREE.Plane(), planeB = new THREE.Plane();
export const C = {
  rec: new THREE.Color('#e9e3d6'), lig: new THREE.Color('#2ed1c2'),
  bad: new THREE.Color('#ff4d42'), warn: new THREE.Color('#ffb224'),
};

// Presentation callbacks registered by main.js, so core logic never touches the DOM.
export const hooks = {
  refresh() {},
  syncNames() {},
  syncPickUi() {},
  sessionReset() {},
};

export function setModelCtx(meta, sdfr, sdfl, ins) { META = meta; SDFR = sdfr; SDFL = sdfl; INS = ins; }
export function setSceneCtx(r, s, cam, ctl, ray) { renderer = r; scene = s; camera = cam; controls = ctl; raycaster = ray; }
export function requestRender() { needsRender = true; }
export function rendered() { needsRender = false; }
export const hasModel = () => META !== null;
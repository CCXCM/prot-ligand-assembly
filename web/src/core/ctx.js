import * as THREE from 'three';

// Shared mutable context. Everything here is created once and wired by main.js.
export let META = null, SDFR = null, SDFL = null, INS = null;
export let renderer = null, scene = null, camera = null, controls = null, raycaster = null;
export let needsRender = true;
export const REC = {}, BED = {}, GIZ = {}, MAG = {};
export let LIGS = [];      // one object per ligand of the current model
export let LIG = null;     // the selected ligand: what the fit / pose sliders and the split plane refer to
export const planeA = new THREE.Plane(), planeB = new THREE.Plane();
export const C = {
  rec: new THREE.Color('#e9e3d6'),
  bad: new THREE.Color('#ff4d42'), warn: new THREE.Color('#ffb224'),
  // identity colour of each ligand; its clearance ramp runs from bad / warn to this colour
  ligs: ['#2ed1c2', '#7aa2ff', '#c58bff', '#ff9e64', '#9be564', '#f78fb3'].map((c) => new THREE.Color(c)),
};

// Presentation callbacks registered by main.js, so core logic never touches the DOM.
export const hooks = {
  refresh() {},
  syncNames() {},
  syncPickUi() {},
  sessionReset() {},
};

export function setModelCtx(meta, sdfr, ins) { META = meta; SDFR = sdfr; INS = ins; }
export function setLigands(list) { LIGS = list; setSelected(0); }
export function setSelected(k) { LIG = LIGS[k] || LIGS[0] || null; SDFL = LIG ? LIG.sdf : null; }
export function setSceneCtx(r, s, cam, ctl, ray) { renderer = r; scene = s; camera = cam; controls = ctl; raycaster = ray; }
export function requestRender() { needsRender = true; }
export function rendered() { needsRender = false; }
export const hasModel = () => META !== null;
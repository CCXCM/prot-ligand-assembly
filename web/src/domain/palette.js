import * as THREE from 'three';

// Shared display palette for the receptor/ligand clearance colour ramp and ligand tints.
export const COLORS = {
  rec: new THREE.Color('#e9e3d6'),
  bad: new THREE.Color('#ff4d42'),
  warn: new THREE.Color('#ffb224'),
  mono: new THREE.Color('#b8b2a5'),
  ligs: ['#2ed1c2', '#7aa2ff', '#c58bff', '#ff9e64', '#9be564', '#f78fb3'].map((c) => new THREE.Color(c)),
};

// 3D loose-fragment highlight colour (must match CSS variable --frag).
export const FRAGMENT_COLOR = '#ff7a45';

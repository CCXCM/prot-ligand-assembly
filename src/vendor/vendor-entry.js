// Bundle entry: everything the viewer needs from three.js, exposed as a single global `THREE`.
// Rebuild:  npm i three esbuild  &&  npx esbuild vendor-entry.js --bundle --format=iife --minify --outfile=three.bundle.min.js
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { mergeVertices, mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
window.THREE = Object.assign({}, THREE, { OrbitControls, STLLoader, ThreeMFLoader, OBJLoader, mergeVertices, mergeGeometries });

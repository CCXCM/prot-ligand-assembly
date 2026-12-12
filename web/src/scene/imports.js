import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

// ------------------------------------------------------------------ imported parts
// Parse an STL / 3MF / OBJ file into a scene object, with the colour, dimensions and volume the UI needs.
export async function loadImport(file, index) {
  const buf = await file.arrayBuffer(), ext = file.name.split('.').pop().toLowerCase();
  let obj;
  if (ext === 'stl') {
    let g = new STLLoader().parse(buf);
    g.deleteAttribute('normal');
    g = mergeVertices(g, 1e-4);
    g.computeVertexNormals();
    obj = new THREE.Mesh(g, null);
  } else if (ext === '3mf') {
    obj = new ThreeMFLoader().parse(buf);
  } else if (ext === 'obj') {
    obj = new OBJLoader().parse(new TextDecoder().decode(buf));
  } else {
    throw new Error('不支持的格式');
  }
  const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL((index * 0.37) % 1, 0.55, 0.62), roughness: 0.55, metalness: 0.05 });
  let vol = 0;
  obj.traverse((o) => {
    if (!o.isMesh) return;
    o.material = mat;
    const p = o.geometry.attributes.position, ix = o.geometry.index, tri = ix ? ix.count : p.count;
    for (let i = 0; i < tri; i += 3) {
      const a = ix ? ix.getX(i) : i, b = ix ? ix.getX(i + 1) : i + 1, c = ix ? ix.getX(i + 2) : i + 2;
      const ax = p.getX(a), ay = p.getY(a), az = p.getZ(a), bx = p.getX(b), by = p.getY(b), bz = p.getZ(b), cx = p.getX(c), cy = p.getY(c), cz = p.getZ(c);
      vol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
    }
  });
  obj.updateMatrixWorld(true);
  const dims = new THREE.Box3().setFromObject(obj).getSize(new THREE.Vector3()).toArray();
  return { obj, dims, volume: Math.abs(vol) };
}
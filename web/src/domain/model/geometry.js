import * as THREE from 'three';

// Dequantise uint16 vertex positions over the part bbox and build an indexed BufferGeometry.
export function geometryFrom(q, bbox, idx) {
  const n = q.length / 3, pos = new Float32Array(n * 3);
  for (let a = 0; a < 3; a++) {
    const lo = bbox[0][a], sc = (bbox[1][a] - bbox[0][a]) / 65535;
    for (let i = 0; i < n; i++) pos[i * 3 + a] = lo + q[i * 3 + a] * sc;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  return g;
}

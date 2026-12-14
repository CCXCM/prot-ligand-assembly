// binary STL from a flat triangle list (9 numbers per triangle, model units), written in millimetres
export function encodeSTL(tris, k) {
  const nTri = tris.length / 9, buf = new ArrayBuffer(84 + nTri * 50), dv = new DataView(buf);
  dv.setUint32(80, nTri, true);
  let o = 84;
  for (let t = 0; t < nTri; t++) {
    const b = t * 9;
    const ax = tris[b] * k, ay = tris[b + 1] * k, az = tris[b + 2] * k, bx = tris[b + 3] * k, by = tris[b + 4] * k, bz = tris[b + 5] * k, cx = tris[b + 6] * k, cy = tris[b + 7] * k, cz = tris[b + 8] * k;
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    dv.setFloat32(o, nx, true); dv.setFloat32(o + 4, ny, true); dv.setFloat32(o + 8, nz, true);
    dv.setFloat32(o + 12, ax, true); dv.setFloat32(o + 16, ay, true); dv.setFloat32(o + 20, az, true);
    dv.setFloat32(o + 24, bx, true); dv.setFloat32(o + 28, by, true); dv.setFloat32(o + 32, bz, true);
    dv.setFloat32(o + 36, cx, true); dv.setFloat32(o + 40, cy, true); dv.setFloat32(o + 44, cz, true);
    dv.setUint16(o + 48, 0, true);
    o += 50;
  }
  return new Uint8Array(buf);
}

export function writeSTL(tris, k) {
  return new Blob([encodeSTL(tris, k)], { type: 'model/stl' });
}

export function trianglesFromGeometry(geo) {
  const p = geo.attributes.position.array, idx = geo.index.array, nTri = idx.length / 3;
  const tris = new Float64Array(nTri * 9);
  for (let t = 0; t < nTri; t++) for (let c = 0; c < 3; c++) {
    const v = idx[3 * t + c] * 3, o = t * 9 + c * 3;
    tris[o] = p[v]; tris[o + 1] = p[v + 1]; tris[o + 2] = p[v + 2];
  }
  return tris;
}

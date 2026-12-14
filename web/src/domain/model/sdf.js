// Signed distance field sampled on a regular grid (int8, sqrt-companded).
export class SDF {
  constructor(view, info) {
    this.o = info.origin; this.h = info.h; this.R = info.range;
    this.nx = info.dims[0]; this.ny = info.dims[1]; this.nz = info.dims[2];
    this.strideX = this.ny * this.nz;      // C-order index = (i*ny + j)*nz + k
    this.v = view;
    this.lut = new Float32Array(256);
    for (let i = 0; i < 256; i++) { const q = (i - 128) / 127; this.lut[i] = Math.sign(q) * q * q * this.R; }
  }

  at(x, y, z) {
    const gx = (x - this.o[0]) / this.h, gy = (y - this.o[1]) / this.h, gz = (z - this.o[2]) / this.h;
    if (gx < 0 || gy < 0 || gz < 0 || gx >= this.nx - 1 || gy >= this.ny - 1 || gz >= this.nz - 1) return this.R;
    const i = gx | 0, j = gy | 0, k = gz | 0;
    const fx = gx - i, fy = gy - j, fz = gz - k;
    const b = i * this.strideX + j * this.nz + k, b1 = b + this.strideX, nz = this.nz;
    const v = this.v, L = this.lut;
    const x00 = L[v[b] + 128] + (L[v[b1] + 128] - L[v[b] + 128]) * fx;
    const x01 = L[v[b + 1] + 128] + (L[v[b1 + 1] + 128] - L[v[b + 1] + 128]) * fx;
    const x10 = L[v[b + nz] + 128] + (L[v[b1 + nz] + 128] - L[v[b + nz] + 128]) * fx;
    const x11 = L[v[b + nz + 1] + 128] + (L[v[b1 + nz + 1] + 128] - L[v[b + nz + 1] + 128]) * fx;
    const y0 = x00 + (x10 - x00) * fy, y1 = x01 + (x11 - x01) * fy;
    return y0 + (y1 - y0) * fz;
  }

  grad(x, y, z, out) {
    const e = this.h * 0.5;
    out.set(this.at(x + e, y, z) - this.at(x - e, y, z), this.at(x, y + e, z) - this.at(x, y - e, z), this.at(x, y, z + e) - this.at(x, y, z - e));
    const l = out.length() || 1;
    return out.multiplyScalar(1 / l);
  }
}

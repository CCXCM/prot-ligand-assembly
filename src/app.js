/* 6W63 · X77 assembly viewer — app logic. Plain script on top of the global THREE bundle. */
(function () {
  'use strict';
  const T = window.THREE;

  // ------------------------------------------------------------------ helpers
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const num = (x, nd) => { const v = Math.round(x * Math.pow(10, nd)) / Math.pow(10, nd); return (Object.is(v, -0) ? 0 : v).toFixed(nd); };
  const sgn = (x, nd) => (x < -0.5 * Math.pow(10, -nd) ? '−' : '+') + num(Math.abs(x), nd);
  const V3 = (x, y, z) => new T.Vector3(x, y, z);
  const AX = { X: V3(1, 0, 0), Y: V3(0, 1, 0), Z: V3(0, 0, 1) };
  const DEG = Math.PI / 180;

  // ------------------------------------------------------------------ state
  const PRINTERS = {
    a1mini: ['A1 mini', 180, 180, 180],
    a1: ['A1 / P1S / X1C', 256, 256, 256],
    ender3: ['Ender-3 系列', 220, 220, 250],
    k1: ['Creality K1', 220, 220, 250],
    mk4: ['Prusa MK4', 250, 210, 220],
    custom: ['自定义', 200, 200, 200],
  };
  const S = {
    scale: 1.0,            // mm per angstrom
    target: 0.2,           // wanted clearance, mm
    ligScale: 1.0, ligOffset: 0, pocketOffset: 0,   // fit adjustments (mm for offsets)
    recOpacity: 0.38, ligOpacity: 1, stick: 0.8,
    showRec: true, showLig: true, showSkel: false, showCav: false, showMag: true,
    showColor: true, showBed: true, showAxes: true, wire: false,
    pose: { t: [0, 0, 0], r: [0, 0, 0] },   // manual ligand rigid transform: mm and degrees (XYZ Euler)
    holeDepth: 2.0, holeGap: 0.15, holes: true, faceDown: true,   // magnet pockets in the exported halves
    split: { on: false, az: 0, el: 0, off: 0, explode: 0, travel: 0, showA: true, showB: true },
    magD: 5, magH: 2, pick: null,
    post: { on: false, dia: 6, depth: 3, gap: 0.15, baseDia: 44, baseThk: 3, pos: { A: null, B: null } },   // detachable post + base
    printer: 'a1mini', nozzle: 0.4, bed: [180, 180, 180],
    magnets: [], nextMag: 1, imports: [], nextImp: 1,
  };
  const mm = (a) => a * S.scale;      // angstrom -> mm
  const aa = (m) => m / S.scale;      // mm -> angstrom

  let META = null, SDFR = null, SDFL = null, INS = null;
  let renderer, scene, camera, controls, raycaster, needsRender = true;
  const REC = {}, LIG = {}, BED = {}, GIZ = {}, MAG = {};
  const planeA = new T.Plane(), planeB = new T.Plane();
  const C = {
    rec: new T.Color('#e9e3d6'), lig: new T.Color('#2ed1c2'),
    bad: new T.Color('#ff4d42'), warn: new T.Color('#ffb224'),
  };
  const stats = { minClear: 0, tight: 0, contact: 0, buried: 0, path: null, bound: 0, fracA: 0.5 };

  // ------------------------------------------------------------------ data bundle
  async function decodeBundle(b64) {
    const bin = atob(b64.trim());
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'));
    const buf = await new Response(stream).arrayBuffer();
    const dv = new DataView(buf);
    const jl = dv.getUint32(4, true);
    const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, jl)));
    const base = 8 + jl;
    const CT = { uint16: Uint16Array, uint32: Uint32Array, int8: Int8Array };
    const sec = {};
    for (const s of meta.sections) {
      const Ctor = CT[s.dtype];
      sec[s.name] = new Ctor(buf, base + s.offset, s.length / Ctor.BYTES_PER_ELEMENT);
    }
    return { meta, sec };
  }

  class SDF {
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

  function geometryFrom(q, bbox, idx) {
    const n = q.length / 3, pos = new Float32Array(n * 3);
    for (let a = 0; a < 3; a++) {
      const lo = bbox[0][a], sc = (bbox[1][a] - bbox[0][a]) / 65535;
      for (let i = 0; i < n; i++) pos[i * 3 + a] = lo + q[i * 3 + a] * sc;
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(pos, 3));
    g.setIndex(new T.BufferAttribute(idx, 1));
    g.computeVertexNormals();
    return g;
  }

  // ------------------------------------------------------------------ scene
  function requestRender() { needsRender = true; }

  function initScene() {
    const canvas = $('#gl');
    renderer = new T.WebGLRenderer({ canvas, antialias: true, stencil: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.localClippingEnabled = true;
    renderer.setClearColor(0x000000, 0);
    scene = new T.Scene();
    camera = new T.PerspectiveCamera(30, 1, 1, 4000);
    camera.up.set(0, 0, 1);
    controls = new T.OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.14;
    controls.addEventListener('change', requestRender);
    const hemi = new T.HemisphereLight(0xffffff, 0x2b3038, 1.05);
    hemi.position.set(0, 0, 1);
    scene.add(hemi);
    const key = new T.DirectionalLight(0xffffff, 1.9);
    key.position.set(-0.5, -0.7, 1).multiplyScalar(400);
    scene.add(key);
    const fill = new T.DirectionalLight(0xbcd0ff, 0.6);
    fill.position.set(0.8, 0.5, -0.2).multiplyScalar(400);
    scene.add(fill);
    raycaster = new T.Raycaster();
    new ResizeObserver(resize).observe($('#stage'));
    renderer.setAnimationLoop(() => { controls.update(); if (needsRender) render(); });
  }

  function resize() {
    const st = $('#stage'), w = st.clientWidth, h = st.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    requestRender();
  }

  function render() {
    needsRender = false;
    renderer.render(scene, camera);
    renderGizmo();
  }

  function viewDir(dir, dist) {
    camera.position.copy(controls.target).addScaledVector(dir.clone().normalize(), dist);
    camera.lookAt(controls.target);
    controls.update();
    requestRender();
  }
  function resetView() {
    controls.target.copy(REC.center);
    viewDir(V3(-0.42, -0.78, 0.46), REC.radius / Math.sin(camera.fov * DEG / 2) * 1.12);
  }

  // ------------------------------------------------------------------ receptor
  function hatchTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 64, 64);
    g.strokeStyle = '#b9b2a4'; g.lineWidth = 7;
    g.beginPath(); g.moveTo(-8, 72); g.lineTo(72, -8); g.stroke();
    g.beginPath(); g.moveTo(-72, 72); g.lineTo(72, -72); g.stroke();
    const t = new T.CanvasTexture(c);
    t.wrapS = t.wrapT = T.RepeatWrapping;
    t.colorSpace = T.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  }

  function stencilMat(plane, side, op) {
    return new T.MeshBasicMaterial({
      side, colorWrite: false, depthWrite: false, depthTest: false, transparent: true,
      clippingPlanes: [plane],
      stencilWrite: true, stencilFunc: T.AlwaysStencilFunc,
      stencilFail: T.KeepStencilOp, stencilZFail: T.KeepStencilOp, stencilZPass: op,
    });
  }

  function buildReceptor(sec) {
    const m = META.receptor;
    const geo = geometryFrom(sec[m.pos], m.bbox, sec[m.idx]);
    REC.geo = geo; REC.n = m.nVerts;
    REC.base = geo.attributes.position.array.slice();
    REC.nrm = geo.attributes.normal.array.slice();
    REC.col = new Float32Array(REC.n * 3);
    geo.setAttribute('color', new T.BufferAttribute(REC.col, 3));
    REC.lo = V3(...m.bbox[0]); REC.hi = V3(...m.bbox[1]);
    REC.center = REC.lo.clone().add(REC.hi).multiplyScalar(0.5);
    REC.radius = REC.hi.clone().sub(REC.lo).length() * 0.5;
    REC.volume = m.volume;
    geo.boundingSphere = new T.Sphere(REC.center.clone(), REC.radius + 6);
    REC.capTex = hatchTexture();
    const capGeo = new T.PlaneGeometry(1, 1);
    const mk = (plane, tint, order) => {
      const main = new T.MeshStandardMaterial({ color: tint, vertexColors: true, roughness: 0.62, metalness: 0.02, side: T.FrontSide, transparent: true, clippingPlanes: [plane] });
      const capMat = new T.MeshStandardMaterial({
        color: tint, map: REC.capTex, roughness: 0.85, metalness: 0, side: T.DoubleSide, transparent: true,
        stencilWrite: true, stencilRef: 0, stencilFunc: T.NotEqualStencilFunc,
        stencilFail: T.ReplaceStencilOp, stencilZFail: T.ReplaceStencilOp, stencilZPass: T.ReplaceStencilOp,
      });
      const half = new T.Mesh(geo, main);
      const back = new T.Mesh(geo, stencilMat(plane, T.BackSide, T.IncrementWrapStencilOp));
      const front = new T.Mesh(geo, stencilMat(plane, T.FrontSide, T.DecrementWrapStencilOp));
      const cap = new T.Mesh(capGeo, capMat);
      cap.onAfterRender = (r) => r.clearStencil();
      for (const o of [half, back, front, cap]) { o.frustumCulled = false; scene.add(o); }
      back.renderOrder = front.renderOrder = order;
      cap.renderOrder = order + 1;
      half.renderOrder = order + 2;
      return { half, back, front, cap, main, capMat };
    };
    REC.A = mk(planeA, 0xffffff, 10);
    REC.B = mk(planeB, 0xdbe6ff, 20);
  }

  function placeCap(cap, n, d) {
    cap.position.copy(REC.center).addScaledVector(n, d - REC.center.dot(n));
    cap.quaternion.setFromUnitVectors(AX.Z, n);
    cap.scale.setScalar(REC.radius * 2.1);
  }

  // ------------------------------------------------------------------ ligand
  function buildLigand(sec) {
    const m = META.ligand;
    const geo = geometryFrom(sec[m.pos], m.bbox, sec[m.idx]);
    LIG.geo = geo; LIG.n = m.nVerts;
    LIG.base = geo.attributes.position.array.slice();
    LIG.nrm = geo.attributes.normal.array.slice();
    LIG.clear = new Float32Array(LIG.n);
    LIG.col = new Float32Array(LIG.n * 3);
    geo.setAttribute('color', new T.BufferAttribute(LIG.col, 3));
    LIG.c = V3(...m.centroid);
    LIG.poseR = [1, 0, 0, 0, 1, 0, 0, 0, 1]; LIG.poseT = [0, 0, 0]; LIG.poseQ = new T.Quaternion();
    LIG.volume = m.volume;
    LIG.mat = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.05 });
    LIG.mesh = new T.Mesh(geo, LIG.mat);
    LIG.mesh.renderOrder = 30;
    scene.add(LIG.mesh);
  }

  function buildSkel() {
    const rStick = aa(S.stick), ext = Math.min(rStick * 0.6, 0.3);
    const parts = [];
    const q = new T.Quaternion(), col = new T.Color();
    for (const p of META.licorice) {
      const g = new T.CylinderGeometry(rStick, rStick, p.h + 2 * ext, 14, 1, false);
      g.applyQuaternion(q.setFromUnitVectors(AX.Y, V3(...p.axis)));
      g.translate(p.c[0], p.c[1], p.c[2]);
      col.setRGB(p.color[0], p.color[1], p.color[2], T.SRGBColorSpace);
      const arr = new Float32Array(g.attributes.position.count * 3);
      for (let i = 0; i < arr.length; i += 3) { arr[i] = col.r; arr[i + 1] = col.g; arr[i + 2] = col.b; }
      g.setAttribute('color', new T.BufferAttribute(arr, 3));
      parts.push(g);
    }
    const geo = T.mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (LIG.skel) { scene.remove(LIG.skel); LIG.skel.geometry.dispose(); }
    LIG.skel = new T.Mesh(geo, new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.05 }));
    scene.add(LIG.skel);
  }

  function buildCavity(sec) {
    const m = META.cavity;
    if (!m) return;
    const geo = geometryFrom(sec[m.pos], m.bbox, sec[m.idx]);
    REC.cav = new T.Mesh(geo, new T.MeshStandardMaterial({ color: 0xc56bff, roughness: 0.5, transparent: true, opacity: 0.8, side: T.DoubleSide, depthWrite: false }));
    REC.cav.renderOrder = 6;
    scene.add(REC.cav);
  }

  // ------------------------------------------------------------------ bed + gizmo
  function bedTexture() {
    const [bx, by] = S.bed, mx = Math.max(bx, by);
    const W = Math.round(1024 * bx / mx), H = Math.round(1024 * by / mx), ppm = W / bx;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.fillStyle = 'rgba(22,26,31,0.72)'; g.fillRect(0, 0, W, H);
    g.lineWidth = 1;
    for (let x = 0; x <= bx; x += 10) { g.strokeStyle = x % 50 === 0 ? 'rgba(255,255,255,0.20)' : 'rgba(255,255,255,0.07)'; g.beginPath(); g.moveTo(x * ppm, 0); g.lineTo(x * ppm, H); g.stroke(); }
    for (let y = 0; y <= by; y += 10) { g.strokeStyle = y % 50 === 0 ? 'rgba(255,255,255,0.20)' : 'rgba(255,255,255,0.07)'; g.beginPath(); g.moveTo(0, y * ppm); g.lineTo(W, y * ppm); g.stroke(); }
    g.strokeStyle = 'rgba(255,178,36,0.85)'; g.lineWidth = 3; g.strokeRect(1.5, 1.5, W - 3, H - 3);
    g.fillStyle = 'rgba(255,178,36,0.75)'; g.font = '600 ' + Math.round(7 * ppm) + 'px monospace'; g.textBaseline = 'bottom';
    g.fillText(bx + ' × ' + by + ' mm', 5 * ppm, H - 4 * ppm);
    const t = new T.CanvasTexture(c);
    t.colorSpace = T.SRGBColorSpace; t.anisotropy = 8;
    return t;
  }

  function buildBed() {
    BED.tex = bedTexture();
    BED.mesh = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({ map: BED.tex, transparent: true, depthWrite: false, side: T.DoubleSide }));
    BED.mesh.renderOrder = 1;
    scene.add(BED.mesh);
  }
  function refreshBed(retex) {
    if (retex) { BED.tex.dispose(); BED.tex = bedTexture(); BED.mesh.material.map = BED.tex; BED.mesh.material.needsUpdate = true; }
    const k = 1 / S.scale;
    BED.mesh.scale.set(S.bed[0] * k, S.bed[1] * k, 1);
    BED.mesh.position.set(REC.center.x, REC.center.y, REC.lo.z - 0.4);
    BED.mesh.visible = S.showBed;
  }

  function letterSprite(ch, color) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    g.font = '700 44px monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = color; g.fillText(ch, 32, 35);
    const t = new T.CanvasTexture(c);
    t.colorSpace = T.SRGBColorSpace;
    return new T.Sprite(new T.SpriteMaterial({ map: t, depthTest: false }));
  }
  function buildGizmo() {
    GIZ.scene = new T.Scene();
    GIZ.cam = new T.PerspectiveCamera(36, 1, 0.1, 20);
    const axes = [['X', 0xff5a4f, V3(1, 0, 0)], ['Y', 0x36d6a2, V3(0, 1, 0)], ['Z', 0x5b8cff, V3(0, 0, 1)]];
    for (const [name, color, dir] of axes) {
      const mat = new T.MeshBasicMaterial({ color });
      const rod = new T.Mesh(new T.CylinderGeometry(0.035, 0.035, 1, 10), mat);
      rod.position.copy(dir).multiplyScalar(0.5);
      rod.quaternion.setFromUnitVectors(AX.Y, dir);
      const tip = new T.Mesh(new T.ConeGeometry(0.09, 0.22, 12), mat);
      tip.position.copy(dir).multiplyScalar(1.1);
      tip.quaternion.copy(rod.quaternion);
      const lab = letterSprite(name, '#' + color.toString(16).padStart(6, '0'));
      lab.position.copy(dir).multiplyScalar(1.42); lab.scale.setScalar(0.42);
      GIZ.scene.add(rod, tip, lab);
    }
  }
  function renderGizmo() {
    if (!S.showAxes) return;
    const w = $('#stage').clientWidth, h = $('#stage').clientHeight, s = 78;
    GIZ.cam.position.copy(camera.position).sub(controls.target).normalize().multiplyScalar(4.2);
    GIZ.cam.up.copy(camera.up);
    GIZ.cam.lookAt(0, 0, 0);
    renderer.clearDepth();
    renderer.setScissorTest(true);
    renderer.setViewport(w - s - 12, 30, s, s);
    renderer.setScissor(w - s - 12, 30, s, s);
    renderer.render(GIZ.scene, GIZ.cam);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, w, h);
  }

  // ------------------------------------------------------------------ fit
  function ligSdfAt(x, y, z) {
    const s = S.ligScale, c = LIG.c, R = LIG.poseR, T = LIG.poseT;
    const dx = x - c.x - T[0], dy = y - c.y - T[1], dz = z - c.z - T[2];
    const lx = c.x + R[0] * dx + R[3] * dy + R[6] * dz, ly = c.y + R[1] * dx + R[4] * dy + R[7] * dz, lz = c.z + R[2] * dx + R[5] * dy + R[8] * dz;
    return s * SDFL.at(c.x + (lx - c.x) / s, c.y + (ly - c.y) / s, c.z + (lz - c.z) / s) + aa(S.ligOffset);
  }

  function updatePose() {
    const e = new T.Euler(S.pose.r[0] * DEG, S.pose.r[1] * DEG, S.pose.r[2] * DEG, 'XYZ');
    LIG.poseQ = new T.Quaternion().setFromEuler(e);
    const m = new T.Matrix4().makeRotationFromEuler(e).elements;                 // column-major
    LIG.poseR = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];         // row-major
    LIG.poseT = S.pose.t.map(aa);
  }

  function updateFit() {
    updatePose();
    const s = S.ligScale, dL = aa(S.ligOffset), dR = aa(S.pocketOffset), c = LIG.c, R = LIG.poseR, T = LIG.poseT;
    const lp = LIG.geo.attributes.position.array, ln = LIG.nrm, lb = LIG.base, lnr = LIG.geo.attributes.normal.array;
    let minC = Infinity, tight = 0, contact = 0, buried = 0;
    for (let i = 0; i < LIG.n; i++) {
      const i3 = 3 * i, nx = ln[i3], ny = ln[i3 + 1], nz = ln[i3 + 2];
      // fit adjustments in the ligand's own frame, then the manual rigid pose about its centre
      const dx = s * (lb[i3] - c.x) - dL * nx, dy = s * (lb[i3 + 1] - c.y) - dL * ny, dz = s * (lb[i3 + 2] - c.z) - dL * nz;
      const x = c.x + R[0] * dx + R[1] * dy + R[2] * dz + T[0];
      const y = c.y + R[3] * dx + R[4] * dy + R[5] * dz + T[1];
      const z = c.z + R[6] * dx + R[7] * dy + R[8] * dz + T[2];
      lp[i3] = x; lp[i3 + 1] = y; lp[i3 + 2] = z;
      lnr[i3] = R[0] * nx + R[1] * ny + R[2] * nz; lnr[i3 + 1] = R[3] * nx + R[4] * ny + R[5] * nz; lnr[i3 + 2] = R[6] * nx + R[7] * ny + R[8] * nz;
      const cl = SDFR.at(x, y, z) + dR;
      LIG.clear[i] = cl;
      if (cl < minC) minC = cl;
      if (cl * S.scale < S.target) tight++;
      if (cl < 1.0) contact++;
      if (cl < 2.0) buried++;
    }
    LIG.geo.attributes.position.needsUpdate = true;
    LIG.geo.attributes.normal.needsUpdate = true;
    LIG.geo.computeBoundingSphere();
    stats.minClear = minC * S.scale;
    stats.tight = tight / LIG.n;
    stats.contact = contact / LIG.n;
    stats.buried = buried / LIG.n;

    const rp = REC.geo.attributes.position.array, rn = REC.nrm, rb = REC.base, rc = REC.col;
    const show = S.showColor, tgt = S.target;
    const br = C.rec.r, bg = C.rec.g, bb = C.rec.b;
    const kr = C.bad.r, kg = C.bad.g, kb = C.bad.b, wr = C.warn.r, wg = C.warn.g, wb = C.warn.b;
    for (let j = 0; j < REC.n; j++) {
      const x = rb[3 * j] - dR * rn[3 * j], y = rb[3 * j + 1] - dR * rn[3 * j + 1], z = rb[3 * j + 2] - dR * rn[3 * j + 2];
      rp[3 * j] = x; rp[3 * j + 1] = y; rp[3 * j + 2] = z;
      let r = br, g = bg, b = bb;
      if (show) {
        const dl = ligSdfAt(x, y, z) * S.scale;
        if (dl < tgt * 2.5) {
          const w = 1 - smooth(tgt, tgt * 2.5, dl), t = clamp(dl / tgt, 0, 1);
          r = br + (kr + (wr - kr) * t - br) * w;
          g = bg + (kg + (wg - kg) * t - bg) * w;
          b = bb + (kb + (wb - kb) * t - bb) * w;
        }
      }
      rc[3 * j] = r; rc[3 * j + 1] = g; rc[3 * j + 2] = b;
    }
    REC.geo.attributes.position.needsUpdate = true;
    REC.geo.attributes.color.needsUpdate = true;
    colorLigand();
  }

  // ligand colours follow the travel slider: points already clear of half A are unconstrained
  function colorLigand() {
    const sp = S.split, n = splitN(), d = splitD();
    const trav = sp.on ? aa(sp.travel) : 0, dR = aa(S.pocketOffset), show = S.showColor, tgt = S.target;
    const lim = !sp.on ? Infinity : sp.showB ? d + aa(sp.explode) : d;
    const lc = LIG.col, lp = LIG.geo.attributes.position.array;
    const lr = C.lig.r, lg = C.lig.g, lb = C.lig.b;
    const kr = C.bad.r, kg = C.bad.g, kb = C.bad.b, wr = C.warn.r, wg = C.warn.g, wb = C.warn.b;
    for (let i = 0; i < LIG.n; i++) {
      const x = lp[3 * i] + n.x * trav, y = lp[3 * i + 1] + n.y * trav, z = lp[3 * i + 2] + n.z * trav;
      let r = lr, g = lg, b = lb;
      if (show && x * n.x + y * n.y + z * n.z <= lim) {
        const cl = (SDFR.at(x, y, z) + dR) * S.scale;
        if (cl < tgt * 2.5) {
          const w = 1 - smooth(tgt, tgt * 2.5, cl), t = clamp(cl / tgt, 0, 1);
          r = lr + (kr + (wr - kr) * t - lr) * w;
          g = lg + (kg + (wg - kg) * t - lg) * w;
          b = lb + (kb + (wb - kb) * t - lb) * w;
        }
      }
      lc[3 * i] = r; lc[3 * i + 1] = g; lc[3 * i + 2] = b;
    }
    LIG.geo.attributes.color.needsUpdate = true;
  }

  // ------------------------------------------------------------------ split
  function splitN() {
    const a = S.split.az * DEG, e = S.split.el * DEG;
    return V3(Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e));
  }
  function splitD() { return LIG.c.dot(splitN()) + aa(S.split.off); }
  function planeBasis(n) {
    const t1 = new T.Vector3().crossVectors(n, Math.abs(n.z) < 0.9 ? AX.Z : AX.X).normalize();
    return [t1, new T.Vector3().crossVectors(n, t1)];
  }
  function volumeFraction(n, d) {
    let c = 0;
    for (let i = 0; i < INS.length; i += 3) if (INS[i] * n.x + INS[i + 1] * n.y + INS[i + 2] * n.z <= d) c++;
    return c / (INS.length / 3);
  }

  function setVis(H, on, whole) {
    H.half.visible = on;
    H.back.visible = H.front.visible = H.cap.visible = on && !whole;
  }
  function applySplit() {
    const sp = S.split, n = splitN(), d = splitD(), e = aa(sp.explode), show = S.showRec;
    if (sp.on) {
      planeA.normal.copy(n).negate(); planeA.constant = d;
      planeB.normal.copy(n); planeB.constant = -(d + e);
      placeCap(REC.A.cap, n, d);
      placeCap(REC.B.cap, n, d + e);
      setVis(REC.A, show && sp.showA);
      setVis(REC.B, show && sp.showB);
    } else {
      planeA.normal.set(0, 0, 0); planeA.constant = 1;      // clips nothing, no shader rebuild
      setVis(REC.A, show, true);
      setVis(REC.B, false);
    }
    const off = sp.on ? aa(sp.travel) : 0;
    LIG.mesh.position.copy(n).multiplyScalar(off);
    if (LIG.skel) {
      const c = LIG.c, R = LIG.poseR, T = LIG.poseT;
      LIG.skel.quaternion.copy(LIG.poseQ);
      LIG.skel.position.set(c.x + T[0] - (R[0] * c.x + R[1] * c.y + R[2] * c.z), c.y + T[1] - (R[3] * c.x + R[4] * c.y + R[5] * c.z), c.z + T[2] - (R[6] * c.x + R[7] * c.y + R[8] * c.z)).addScaledVector(n, off);
    }
    placeMagnets();
    requestRender();
  }

  // worst clearance while the ligand is pulled out of half A along +n
  function pathCheck() {
    const sp = S.split;
    if (!sp.on) { stats.path = stats.bound = null; stats.fracA = 0.5; return; }
    const n = splitN(), d = splitD(), dR = aa(S.pocketOffset), step = 0.25;
    const lp = LIG.geo.attributes.position.array;
    let bound = Infinity, worst = Infinity;
    for (let i = 0; i < LIG.n; i++) {
      const x = lp[3 * i], y = lp[3 * i + 1], z = lp[3 * i + 2];
      const tExit = d - (x * n.x + y * n.y + z * n.z);
      if (tExit <= 0) continue;
      let w = SDFR.at(x, y, z) + dR;
      if (w < bound) bound = w;
      const K = Math.ceil(tExit / step);
      for (let k = 1; k <= K; k++) {
        const t = Math.min(k * step, tExit);
        const cl = SDFR.at(x + n.x * t, y + n.y * t, z + n.z * t) + dR;
        if (cl < w) w = cl;
      }
      if (w < worst) worst = w;
    }
    stats.path = worst === Infinity ? null : worst * S.scale;
    stats.bound = bound === Infinity ? null : bound * S.scale;
    stats.fracA = volumeFraction(n, d);
  }

  function searchSplit() {
    const N = 480, step = 0.5, dR = aa(S.pocketOffset), c = LIG.c;
    const lp = LIG.geo.attributes.position.array, nv = V3(0, 0, 0);
    let best = null;
    for (let q = 0; q < N; q++) {
      const z = 1 - 2 * (q + 0.5) / N, r = Math.sqrt(Math.max(0, 1 - z * z)), ph = q * 2.399963229728653;
      const nx = r * Math.cos(ph), ny = r * Math.sin(ph), nz = z;
      const d = c.x * nx + c.y * ny + c.z * nz;
      let bound = Infinity, worst = Infinity;
      for (let i = 0; i < LIG.n; i++) {
        const x = lp[3 * i], y = lp[3 * i + 1], zz = lp[3 * i + 2];
        const tExit = d - (x * nx + y * ny + zz * nz);
        if (tExit <= 0) continue;
        let w = SDFR.at(x, y, zz) + dR;
        if (w < bound) bound = w;
        const K = Math.ceil(tExit / step);
        for (let k = 1; k <= K; k++) {
          const t = Math.min(k * step, tExit);
          const cl = SDFR.at(x + nx * t, y + ny * t, zz + nz * t) + dR;
          if (cl < w) w = cl;
        }
        if (w < worst) worst = w;
      }
      if (worst === Infinity) continue;
      const frac = volumeFraction(nv.set(nx, ny, nz), d);
      const feasible = worst >= bound - 0.05;
      const score = (feasible ? 100 : 0) + Math.min(worst, 1) - 0.6 * Math.abs(frac - 0.5);
      if (!best || score > best.score) best = { score, nx, ny, nz, worst, frac, feasible };
    }
    return best;
  }
  // connected pieces of a half, from the distance field (6-connectivity on a 1 A sub-grid)
  function halfFragments(side) {
    const s = SDFR, st = 2, n = splitN(), d = splitD(), isA = side === 'A', dR = aa(S.pocketOffset);
    const gx = Math.ceil(s.nx / st), gy = Math.ceil(s.ny / st), gz = Math.ceil(s.nz / st), gyz = gy * gz;
    const lab = new Uint8Array(gx * gy * gz), sizes = [], stack = [];
    const solid = (i, j, k) => s.lut[s.v[i * st * s.strideX + j * st * s.nz + k * st] + 128] < -dR;
    const inHalf = (i, j, k) => {
      const sd = (s.o[0] + i * st * s.h) * n.x + (s.o[1] + j * st * s.h) * n.y + (s.o[2] + k * st * s.h) * n.z - d;
      return isA ? sd <= 0 : sd >= 0;
    };
    const tryPush = (id, i, j, k) => { if (!lab[id] && solid(i, j, k) && inHalf(i, j, k)) { lab[id] = 1; stack.push(i, j, k); } };
    for (let i = 0; i < gx; i++) for (let j = 0; j < gy; j++) for (let k = 0; k < gz; k++) {
      const id = i * gyz + j * gz + k;
      if (lab[id] || !solid(i, j, k) || !inHalf(i, j, k)) continue;
      let cnt = 0;
      lab[id] = 1; stack.push(i, j, k);
      while (stack.length) {
        const kk = stack.pop(), jj = stack.pop(), ii = stack.pop();
        cnt++;
        const c = ii * gyz + jj * gz + kk;
        if (ii > 0) tryPush(c - gyz, ii - 1, jj, kk);
        if (ii < gx - 1) tryPush(c + gyz, ii + 1, jj, kk);
        if (jj > 0) tryPush(c - gz, ii, jj - 1, kk);
        if (jj < gy - 1) tryPush(c + gz, ii, jj + 1, kk);
        if (kk > 0) tryPush(c - 1, ii, jj, kk - 1);
        if (kk < gz - 1) tryPush(c + 1, ii, jj, kk + 1);
      }
      sizes.push(cnt);
    }
    sizes.sort((a, b) => b - a);
    const voxel = Math.pow(st * s.h, 3), total = sizes.reduce((a, b) => a + b, 0);
    const frags = sizes.slice(1).filter((c) => c * voxel * Math.pow(S.scale, 3) / 1000 > 0.01);     // ignore specks under 10 mm^3
    return { pieces: sizes.length, frags: frags.length, maxFrac: sizes.length > 1 ? sizes[1] / total : 0, maxVol: sizes.length > 1 ? sizes[1] * voxel : 0 };
  }
  let fragKey = '', fragTimer = 0;
  const frag = { A: null, B: null };
  function syncFragments() {
    const sp = S.split, key = sp.on ? [sp.az, sp.el, sp.off, S.scale, S.pocketOffset].join('|') : '';
    if (key === fragKey) return;
    fragKey = key;
    frag.A = frag.B = null;
    const el = $('#h-frag');
    clearTimeout(fragTimer);
    if (!sp.on) { el.textContent = ''; el.dataset.s = ''; return; }
    el.textContent = '正在检查切面是否切出碎块…';
    fragTimer = setTimeout(() => {
      frag.A = halfFragments('A'); frag.B = halfFragments('B');
      const out = [];
      for (const side of ['A', 'B']) {
        const f = frag[side];
        if (!f.pieces) out.push(side + ' 半是空的');
        else if (f.frags) out.push(side + ' 半被切出 ' + f.frags + ' 个碎块（最大占 ' + num(f.maxFrac * 100, 1) + '%，约 ' + num(f.maxVol * Math.pow(S.scale, 3) / 1000, 2) + ' cm³）');
      }
      el.textContent = out.length ? out.join('；') + '。调整切面位置或方向可以避开，或把碎块归到另一半。' : '两半都是完整的一块，没有碎块。';
      el.dataset.s = out.length ? 'warn' : 'ok';
    }, 120);
  }

  function setSplitNormal(n) {
    S.split.az = Math.atan2(n.y, n.x) / DEG;
    S.split.el = Math.asin(clamp(n.z, -1, 1)) / DEG;
  }

  // ------------------------------------------------------------------ magnets
  function initMagAssets() {
    MAG.cyl = new T.CylinderGeometry(1, 1, 1, 32, 1, false);
    MAG.nMat = new T.MeshStandardMaterial({ color: 0xff4d4d, roughness: 0.32, metalness: 0.4 });
    MAG.sMat = new T.MeshStandardMaterial({ color: 0x3d7bff, roughness: 0.32, metalness: 0.4 });
    MAG.xray = new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.14, depthTest: false, depthWrite: false });
  }
  function magnetMesh(m) {
    const g = new T.Group();
    for (const s of [1, -1]) {
      const h = new T.Mesh(MAG.cyl, s * m.pole > 0 ? MAG.nMat : MAG.sMat);
      h.scale.set(m.r, m.h / 2, m.r);
      h.position.y = s * m.h / 4;
      g.add(h);
    }
    const x = new T.Mesh(MAG.cyl, MAG.xray);
    x.scale.set(m.r * 1.03, m.h * 1.03, m.r * 1.03);
    x.renderOrder = 2;
    g.add(x);
    return g;
  }
  function paintMagnet(m) {
    m.group.children[0].material = m.pole > 0 ? MAG.nMat : MAG.sMat;
    m.group.children[1].material = m.pole > 0 ? MAG.sMat : MAG.nMat;
  }
  // seated = true ignores the explode / travel demo offsets (used for the wall checks)
  function magnetWorld(m, out, seated) {
    if (m.host === 'lig') {
      const s = S.ligScale, c = LIG.c, dL = aa(S.ligOffset), R = LIG.poseR, T = LIG.poseT;
      const dx = s * (m.pos.x - c.x) - dL * m.axis.x, dy = s * (m.pos.y - c.y) - dL * m.axis.y, dz = s * (m.pos.z - c.z) - dL * m.axis.z;
      out.pos.set(c.x + R[0] * dx + R[1] * dy + R[2] * dz + T[0], c.y + R[3] * dx + R[4] * dy + R[5] * dz + T[1], c.z + R[6] * dx + R[7] * dy + R[8] * dz + T[2]);
      out.axis.set(R[0] * m.axis.x + R[1] * m.axis.y + R[2] * m.axis.z, R[3] * m.axis.x + R[4] * m.axis.y + R[5] * m.axis.z, R[6] * m.axis.x + R[7] * m.axis.y + R[8] * m.axis.z);
      if (S.split.on && !seated) out.pos.addScaledVector(splitN(), aa(S.split.travel));
    } else if (m.host === 'A' || m.host === 'B') {
      const n = splitN(), [t1, t2] = planeBasis(n);
      out.pos.copy(LIG.c).addScaledVector(n, aa(S.split.off)).addScaledVector(t1, m.uv[0]).addScaledVector(t2, m.uv[1]);
      if (m.host === 'B' && !seated) out.pos.addScaledVector(n, aa(S.split.explode));
      out.axis.copy(n);
    } else {
      out.pos.copy(m.pos);
      out.axis.copy(m.axis);
    }
    return out;
  }
  function placeMagnets() {
    const w = { pos: V3(), axis: V3() }, sp = S.split;
    for (const m of S.magnets) {
      magnetWorld(m, w, false);
      m.group.position.copy(w.pos);
      m.group.quaternion.setFromUnitVectors(AX.Y, w.axis);
      m.group.visible = S.showMag && (!sp.on || (m.host === 'A' ? sp.showA : m.host === 'B' ? sp.showB : true));
    }
  }
  function addMagnet(host, pos, axis) {
    const m = { id: S.nextMag++, host, pos: pos.clone(), axis: axis.clone().normalize(), r: aa(S.magD / 2), h: aa(S.magH), pole: 1, uv: [0, 0], pair: null, outer: -1, chk: null, st: 'ok' };
    m.group = magnetMesh(m);
    scene.add(m.group);
    S.magnets.push(m);
    return m;
  }
  function addPlanePair(p) {
    const n = splitN(), [t1, t2] = planeBasis(n), rel = p.clone().sub(LIG.c);
    const uv = [rel.dot(t1), rel.dot(t2)];
    const a = addMagnet('A', p, n), b = addMagnet('B', p, n);
    a.uv = uv.slice(); b.uv = uv.slice(); a.pair = b; b.pair = a; a.outer = 1; b.outer = -1;
    return a;
  }
  function removeMagnet(m) {
    for (const x of m.pair ? [m, m.pair] : [m]) {
      const i = S.magnets.indexOf(x);
      if (i >= 0) S.magnets.splice(i, 1);
      scene.remove(x.group);
    }
  }
  function hostSdf(m, x, y, z) { return m.host === 'lig' ? ligSdfAt(x, y, z) : SDFR.at(x, y, z) + aa(S.pocketOffset); }
  // sample points on the pocket the magnet sits in: from the interface (outer end of the magnet) inward by
  // S.holeDepth, radius = magnet radius + gap. kinds: 0 lateral wall, 1 bottom
  function magnetSamples(m, w) {
    const pts = [], kinds = [];
    const [t1, t2] = planeBasis(w.axis);
    const p0 = w.pos.clone().addScaledVector(w.axis, m.outer * m.h / 2), inw = w.axis.clone().multiplyScalar(-m.outer);
    const r = m.r + aa(S.holeGap), depth = aa(S.holeDepth);
    const ring = (t, rad, cnt, kind) => {
      for (let k = 0; k < cnt; k++) {
        const a = k / cnt * Math.PI * 2;
        pts.push(p0.clone().addScaledVector(inw, t).addScaledVector(t1, Math.cos(a) * rad).addScaledVector(t2, Math.sin(a) * rad));
        kinds.push(kind);
      }
    };
    ring(depth * 0.5, r, 20, 0); ring(depth, r, 20, 0);
    ring(depth, 0, 1, 1); ring(depth, r * 0.5, 10, 1); ring(depth, r * 0.92, 14, 1);
    return { pts, kinds };
  }
  function checkMagnet(m, w) {
    const { pts, kinds } = magnetSamples(m, w);
    let lat = Infinity, end = Infinity, other = Infinity, inside = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], sv = hostSdf(m, p.x, p.y, p.z);      // negative = inside the host solid
      if (sv <= 0.05) {
        inside++;
        const wall = -sv;
        if (kinds[i] === 0) { if (wall < lat) lat = wall; } else if (wall < end) end = wall;
      }
      const o = m.host === 'lig' ? SDFR.at(p.x, p.y, p.z) + aa(S.pocketOffset) : ligSdfAt(p.x, p.y, p.z);
      if (o < other) other = o;
    }
    return { lat: lat * S.scale, end: end * S.scale, other: other * S.scale, embedded: inside / pts.length };
  }
  function magnetStatus(m) {
    const c = m.chk, wallMin = 3 * S.nozzle;
    if (!c || c.embedded < 0.9) return 'bad';
    if (c.lat < S.nozzle || c.end < S.nozzle) return 'bad';
    if (m.host !== 'lig' && c.other < 0) return 'bad';
    if (c.lat < wallMin || c.end < wallMin || (m.host !== 'lig' && c.other < wallMin)) return 'warn';
    return 'ok';
  }
  function checkMagnets() {
    const w = { pos: V3(), axis: V3() };
    for (const m of S.magnets) {
      magnetWorld(m, w, true);
      m.chk = checkMagnet(m, w);
      m.st = magnetStatus(m);
    }
  }

  // ------------------------------------------------------------------ picking
  function visibleRec(x, y, z) {
    const sp = S.split;
    if (!sp.on) return true;
    const n = splitN(), s = x * n.x + y * n.y + z * n.z, d = splitD(), e = aa(sp.explode);
    return (sp.showA && s <= d) || (sp.showB && s >= d + e);
  }
  function march(o, dir, which) {
    const step = 0.35, shift = which === 'lig' ? LIG.mesh.position : null, dR = aa(S.pocketOffset);
    const f = which === 'lig' ? ligSdfAt : (x, y, z) => SDFR.at(x, y, z) + dR;
    const at = (t) => {
      let x = o.x + dir.x * t, y = o.y + dir.y * t, z = o.z + dir.z * t;
      if (shift) { x -= shift.x; y -= shift.y; z -= shift.z; }
      return [x, y, z];
    };
    let prev = null, prevT = 0, prevVis = true;
    for (let t = 0; t < 1500; t += step) {
      const [x, y, z] = at(t);
      const v = f(x, y, z), vis = which !== 'rec' || visibleRec(x, y, z);
      if (!vis) {
        if (prevVis && prev !== null && prev > 0 && v < 0) return null;      // the ray ran into a cut face
        prev = null;
        prevVis = false;
        continue;
      }
      if (!prevVis && v < 0) return null;      // came out of a hidden region straight into the solid: cut face seen from behind
      if (v <= 0 && prev !== null && prev > 0) {
        let a = prevT, b = t;
        for (let k = 0; k < 12; k++) { const m = 0.5 * (a + b), q = at(m); if (f(q[0], q[1], q[2]) > 0) a = m; else b = m; }
        const q = at(b), nrm = V3();
        if (which === 'lig') {
          const e = SDFL.h * 0.5;
          nrm.set(ligSdfAt(q[0] + e, q[1], q[2]) - ligSdfAt(q[0] - e, q[1], q[2]), ligSdfAt(q[0], q[1] + e, q[2]) - ligSdfAt(q[0], q[1] - e, q[2]), ligSdfAt(q[0], q[1], q[2] + e) - ligSdfAt(q[0], q[1], q[2] - e)).normalize();
        } else {
          SDFR.grad(q[0], q[1], q[2], nrm);
        }
        return { t: b, p: V3(o.x + dir.x * b, o.y + dir.y * b, o.z + dir.z * b), n: nrm, which };
      }
      prev = v; prevT = t; prevVis = true;
    }
    return null;
  }
  function pickAt(ev) {
    const r = $('#gl').getBoundingClientRect();
    raycaster.setFromCamera(new T.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), camera);
    const o = raycaster.ray.origin, dir = raycaster.ray.direction;
    if (S.pick === 'plane') {
      if (!S.split.on) { flash('先在“拆分”里启用拆分'); return; }
      const n = splitN(), d = splitD(), den = dir.dot(n);
      if (Math.abs(den) < 1e-6) return;
      const t = (d - o.dot(n)) / den;
      if (t <= 0) return;
      const p = o.clone().addScaledVector(dir, t);
      if (SDFR.at(p.x, p.y, p.z) + aa(S.pocketOffset) > -aa(0.6)) { flash('这里不是实心区域，换个位置'); return; }
      const a = addPlanePair(p);
      flash('已放置磁铁对 #' + a.id + '（A 半 + B 半）');
    } else if (S.pick === 'postA' || S.pick === 'postB') {
      const side = S.pick === 'postA' ? 'A' : 'B';
      if (!S.post.on) { flash('先启用“立柱与底座”'); return; }
      if (!S.split.on) { flash('先在“拆分”页启用拆分'); return; }
      const n = splitN(), d = splitD();
      const prev = S.post.pos[side];
      const spots = postSites(side).filter((s) => s.clear && s.room >= 1);
      const rc = $('#gl').getBoundingClientRect();
      let best = null;
      // clicking a marker (or next to one) takes that spot outright
      for (const sp of spots) {
        const v = V3(sp.x, sp.y, sp.mouth).project(camera);
        const dd = Math.hypot(rc.left + (v.x * 0.5 + 0.5) * rc.width - ev.clientX, rc.top + (-v.y * 0.5 + 0.5) * rc.height - ev.clientY);
        if (dd <= 28 && (!best || dd < best.dd)) best = { sp, dd, marker: true };
      }
      if (!best) {                                   // otherwise the usable dent nearest to the clicked surface
        const hr = S.showRec ? march(o, dir, 'rec') : null;
        if (!hr) return;
        const p = hr.p, s = p.x * n.x + p.y * n.y + p.z * n.z - d;
        if (side === 'A' ? s > 0 : s < 0) { flash('点到的是另一半，请在 ' + side + ' 半上点选（蓝点 = 可用位置）'); return; }
        for (const sp of spots) {
          const dd = Math.hypot(sp.x - p.x, sp.y - p.y);
          if (dd <= aa(20) && (!best || dd < best.dd)) best = { sp, dd, marker: false };
        }
      }
      if (!best) {
        flash(side + ' 半这里没有可用的凹底（该半共有 ' + spots.length + ' 处可用位置，见蓝点）');
        return;
      }
      S.post.pos[side] = { x: best.sp.x, y: best.sp.y, z: best.sp.low };
      const rim = postPlan().rim;
      if (rim < 1) {
        S.post.pos[side] = prev;
        flash('这个位置离另一根立柱太远，立柱会超出底板边缘（余量 ' + num(Math.max(0, rim), 1) + ' mm），请加大底座直径或换个位置');
        return;
      }
      setPick(null);
      flash(side + ' 半立柱位置已设定' + (best.marker || best.dd * S.scale <= 0.5 ? '' : '（吸附到最近的可用凹底，水平偏移 ' + num(best.dd * S.scale, 1) + ' mm）') + '，该半共有 ' + spots.length + ' 处可用位置');
    } else if (S.pick === 'surface') {
      const hr = S.showRec ? march(o, dir, 'rec') : null, hl = S.showLig ? march(o, dir, 'lig') : null;
      const hit = hr && hl ? (hr.t < hl.t ? hr : hl) : hr || hl;
      if (!hit) return;
      const axis = hit.n.clone().negate(), center = hit.p.clone().addScaledVector(axis, aa(S.magH) / 2);
      if (hit.which === 'lig') {
        const c = LIG.c, s = S.ligScale, local = center.clone().sub(LIG.mesh.position);
        addMagnet('lig', V3(c.x + (local.x - c.x) / s, c.y + (local.y - c.y) / s, c.z + (local.z - c.z) / s), axis);
        flash('已在配体表面嵌入磁铁');
      } else {
        addMagnet('rec', center, axis);
        flash('已在受体表面嵌入磁铁');
      }
    }
    refresh();
  }
  function setPick(mode) {
    S.pick = S.pick === mode ? null : mode;
    $('#stage').classList.toggle('picking', !!S.pick);
    $('#b-pick-plane').classList.toggle('on', S.pick === 'plane');
    $('#b-pick-surf').classList.toggle('on', S.pick === 'surface');
    $('#b-pick-post-a').classList.toggle('on', S.pick === 'postA');
    $('#b-pick-post-b').classList.toggle('on', S.pick === 'postB');
    const tag = $('#pick-tag');
    tag.hidden = !S.pick;
    tag.textContent = S.pick === 'plane' ? '点选模式：在切面上放置磁铁对（Esc 取消）'
      : S.pick === 'surface' ? '点选模式：在受体 / 配体表面嵌入磁铁（Esc 取消）'
      : S.pick === 'postA' ? '点选模式：在 A 半表面点选立柱位置（蓝点 = 可用位置，Esc 取消）'
      : S.pick === 'postB' ? '点选模式：在 B 半表面点选立柱位置（蓝点 = 可用位置，Esc 取消）' : '';
    updatePostPreview();
    requestRender();
  }
  // ------------------------------------------------------------------ UI helpers
  let flashTimer = 0;
  function flash(msg) {
    const el = $('#st-msg');
    el.textContent = msg;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { el.textContent = ''; }, 4500);
  }
  function setRange(id, value, text) {
    const el = $('#' + id), out = $('#' + id.replace(/^r-/, 'o-'));
    if (el) {
      el.value = value;
      el.style.setProperty('--fill', ((value - el.min) / (el.max - el.min) * 100).toFixed(1) + '%');
    }
    if (out) out.textContent = text;
  }
  function setText(id, text, s) {
    const el = $('#' + id);
    el.textContent = text;
    if (s !== undefined) el.dataset.s = s;
  }
  function verdict(id, s, text) {
    const el = $('#' + id);
    el.dataset.s = s;
    el.querySelector('.v').textContent = text;
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmm = (x) => (isFinite(x) ? num(x, 2) + ' mm' : '—');
  const dim3 = (d) => d.map((x) => num(x, 1)).join(' × ');

  function ligandDims() {
    const p = LIG.geo.attributes.position.array, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < LIG.n; i++) for (let a = 0; a < 3; a++) { const v = p[3 * i + a]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
    return hi.map((h, a) => h - lo[a]);
  }
  function halfDims(side) {
    const n = splitN(), d = splitD(), b = REC.base, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < REC.n; i++) {
      const s = b[3 * i] * n.x + b[3 * i + 1] * n.y + b[3 * i + 2] * n.z - d;
      if (side === 'A' ? s > 0 : s < 0) continue;
      for (let a = 0; a < 3; a++) { const v = b[3 * i + a]; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
    }
    return hi.map((h, a) => h - lo[a]);
  }

  function syncMaterials() {
    const o = S.recOpacity, solid = o > 0.995;
    for (const H of [REC.A, REC.B]) {
      H.main.opacity = o; H.main.depthWrite = solid; H.main.wireframe = S.wire;
      H.capMat.opacity = o; H.capMat.depthWrite = solid;
    }
    const lo = S.ligOpacity;
    if (LIG.mat.transparent !== (lo < 0.995)) { LIG.mat.transparent = lo < 0.995; LIG.mat.needsUpdate = true; }
    LIG.mat.opacity = lo;
    LIG.mesh.visible = S.showLig;
    if (LIG.skel) LIG.skel.visible = S.showSkel;
    if (REC.cav) REC.cav.visible = S.showCav;
    const rep = REC.radius * 2.1 / aa(1.6);
    REC.capTex.repeat.set(rep, rep);
    refreshBed(false);
  }

  function syncUI() {
    setRange('r-scale', S.scale, num(S.scale, 2));
    setRange('r-target', S.target, num(S.target, 2));
    setRange('r-poff', S.pocketOffset, num(S.pocketOffset, 2));
    setRange('r-loff', S.ligOffset, num(S.ligOffset, 2));
    setRange('r-lscl', S.ligScale, num(S.ligScale * 100, 1));
    for (let i = 0; i < 3; i++) {
      setRange('r-p' + 'xyz'[i], S.pose.t[i], num(S.pose.t[i], 2));
      setRange('r-pr' + 'xyz'[i], S.pose.r[i], num(S.pose.r[i], 0));
    }
    setRange('r-rec-op', S.recOpacity, num(S.recOpacity * 100, 0));
    setRange('r-lig-op', S.ligOpacity, num(S.ligOpacity * 100, 0));
    setRange('r-stick', S.stick, num(S.stick, 2));
    setRange('r-az', S.split.az, num(S.split.az, 0));
    setRange('r-el', S.split.el, num(S.split.el, 0));
    setRange('r-off', S.split.off, num(S.split.off, 1));
    setRange('r-exp', S.split.explode, num(S.split.explode, 1));
    setRange('r-trav', S.split.travel, num(S.split.travel, 1));
    setRange('r-md', S.magD, num(S.magD, 1));
    setRange('r-mh', S.magH, num(S.magH, 1));
    setRange('r-hd', S.holeDepth, num(S.holeDepth, 1));
    setRange('r-hg', S.holeGap, num(S.holeGap, 2));
    setRange('r-pdia', S.post.dia, num(S.post.dia, 1));
    setRange('r-pdep', S.post.depth, num(S.post.depth, 1));
    setRange('r-pgap', S.post.gap, num(S.post.gap, 2));
    setRange('r-bdia', S.post.baseDia, num(S.post.baseDia, 0));
    setRange('r-bthk', S.post.baseThk, num(S.post.baseThk, 1));
    const checks = [['c-rec', S.showRec], ['c-lig', S.showLig], ['c-skel', S.showSkel], ['c-cav', S.showCav], ['c-mag', S.showMag],
      ['c-color', S.showColor], ['c-bed', S.showBed], ['c-axes', S.showAxes], ['c-wire', S.wire],
      ['c-split', S.split.on], ['c-showa', S.split.showA], ['c-showb', S.split.showB], ['c-holes', S.holes], ['c-facedown', S.faceDown],
      ['c-post', S.post.on]];
    for (const [id, v] of checks) $('#' + id).checked = v;
    $('#c-facedown').disabled = S.post.on;          // the post frame owns the orientation
    $('#b-pick-post-a').disabled = $('#b-pick-post-b').disabled = !S.post.on;
    const rd = REC.hi.clone().sub(REC.lo).toArray().map((x) => x * S.scale), ld = ligandDims().map((x) => x * S.scale);
    $('#d-rec').textContent = dim3(rd);
    $('#d-lig').textContent = dim3(ld);
    $('#h-size').innerHTML = '受体 <b>' + dim3(rd) + ' mm</b>，配体 <b>' + dim3(ld) + ' mm</b>';
    $('#hud-scale').textContent = '1 Å = ' + num(S.scale, 2) + ' mm · 床面网格 10 mm';
    $('#lg-target').textContent = '目标 ' + num(S.target, 2);
    $('#hole-hint').innerHTML = '孔径 = 磁铁直径 + 2 × 间隙 = <b>' + num(S.magD + 2 * S.holeGap, 2) + ' mm</b>。' +
      (S.holeDepth < S.magH - 1e-9 ? '<b>孔深小于磁铁厚度（' + num(S.magH, 1) + ' mm），磁铁会露出切面。</b>' : '') +
      '清单里的“侧壁 / 底壁”按孔的尺寸计算。表面磁铁的孔暂不导出。';
    $('#b-stl-a').disabled = $('#b-stl-b').disabled = !S.split.on;
    syncPostHint();
  }
  function syncPostHint() {
    const el = $('#post-hint');
    if (!el) return;
    if (!S.post.on) {
      el.innerHTML = '一块<b>底板</b>带<b>两个立柱</b>，立柱分别插进 A 半、B 半外表面钻出的盲孔，底面平躺在床面上。立柱位置默认自动排布（两柱沿切面法向对称、高度接近、互不穿入另一半），也可以用「拾取 A / B 柱位置」手动点选。';
      el.dataset.s = '';
      return;
    }
    const plan = postPlan();
    const flA = postFloorCheck('A'), flB = postFloorCheck('B');
    const flTxt = (fl, side) => fl === null ? '' : (fl < 0
      ? side + ' 孔底还剩 <b>' + num(-fl * S.scale, 2) + ' mm</b> 余料'
      : '<b>' + side + ' 孔已穿出蛋白 ' + num(-fl * S.scale, 2) + ' mm</b>，请减小插入深度');
    const autoTxt = plan.auto && !S.post.pos.A && !S.post.pos.B
      ? '自动排布：两柱沿切面法向对称（夹角 ' + num(Math.acos(Math.min(1, plan.auto.align)) * 180 / Math.PI, 0) + '°，间距 ' + num(plan.auto.L, 1) + ' mm），均不穿入另一半'
      : '立柱位置：A ' + (S.post.pos.A ? '<b>手动指定</b>' : '自动') + '，B ' + (S.post.pos.B ? '<b>手动指定</b>' : '自动') + '（可用「拾取 A / B 柱位置」在模型表面点选）';
    const rimTxt = plan.rim < 1 ? '<b>立柱超出底板边缘（余量 ' + num(Math.max(0, plan.rim), 1) + ' mm），请加大底座直径。</b>' : '';
    const over = [['A', postOverhead('A', plan.posts.A.anchor)], ['B', postOverhead('B', plan.posts.B.anchor)]].filter((x) => x[1] > 0);
    const overTxt = over.length ? over.map((x) => x[0] + ' 柱上方有另一半悬空（净距 ' + num(x[1], 1) + ' mm，不接触）').join('，') + '，加大底座直径可自动避开。' : '';
    el.innerHTML = '一块<b>底板</b>带<b>两个立柱</b>，立柱分别插进 A 半、B 半外表面的 <b>⌀' + num(S.post.dia + 2 * S.post.gap, 2) + ' mm</b> 盲孔（深 ' + num(S.post.depth, 1) + ' mm，从孔口表面往下算），平顶落在孔底上。' +
      autoTxt + '。' +
      '底板 ⌀' + num(S.post.baseDia, 1) + ' × ' + num(S.post.baseThk, 1) + ' mm，底面平躺在床面（导出时 z=0），立柱外缘距底板边 ' + num(plan.rim, 1) + ' mm；立柱高 A ' + num(plan.posts.A.len * S.scale, 1) + ' mm / B ' + num(plan.posts.B.len * S.scale, 1) + ' mm。' +
      flTxt(flA, 'A') + '；' + flTxt(flB, 'B') + '。' + overTxt + rimTxt +
      '导出时底板与两个半体用同一坐标系（Z 向上），此时“切面朝下”不生效。';
    el.dataset.s = flA === null ? '' : (flA < 0 && flB < 0 ? 'ok' : 'warn');
  }


  function syncReadouts() {
    const mc = stats.minClear, tgt = S.target;
    const sFit = mc < -0.005 ? 'bad' : mc < tgt - 0.005 ? 'warn' : 'ok';
    setText('m-clear', sgn(mc, 2) + ' mm', sFit);
    setText('m-inter', mc < 0 ? num(-mc, 2) + ' mm' : '0', mc < 0 ? 'bad' : 'ok');
    setText('m-tight', num(stats.tight * 100, 0) + ' %', stats.tight > 0.02 ? 'warn' : 'ok');
    setText('m-contact', num(stats.contact * 100, 0) + ' %');
    setText('m-buried', num(stats.buried * 100, 0) + ' %');
    setText('m-shift', num(Math.hypot(S.pose.t[0], S.pose.t[1], S.pose.t[2]), 2) + ' mm');
    verdict('v-fit', sFit, sFit === 'ok' ? '可装配' : sFit === 'warn' ? '间隙不足' : '有干涉');

    let sPath = 'idle', tPath = '未拆分';
    if (S.split.on) {
      if (stats.path === null) { tPath = '—'; }
      else if (stats.path < -0.005 && stats.path < stats.bound - 0.05 * S.scale) { sPath = 'bad'; tPath = '滑入碰撞'; }
      else if (stats.path < tgt - 0.005) { sPath = 'warn'; tPath = '间隙不足'; }
      else { sPath = 'ok'; tPath = '可装入'; }
    }
    verdict('v-path', sPath, tPath);
    setText('m-path', stats.path === null ? '—' : sgn(stats.path, 2) + ' mm', stats.path === null ? undefined : sPath === 'idle' ? undefined : sPath);
    setText('m-bound', stats.bound === null ? '—' : sgn(stats.bound, 2) + ' mm');
    setText('m-fraca', S.split.on ? num(stats.fracA * 100, 0) + ' %' : '—');

    const bad = S.magnets.filter((m) => m.st === 'bad').length, warn = S.magnets.filter((m) => m.st === 'warn').length;
    const sMag = !S.magnets.length ? 'idle' : bad ? 'bad' : warn ? 'warn' : 'ok';
    verdict('v-mag', sMag, !S.magnets.length ? '未放置' : bad ? bad + ' 个不合格' : warn ? warn + ' 个偏薄' : S.magnets.length + ' 个达标');
    $('#mag-rule').innerHTML = '壁厚规则：侧壁、底壁不小于 <b>3 × 喷嘴</b>（当前 ' + num(3 * S.nozzle, 1) + ' mm）；小于 1 × 喷嘴会直接漏出。';

    const rd = REC.hi.clone().sub(REC.lo).toArray().map((x) => x * S.scale);
    setText('st-scale', '1 Å = ' + num(S.scale, 2) + ' mm');
    setText('st-size', dim3(rd) + ' mm');
    setText('st-clear', sgn(mc, 2) + ' mm');
    $('#st-clear-cell').dataset.s = sFit;
    setText('st-path', tPath);
    $('#st-path-cell').dataset.s = sPath;
    setText('st-mag', !S.magnets.length ? '未放置' : S.magnets.length + ' 个 · ' + (bad ? bad + ' 不合格' : warn ? warn + ' 偏薄' : '达标'));
    $('#st-mag-cell').dataset.s = sMag;
  }

  function syncPrint() {
    const k = S.scale, rows = [];
    const fits = (d) => {
      const a = d.map((x) => x * k).sort((x, y) => y - x), b = S.bed.slice().sort((x, y) => y - x);
      return a[0] <= b[0] && a[1] <= b[1] && a[2] <= b[2];
    };
    const add = (name, d, volA3) => rows.push({ name, d: d.map((x) => x * k), vol: volA3 * k * k * k / 1000, ok: fits(d) });
    if (S.split.on) {
      add('A 半', halfDims('A'), REC.volume * stats.fracA);
      add('B 半', halfDims('B'), REC.volume * (1 - stats.fracA));
    } else {
      add('受体（整体）', REC.hi.clone().sub(REC.lo).toArray(), REC.volume);
    }
    add('配体', ligandDims(), LIG.volume * Math.pow(S.ligScale, 3));
    if (S.post.on) {
      const plan = postPlan();
      const thk = S.post.baseThk;
      const hA = plan.posts.A.len * S.scale, hB = plan.posts.B.len * S.scale;
      const d = [S.post.baseDia, S.post.baseDia, thk + Math.max(hA, hB)];
      const vol = (Math.PI * Math.pow(S.post.baseDia / 2, 2) * thk + Math.PI * Math.pow(S.post.dia / 2, 2) * (hA + hB)) / 1000;
      rows.push({ name: '底座 + 双立柱', d, vol, ok: fits(d) });
    }
    for (const im of S.imports) {
      if (!im.visible) continue;
      const d = im.dims.map((x) => x * im.k * k);
      rows.push({ name: im.name, d, vol: im.volume * Math.pow(im.k * k, 3) / 1000, ok: fits(d) });
    }
    const total = rows.reduce((s, r) => s + r.vol, 0);
    $('#dims-body').innerHTML = rows.map((r) =>
      '<tr><td>' + esc(r.name) + '</td><td class="n">' + dim3(r.d) + '</td><td class="n">' + num(r.vol, r.vol < 10 ? 2 : 1) + ' cm³</td><td class="' + (r.ok ? 'ok' : 'bad') + '">' + (r.ok ? '✓' : '✗') + '</td></tr>').join('') +
      '<tr class="total"><td>合计</td><td class="n"></td><td class="n">' + num(total, 1) + ' cm³</td><td></td></tr>';
    $('#print-note').innerHTML = '按 15% 填充、3 层壁粗估，全部零件约需 <b>' + num(total * 0.45 * 1.24, 0) + ' g</b> PLA（1.24 g/cm³），仅供参考。零件可在切片软件里任意旋转摆放，这里只判断三边尺寸是否放得下。';
  }

  function renderMagnets() {
    const list = $('#mag-list'), units = [], seen = new Set();
    for (const m of S.magnets) {
      if (seen.has(m)) continue;
      if (m.pair) { seen.add(m.pair); units.push([m, m.pair]); } else units.push([m]);
    }
    $('#mag-count').textContent = String(S.magnets.length);
    $('#d-mag').textContent = S.magnets.length + ' 个';
    if (!units.length) { list.innerHTML = '<div class="empty">还没有磁铁</div>'; return; }
    const wallS = (x) => (x < S.nozzle ? 'bad' : x < 3 * S.nozzle ? 'warn' : 'ok');
    list.innerHTML = units.map(([a, b]) => {
      const w = magnetWorld(a, { pos: V3(), axis: V3() });
      const cs = b ? [a.chk, b.chk] : [a.chk];
      const lat = Math.min.apply(null, cs.map((c) => c.lat)), end = Math.min.apply(null, cs.map((c) => c.end)), other = Math.min.apply(null, cs.map((c) => c.other));
      const repel = b && a.pole !== b.pole;
      let st = b ? (a.st === 'bad' || b.st === 'bad' ? 'bad' : a.st === 'warn' || b.st === 'warn' ? 'warn' : 'ok') : a.st;
      if (repel && st === 'ok') st = 'warn';
      const where = b ? 'A 半 + B 半' : a.host === 'rec' ? '受体' : '配体';
      const pos = [w.pos.x, w.pos.y, w.pos.z].map((v) => num(v * S.scale, 1)).join(', ');
      return '<div class="mag" data-s="' + st + '"><div class="mag-top"><span class="id">#' + a.id + '</span><span class="where">' + where +
        (b ? (repel ? ' · 同极相斥' : ' · 异极相吸') : '') + '</span>' +
        '<button data-act="pole" data-id="' + a.id + '">换极性</button><button data-act="del" data-id="' + a.id + '" class="danger">删除</button></div>' +
        '<div class="mag-pos">⌀' + num(S.magD, 1) + '×' + num(S.magH, 1) + ' mm · 中心 (' + pos + ')</div><div class="mag-chk">' +
        '<div>侧壁<b data-s="' + wallS(lat) + '">' + fmm(lat) + '</b></div><div>底壁<b data-s="' + wallS(end) + '">' + fmm(end) + '</b></div>' +
        '<div>' + (a.host === 'lig' ? '距受体' : '距配体') + '<b' + (a.host === 'lig' ? '' : ' data-s="' + wallS(other) + '"') + '>' + fmm(other) + '</b></div></div></div>';
    }).join('');
  }

  // ------------------------------------------------------------------ post + base (detachable support)
  // One base plate carries both posts: it lies on the bed with a flat bottom face and every post
  // enters the blind hole of its own half. The two posts differ in length because the halves sit
  // at different heights on the model.
  const POST_NS = 32;
  const POST = {};
  const POST_AXIS = new T.Vector3(0, 0, 1);          // the model vertical: the posts come in from below
  function postBasis(dir) {
    let e1 = new T.Vector3(0, 0, 1).cross(dir);
    if (e1.length() < 1e-6) e1 = new T.Vector3(1, 0, 0).cross(dir);
    e1.normalize();
    return { u: dir.clone(), e1, e2: new T.Vector3().crossVectors(dir, e1) };
  }
  // The skin of one half under a vertical post: the lowest point inside the bore footprint, the
  // lowest point of the rim around it and the top of the material column. The bore floor sits
  // `depth` below the rim, so the post seats on a flat bottom with the rim around it.
  function postSite(side, x, y) {
    const g = postGrid(side);
    const holeR = aa(S.post.dia / 2) + aa(S.post.gap), cell = aa(1), R = Math.ceil(holeR * 1.4 / cell);
    const a0 = Math.floor(x / cell), b0 = Math.floor(y / cell);
    let low = Infinity, rim = Infinity, top = -Infinity;
    for (let i = a0 - R; i <= a0 + R; i++) for (let j = b0 - R; j <= b0 + R; j++) {
      const q = g.get(i + ',' + j);
      if (!q) continue;
      const rr = Math.hypot((i + 0.5) * cell - x, (j + 0.5) * cell - y);
      if (rr <= holeR) { if (q.min < low) low = q.min; if (q.max > top) top = q.max; }
      else if (rr <= holeR * 1.4) { if (q.min < rim) rim = q.min; }
    }
    if (!isFinite(low)) return null;
    const mouth = Math.max(isFinite(rim) ? rim : low, low);
    return { x, y, low, mouth, rise: mouth - low, top, floor: mouth + aa(S.post.depth) };
  }
  // Every spot where a post can stand in this half: a local low of the lower skin with enough
  // material above the bore floor and no material of the other half in the way of the post.
  function postSites(side) {
    const g = postGrid(side), other = postGrid(side === 'A' ? 'B' : 'A');
    const holeR = aa(S.post.dia / 2) + aa(S.post.gap), cell = aa(1), R = Math.ceil(holeR * 1.4 / cell);
    const out = [];
    for (const [k] of g) {
      const a = k.split(',').map(Number);
      const x = (a[0] + 0.5) * cell, y = (a[1] + 0.5) * cell;
      const s = postSite(side, x, y);
      if (!s) continue;
      let nb = Infinity, oLo = Infinity, oHi = -Infinity;
      for (let i = a[0] - R; i <= a[0] + R; i++) for (let j = a[1] - R; j <= a[1] + R; j++) {
        if (Math.hypot((i + 0.5) * cell - x, (j + 0.5) * cell - y) > holeR) continue;
        const q = g.get(i + ',' + j);
        if (q && !(i === a[0] && j === a[1]) && q.min < nb) nb = q.min;
        const o = other.get(i + ',' + j);
        if (o) { if (o.min < oLo) oLo = o.min; if (o.max > oHi) oHi = o.max; }
      }
      if (!isFinite(nb) || nb <= s.low + 1e-9) continue;              // not a local low
      s.room = (s.top - s.floor) * S.scale;                           // material above the bore floor, mm
      s.clear = !(isFinite(oLo) && oLo < s.floor && oHi > s.low);     // the other half is not in the way
      s.over = isFinite(oLo) && oHi > s.floor;                        // the other half hangs above the post
      out.push(s);
    }
    return out;
  }
  // The default arrangement: one post per half, mirrored across the cut, at similar heights and
  // well inside the plate. Scored over every usable spot of both halves.
  function postAutoPair() {
    const n = splitN(), l = Math.hypot(n.x, n.y) || 1, nx = n.x / l, ny = n.y / l, k = S.scale;
    const baseR = aa(S.post.baseDia / 2), postR = aa(S.post.dia / 2);
    const A = postSites('A').filter((s) => s.clear && s.room >= 1);
    const B = postSites('B').filter((s) => s.clear && s.room >= 1);
    let best = null;
    for (const a of A) for (const b of B) {
      const vx = b.x - a.x, vy = b.y - a.y, L = Math.hypot(vx, vy) * k;         // post spacing, mm
      if (L < 2 * postR * k + 3) continue;                                      // the posts would touch
      const align = (vx * nx + vy * ny) / (L / k);
      if (align <= 0) continue;                                                  // B has to sit on the +n side
      if (baseR * k - L / 2 - postR * k < 3) continue;                           // keep a rim around both posts
      const top = Math.min(postLowestUnder((a.x + b.x) / 2, (a.y + b.y) / 2, baseR), a.low, b.low);
      const la = (a.floor - top) * k, lb = (b.floor - top) * k;
      if (la <= 0 || lb <= 0) continue;
      const cost = 0.35 * Math.abs(a.floor - b.floor) * k + 2 * (1 - align) + 0.03 * L + 0.05 * Math.max(la, lb) + (a.over ? 0.5 : 0) + (b.over ? 0.5 : 0);
      if (!best || cost < best.cost) best = { a, b, cost, align, L };
    }
    return best;
  }
  let postGridCache = { key: '', A: null, B: null }, postAutoCache = { key: '', val: null }, postPlanCache = { key: '', val: null };
  function postParamKey(withPos) {
    const p = S.post, n = splitN();
    const k = [p.dia, p.depth, p.gap, p.baseDia, p.baseThk, S.scale, n.x.toFixed(4), n.y.toFixed(4), n.z.toFixed(4), splitD().toFixed(3)].join('|');
    if (!withPos) return k;
    const pos = (s) => (s ? s.x.toFixed(2) + ',' + s.y.toFixed(2) : '');
    return k + '|' + pos(p.pos.A) + '|' + pos(p.pos.B);
  }
  function postAuto() {
    const key = postParamKey(false);
    if (postAutoCache.key !== key) postAutoCache = { key, val: postAutoPair() };
    return postAutoCache.val;
  }
  // a coarse grid of the skin of one half: cell -> {min, max}
  function postGrid(side) {
    const n = splitN(), key = [n.x.toFixed(4), n.y.toFixed(4), n.z.toFixed(4), splitD().toFixed(3), S.scale].join('|');
    if (postGridCache.key !== key) postGridCache = { key, A: buildPostGrid('A'), B: buildPostGrid('B') };
    return postGridCache[side];
  }
  function buildPostGrid(side) {
    const n = splitN(), d = splitD();
    const xyz = REC.geo.attributes.position.array, cell = aa(1);
    const g = new Map();
    for (let i = 0; i < xyz.length; i += 3) {
      const s = xyz[i] * n.x + xyz[i + 1] * n.y + xyz[i + 2] * n.z - d;
      if (side === 'A' ? s > 0 : s < 0) continue;
      const key = Math.floor(xyz[i] / cell) + ',' + Math.floor(xyz[i + 1] / cell);
      const e = g.get(key);
      if (!e) g.set(key, { min: xyz[i + 2], max: xyz[i + 2] });
      else { if (xyz[i + 2] < e.min) e.min = xyz[i + 2]; if (xyz[i + 2] > e.max) e.max = xyz[i + 2]; }
    }
    return g;
  }
  // clearance between the top of a post and the other half hanging above it, mm (0 = nothing above)
  function postOverhead(side, anchor) {
    const other = postGrid(side === 'A' ? 'B' : 'A');
    const holeR = aa(S.post.dia / 2) + aa(S.post.gap), cell = aa(1), R = Math.ceil(holeR / cell);
    const a0 = Math.floor(anchor.pole.x / cell), b0 = Math.floor(anchor.pole.y / cell);
    let lo = Infinity;
    for (let i = a0 - R; i <= a0 + R; i++) for (let j = b0 - R; j <= b0 + R; j++) {
      if (Math.hypot((i + 0.5) * cell - anchor.pole.x, (j + 0.5) * cell - anchor.pole.y) > holeR) continue;
      const o = other.get(i + ',' + j);
      if (o && o.min < lo) lo = o.min;
    }
    return isFinite(lo) && lo > anchor.floor ? (lo - anchor.floor) * S.scale : 0;
  }
  // the lowest skin (of either half) under a disc of radius r around (x,y)
  function postLowestUnder(x, y, r) {
    const xyz = REC.geo.attributes.position.array, r2 = r * r;
    let z = Infinity;
    for (let i = 0; i < xyz.length; i += 3) {
      const dx = xyz[i] - x, dy = xyz[i + 1] - y;
      if (dx * dx + dy * dy > r2) continue;
      if (xyz[i + 2] < z) z = xyz[i + 2];
    }
    return isFinite(z) ? z : 0;
  }
  function postAnchorOf(s, picked) {
    return { pole: V3(s.x, s.y, s.low), rise: s.rise, mouth: s.mouth, floor: s.floor, picked: !!picked,
      out: POST_AXIS.clone().negate(), inward: POST_AXIS.clone() };
  }
  // the lowest point of a half, used when no arrangement fits
  function postLowestSite(side) {
    const n = splitN(), d = splitD(), xyz = REC.geo.attributes.position.array;
    let bx = 0, by = 0, bz = Infinity;
    for (let i = 0; i < xyz.length; i += 3) {
      const s = xyz[i] * n.x + xyz[i + 1] * n.y + xyz[i + 2] * n.z - d;
      if (side === 'A' ? s > 0 : s < 0) continue;
      if (xyz[i + 2] < bz) { bz = xyz[i + 2]; bx = xyz[i]; by = xyz[i + 1]; }
    }
    if (!isFinite(bz)) { bx = 0; by = 0; bz = 0; }
    return postSite(side, bx, by) || { x: bx, y: by, low: bz, mouth: bz, rise: 0, top: bz, floor: bz + aa(S.post.depth) };
  }
  // the post of one half: a hand picked spot, else the automatic arrangement, else the lowest point
  function postAnchor(side) {
    const pick = S.post.pos && S.post.pos[side];
    if (pick) { const s = postSite(side, pick.x, pick.y); if (s) return postAnchorOf(s, true); }
    const auto = postAuto();
    if (auto) return postAnchorOf(side === 'A' ? auto.a : auto.b, false);
    return postAnchorOf(postLowestSite(side), false);
  }
  // The shared plan: one plate with two posts. The plate top sits as high as the skin under its
  // footprint allows, so the plate never touches the model.
  function postPlan() {
    const key = postParamKey(true);
    if (postPlanCache.key === key && postPlanCache.val) return postPlanCache.val;
    const A = postAnchor('A'), B = postAnchor('B');
    const baseR = aa(S.post.baseDia / 2), postR = aa(S.post.dia / 2), depth = aa(S.post.depth);
    const C = new T.Vector3((A.pole.x + B.pole.x) / 2, (A.pole.y + B.pole.y) / 2, 0);
    const top = Math.min(postLowestUnder(C.x, C.y, baseR), A.pole.z, B.pole.z);
    const bottom = top - aa(S.post.baseThk);
    const posts = {};
    for (const side of ['A', 'B']) {
      const a = side === 'A' ? A : B;
      posts[side] = { anchor: a, floor: a.floor, len: a.floor - top };
    }
    const spread = Math.hypot(B.pole.x - A.pole.x, B.pole.y - A.pole.y) * S.scale;
    const plan = { A, B, C, baseR, postR, depth, top, bottom, posts, spread,
      rim: baseR * S.scale - spread / 2 - postR * S.scale,       // plate margin outside the posts, mm
      auto: postAuto() };
    postPlanCache = { key, val: plan };
    return plan;
  }
  // the export frame with posts: the model keeps its own orientation and +Z stays up
  function postFrame() {
    return { X: AX.X.clone(), Y: AX.Y.clone(), Z: AX.Z.clone() };
  }
  // Sutherland-Hodgman clip against the half space {p : n.p <= d}; returns both sides.
  // hits collects the edge crossings created by the clip.
  function clipBoth(poly, n, d, hits) {
    const inn = [], out = [];
    const m = poly.length;
    for (let i = 0; i < m; i++) {
      const a = poly[i], b = poly[(i + 1) % m];
      const da = n.x * a[0] + n.y * a[1] + n.z * a[2] - d;
      const db = n.x * b[0] + n.y * b[1] + n.z * b[2] - d;
      const aIn = da <= 0, bIn = db <= 0;
      if (aIn) inn.push(a); else out.push(a);
      if (aIn !== bIn) {
        const t = da / (da - db);
        const p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
        inn.push(p); out.push(p);
        if (hits) hits.push(p);
      }
    }
    return { inn, out };
  }
  function fanEmit(out, poly) {
    for (let i = 1; i + 1 < poly.length; i++) {
      const a = poly[0], b = poly[i], c = poly[i + 1];
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (Math.abs(nx) + Math.abs(ny) + Math.abs(nz) < 1e-14) continue;
      out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    }
  }
  function triNrm(t, o) {
    const ax = t[o], ay = t[o + 1], az = t[o + 2];
    const ux = t[o + 3] - ax, uy = t[o + 4] - ay, uz = t[o + 5] - az;
    const vx = t[o + 6] - ax, vy = t[o + 7] - ay, vz = t[o + 8] - az;
    return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  }
  function swapVerts(t, o, i, j) {
    for (let c = 0; c < 3; c++) { const q = t[o + i * 3 + c]; t[o + i * 3 + c] = t[o + j * 3 + c]; t[o + j * 3 + c] = q; }
  }

  // Drill a blind hole into a half: everything inside a polygonal cylinder is removed and the
  // wall plus a flat bottom are rebuilt, so the post fits into it.
  function drillPostHole(tris, anchor, holeR, depth) {
    const B = postBasis(anchor.inward), u = B.u, e1 = B.e1, e2 = B.e2, pole = anchor.pole;
    const uPole = u.dot(pole), NS = POST_NS, out = [];
    const poly2 = [];
    for (let i = 0; i < NS; i++) { const a = i / NS * Math.PI * 2; poly2.push([Math.cos(a) * holeR, Math.sin(a) * holeR]); }
    const planes = [];
    planes.push({ n: u, d: uPole + depth, face: -1, radial: false });   // the depth cut comes first
    for (let i = 0; i < NS; i++) {
      const p0 = poly2[i], p1 = poly2[(i + 1) % NS];
      let nx = p1[1] - p0[1], ny = -(p1[0] - p0[0]);
      const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
      const n3 = new T.Vector3().addScaledVector(e1, nx).addScaledVector(e2, ny);
      planes.push({ n: n3, d: n3.dot(pole) + nx * p0[0] + ny * p0[1], face: i, radial: true });
    }
    const faceHits = new Array(NS);
    const nT = tris.length / 9;
    for (let t = 0; t < nT; t++) {
      const o = t * 9;
      const P = [[tris[o], tris[o + 1], tris[o + 2]], [tris[o + 3], tris[o + 4], tris[o + 5]], [tris[o + 6], tris[o + 7], tris[o + 8]]];
      let uMin = Infinity, rMin = Infinity;
      for (const p of P) {
        const dx = p[0] - pole.x, dy = p[1] - pole.y, dz = p[2] - pole.z;
        const du = dx * u.x + dy * u.y + dz * u.z;
        const r = Math.hypot(dx - du * u.x, dy - du * u.y, dz - du * u.z);
        if (du < uMin) uMin = du;
        if (r < rMin) rMin = r;
      }
      if (uMin > depth || rMin > holeR) { fanEmit(out, P); continue; }
      // Keep everything outside the cylinder. T \ K is peeled off one convex piece per
      // half space, so the pieces stay disjoint and the surface stays watertight.
      let R = P;
      for (const pl of planes) {
        if (R.length < 3) break;
        const h = pl.radial ? (faceHits[pl.face] || (faceHits[pl.face] = [])) : null;
        const c = clipBoth(R, pl.n, pl.d, h);
        if (c.out.length >= 3) fanEmit(out, c.out);
        R = c.inn;
      }
      // R is the part inside the cylinder: it is replaced by the wall and the flat bottom
    }
    // hole wall: the strip where the surface met the cylinder
    for (let i = 0; i < NS; i++) {
      const hits = faceHits[i];
      if (!hits || hits.length < 2) continue;
      const p0 = poly2[i], p1 = poly2[(i + 1) % NS];
      const ex = p1[0] - p0[0], ey = p1[1] - p0[1], el = ex * ex + ey * ey;
      const items = [];
      for (const p of hits) {
        const dx = p[0] - pole.x, dy = p[1] - pole.y, dz = p[2] - pole.z;
        const du = dx * u.x + dy * u.y + dz * u.z;
        const rx = dx - du * u.x, ry = dy - du * u.y, rz = dz - du * u.z;
        const r1 = rx * e1.x + ry * e1.y + rz * e1.z, r2 = rx * e2.x + ry * e2.y + rz * e2.z;
        const t = ((r1 - p0[0]) * ex + (r2 - p0[1]) * ey) / el;
        if (t < -1e-6 || t > 1 + 1e-6) continue;               // crossing outside this face
        if (du > depth - 1e-6) continue;                       // crossing on the depth cut, not on the surface
        items.push({ p, r1, r2, t });
      }
      items.sort((a, b) => a.t - b.t);
      const chain = [];
      for (const it of items) {
        const last = chain[chain.length - 1];
        if (last && Math.abs(last.t - it.t) < 1e-6) continue;
        chain.push(it);
      }
      for (let k = 0; k + 1 < chain.length; k++) {
        const ca = chain[k], cb = chain[k + 1];
        const a = ca.p, b = cb.p;
        // the bottom of the wall sits on the flat bottom disc: same radius, depth below the pole
        const a2 = [pole.x + e1.x * ca.r1 + e2.x * ca.r2 + u.x * depth, pole.y + e1.y * ca.r1 + e2.y * ca.r2 + u.y * depth, pole.z + e1.z * ca.r1 + e2.z * ca.r2 + u.z * depth];
        const b2 = [pole.x + e1.x * cb.r1 + e2.x * cb.r2 + u.x * depth, pole.y + e1.y * cb.r1 + e2.y * cb.r2 + u.y * depth, pole.z + e1.z * cb.r1 + e2.z * cb.r2 + u.z * depth];
        const mid = [(a[0] + b[0] + b2[0] + a2[0]) / 4, (a[1] + b[1] + b2[1] + a2[1]) / 4, (a[2] + b[2] + b2[2] + a2[2]) / 4];
        const dx = mid[0] - pole.x, dy = mid[1] - pole.y, dz = mid[2] - pole.z;
        const du = dx * u.x + dy * u.y + dz * u.z;
        const rx = dx - du * u.x, ry = dy - du * u.y, rz = dz - du * u.z;
        const before = out.length;
        fanEmit(out, [a, b, b2]);
        fanEmit(out, [a, b2, a2]);
        if (out.length > before) {
          const n = triNrm(out, before);
          if (n[0] * rx + n[1] * ry + n[2] * rz > 0) { swapVerts(out, before, 1, 2); swapVerts(out, before + 9, 1, 2); }
        }
      }
    }
    // hole bottom: flat disc at the far end
    const bot = poly2.map((p) => {
      const q = pole.clone().addScaledVector(e1, p[0]).addScaledVector(e2, p[1]).addScaledVector(u, depth);
      return [q.x, q.y, q.z];
    });
    const bt = [];
    fanEmit(bt, bot);
    for (let i = 0; i < bt.length; i += 9) {
      const n = triNrm(bt, i);
      if (n[0] * u.x + n[1] * u.y + n[2] * u.z > 0) swapVerts(bt, i, 1, 2);
    }
    for (let i = 0; i < bt.length; i++) out.push(bt[i]);
    return out;
  }
  // the post: a round base plate with a tapered pin standing on it
  function buildPostPart(anchor, postR, uBase, uBaseTop, uTip, baseR) {
    const B = postBasis(anchor.inward), u = B.u, e1 = B.e1, e2 = B.e2, pole = anchor.pole, NS = POST_NS;
    const top = Math.max(uTip, uBaseTop + 0.01);
    const ch = Math.min(aa(0.3), postR * 0.5, (top - uBaseTop) * 0.3);        // lead-in chamfer
    const prof = [[uBase, 0], [uBase, baseR], [uBaseTop, baseR], [uBaseTop, postR - ch], [uBaseTop + ch, postR], [top, postR], [top, 0]];
    const at = (uu, rr, a) => {
      const c = Math.cos(a) * rr, s = Math.sin(a) * rr;
      return [pole.x + e1.x * c + e2.x * s + u.x * uu, pole.y + e1.y * c + e2.y * s + u.y * uu, pole.z + e1.z * c + e2.z * s + u.z * uu];
    };
    const out = [];
    for (let i = 0; i + 1 < prof.length; i++) {
      const u0 = prof[i][0], r0 = prof[i][1], u1 = prof[i + 1][0], r1 = prof[i + 1][1];
      const du = u1 - u0, dr = r1 - r0, nl = Math.hypot(du, dr) || 1;
      const nu = -dr / nl, nr = du / nl;
      for (let k = 0; k < NS; k++) {
        const a0 = k / NS * Math.PI * 2, a1 = (k + 1) / NS * Math.PI * 2, am = (a0 + a1) / 2;
        const A = at(u0, r0, a0), Bp = at(u0, r0, a1), C = at(u1, r1, a1), D = at(u1, r1, a0);
        const ca = Math.cos(am), sa = Math.sin(am);
        const want = [u.x * nu + (e1.x * ca + e2.x * sa) * nr, u.y * nu + (e1.y * ca + e2.y * sa) * nr, u.z * nu + (e1.z * ca + e2.z * sa) * nr];
        const before = out.length;
        fanEmit(out, [A, Bp, C]);
        fanEmit(out, [A, C, D]);
        if (out.length > before) {
          const n = triNrm(out, before);
          if (n[0] * want[0] + n[1] * want[1] + n[2] * want[2] < 0) { swapVerts(out, before, 1, 2); swapVerts(out, before + 9, 1, 2); }
        }
      }
    }
    return out;
  }

  function trisToGeometry(tris) {
    const g = new T.BufferGeometry();
    const pos = new Float32Array(tris.length);
    for (let i = 0; i < tris.length; i++) pos[i] = tris[i];
    g.setAttribute('position', new T.BufferAttribute(pos, 3));
    g.computeVertexNormals();
    return g;
  }
  function initPostAssets() {
    POST.mat = new T.MeshStandardMaterial({ color: 0xffb224, roughness: 0.45, metalness: 0.15, transparent: true, opacity: 0.42, side: T.DoubleSide });
    POST.ringMat = new T.MeshBasicMaterial({ color: 0xffb224, transparent: true, opacity: 0.85, depthTest: false, side: T.DoubleSide });
    POST.markMat = new T.MeshBasicMaterial({ color: 0x39d0ff, transparent: true, opacity: 0.95, depthTest: false });
  }
  function clearPostPreview() {
    if (POST.base) { scene.remove(POST.base.mesh); POST.base.mesh.geometry.dispose(); POST.base = null; }
    if (POST.marks) { for (const m of POST.marks) { scene.remove(m); m.geometry.dispose(); } POST.marks = null; }
    for (const k of ['A', 'B']) {
      if (!POST[k]) continue;
      scene.remove(POST[k].ring); POST[k].ring.geometry.dispose();
      POST[k] = null;
    }
  }

  // a vertical cylinder (axis +Z) between two levels, with optional caps
  function vCyl(cx, cy, r, u0, u1, ns, capTop, capBot, out) {
    for (let k = 0; k < ns; k++) {
      const a0 = k / ns * Math.PI * 2, a1 = (k + 1) / ns * Math.PI * 2, am = (a0 + a1) / 2;
      const A = [cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, u0];
      const Bp = [cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, u0];
      const Cc = [cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, u1];
      const D = [cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, u1];
      const before = out.length;
      fanEmit(out, [A, Bp, Cc]);
      fanEmit(out, [A, Cc, D]);
      if (out.length > before) {
        const n = triNrm(out, before);
        if (n[0] * Math.cos(am) + n[1] * Math.sin(am) < 0) { swapVerts(out, before, 1, 2); swapVerts(out, before + 9, 1, 2); }
      }
    }
    if (capTop) {
      const c0 = out.length;
      for (let k = 0; k < ns; k++) {
        const a0 = k / ns * Math.PI * 2, a1 = (k + 1) / ns * Math.PI * 2;
        fanEmit(out, [[cx, cy, u1], [cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, u1], [cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, u1]]);
      }
      for (let i = c0; i < out.length; i += 9) if (triNrm(out, i)[2] < 0) swapVerts(out, i, 1, 2);
    }
    if (capBot) {
      const c0 = out.length;
      for (let k = 0; k < ns; k++) {
        const a0 = k / ns * Math.PI * 2, a1 = (k + 1) / ns * Math.PI * 2;
        fanEmit(out, [[cx, cy, u0], [cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, u0], [cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, u0]]);
      }
      for (let i = c0; i < out.length; i += 9) if (triNrm(out, i)[2] > 0) swapVerts(out, i, 1, 2);
    }
  }
  // The plate top: a disc with one circular hole per post. The holes are cut with a polar fan:
  // a sector either reaches the rim or runs into a hole, where the near and far intersections
  // with the hole circle rebuild the missing rim.
  function baseTopFace(C, R, holes, z, out) {
    const N = 96, angs = [];
    for (let i = 0; i < N; i++) angs.push(i / N * Math.PI * 2);
    for (const h of holes) {
      const dx = h.x - C.x, dy = h.y - C.y, dist = Math.hypot(dx, dy);
      if (dist <= h.r * 1.001) continue;
      const base = Math.atan2(dy, dx), half = Math.asin(Math.min(0.999, h.r / dist)), tw = 2 * Math.PI;
      angs.push(((base - half) % tw + tw) % tw, ((base + half) % tw + tw) % tw);
    }
    angs.sort((a, b) => a - b);
    const list = [];
    for (const a of angs) if (!list.length || a - list[list.length - 1] > 1e-9) list.push(a);
    const ray = (a, h) => {
      const ux = Math.cos(a), uy = Math.sin(a);
      const fx = h.x - C.x, fy = h.y - C.y;
      const b = fx * ux + fy * uy, c = fx * fx + fy * fy - h.r * h.r;
      const disc = b * b - c;
      if (disc < 0) return { near: b, far: b };              // tangent ray: the touch point
      const s = Math.sqrt(disc);
      return { near: b - s, far: b + s };
    };
    const rim = (a) => [C.x + Math.cos(a) * R, C.y + Math.sin(a) * R];
    for (let i = 0; i < list.length; i++) {
      const a0 = list[i], a1 = list[(i + 1) % list.length];
      let am = (a0 + a1) / 2;
      if (a1 < a0) am += Math.PI;
      let hit = null;
      for (const h of holes) { const r = ray(am, h); if (r.far - r.near > 1e-9 && r.near > 1e-9) { hit = { h, r }; break; } }
      const o0 = rim(a0), o1 = rim(a1);
      if (!hit) {
        fanEmit(out, [[C.x, C.y, z], [o0[0], o0[1], z], [o1[0], o1[1], z]]);
        continue;
      }
      const h = hit.h, r0 = ray(a0, h), r1 = ray(a1, h);
      const i0 = [C.x + Math.cos(a0) * r0.near, C.y + Math.sin(a0) * r0.near];
      const i1 = [C.x + Math.cos(a1) * r1.near, C.y + Math.sin(a1) * r1.near];
      const f0 = [C.x + Math.cos(a0) * r0.far, C.y + Math.sin(a0) * r0.far];
      const f1 = [C.x + Math.cos(a1) * r1.far, C.y + Math.sin(a1) * r1.far];
      fanEmit(out, [[C.x, C.y, z], [i0[0], i0[1], z], [i1[0], i1[1], z]]);
      fanEmit(out, [[f0[0], f0[1], z], [o0[0], o0[1], z], [o1[0], o1[1], z]]);
      fanEmit(out, [[f0[0], f0[1], z], [o1[0], o1[1], z], [f1[0], f1[1], z]]);
    }
  }
  // the merged base: a round plate with the two posts standing on it
  function buildBasePart(plan) {
    const out = [], C = plan.C, R = plan.baseR, T = plan.top, B = plan.bottom, NS = 64;
    for (let k = 0; k < NS; k++) {                            // bottom face
      const a0 = k / NS * Math.PI * 2, a1 = (k + 1) / NS * Math.PI * 2;
      fanEmit(out, [[C.x, C.y, B], [C.x + Math.cos(a1) * R, C.y + Math.sin(a1) * R, B], [C.x + Math.cos(a0) * R, C.y + Math.sin(a0) * R, B]]);
    }
    vCyl(C.x, C.y, R, B, T, NS, false, false, out);          // outer wall
    const holes = [];
    for (const side of ['A', 'B']) {
      const p = plan.posts[side].anchor.pole;
      holes.push({ x: p.x, y: p.y, r: plan.postR });
    }
    baseTopFace(C, R, holes, T, out);                        // plate top with a hole per post
    for (const side of ['A', 'B']) {                          // the two posts
      const p = plan.posts[side], a = p.anchor.pole;
      vCyl(a.x, a.y, plan.postR, T, p.floor, POST_NS, true, false, out);
    }
    return out;
  }
  function updatePostPreview() {
    clearPostPreview();
    if (!S.post.on || !REC.geo) return;
    const plan = postPlan();
    const mesh = new T.Mesh(trisToGeometry(buildBasePart(plan)), POST.mat);
    mesh.renderOrder = 40; mesh.frustumCulled = false;
    scene.add(mesh);
    POST.base = { mesh };
    for (const side of ['A', 'B']) {
      const a = plan.posts[side].anchor;
      const ring = new T.Mesh(new T.RingGeometry(plan.postR, plan.postR + aa(S.post.gap) + aa(0.4), 48), POST.ringMat);
      ring.position.set(a.pole.x, a.pole.y, plan.top);                   // the foot of the post on the plate
      ring.quaternion.setFromUnitVectors(AX.Z, a.inward);
      ring.renderOrder = 41;
      scene.add(ring);
      POST[side] = { ring };
    }
    // while picking, show every spot of that half where a post actually fits
    const ps = S.pick === 'postA' ? 'A' : S.pick === 'postB' ? 'B' : null;
    if (ps) {
      POST.marks = [];
      for (const s of postSites(ps)) {
        if (!s.clear || s.room < 1) continue;
        const m = new T.Mesh(new T.SphereGeometry(aa(0.7), 12, 8), POST.markMat);
        m.position.set(s.x, s.y, s.mouth);
        m.renderOrder = 42;
        scene.add(m);
        POST.marks.push(m);
      }
    }
  }
  // Half geometry with the matching bore, in the export frame of the merged base.
  function buildHalfExport(side) {
    const h = buildHalf(side, { holes: S.holes });
    const res = { half: h, anchor: null, holeR: 0, depth: 0, baseZ: 0 };
    let plan = null;
    if (S.post.on) {
      plan = postPlan();
      const a = plan.posts[side].anchor;
      res.anchor = a;
      const holeR = plan.postR + aa(S.post.gap);
      h.tris = drillPostHole(h.tris, a, holeR, a.rise + plan.depth);
      res.holeR = holeR; res.depth = plan.depth; res.baseZ = plan.bottom;
    }
    const f = S.post.on ? postFrame() : orientFrame(side, S.faceDown);
    frameApply(h.tris, f);
    const bb = frameBounds(h.tris);
    // with posts the halves keep the origin of the shared base, so they stay aligned on the bed
    const dx = S.post.on ? -plan.C.x : -(bb.min[0] + bb.max[0]) / 2;
    const dy = S.post.on ? -plan.C.y : -(bb.min[1] + bb.max[1]) / 2;
    const dz = S.post.on ? -plan.bottom : -bb.min[2];         // the base plate rests on the bed
    shiftTris(h.tris, dx, dy, dz);
    return res;
  }
  // material left under the hole bottom, read from the receptor distance field
  function postFloorCheck(side) {
    if (!S.post.on) return null;
    const anchor = postAnchor(side);
    const depth = aa(S.post.depth), dR = aa(S.pocketOffset);
    const p = anchor.pole.clone().addScaledVector(anchor.inward, anchor.rise + depth);
    return SDFR.at(p.x, p.y, p.z) + dR;
  }

  // ------------------------------------------------------------------ imports
  let importsDirty = true;
  function applyImport(im) {
    im.obj.scale.setScalar(im.k);
    im.obj.position.set(im.t[0], im.t[1], im.t[2]);
    im.obj.rotation.set(im.r[0] * DEG, im.r[1] * DEG, im.r[2] * DEG);
    im.obj.visible = im.visible;
  }
  function renderImports() {
    if (!importsDirty) return;
    importsDirty = false;
    const list = $('#import-list');
    if (!S.imports.length) { list.innerHTML = ''; return; }
    list.innerHTML = S.imports.map((im) => {
      const field = (key, i, step) => '<input type="number" data-key="' + key + '" data-i="' + i + '" step="' + step + '" value="' + im[key][i] + '" aria-label="' + key + i + '">';
      return '<div class="mag" data-s="ok"><div class="mag-top"><span class="where">' + esc(im.name) + '</span>' +
        '<button data-act="vis" data-id="' + im.id + '">' + (im.visible ? '隐藏' : '显示') + '</button><button data-act="del" data-id="' + im.id + '" class="danger">删除</button></div>' +
        '<div class="mag-pos">尺寸 ' + dim3(im.dims.map((x) => x * im.k * S.scale)) + ' mm <button data-act="tolig" data-id="' + im.id + '">移到配体处</button></div>' +
        '<div class="imp-grid"><label>缩放<input type="number" data-key="k" step="0.01" value="' + num(im.k, 3) + '"></label>' +
        '<label>X<input type="number" data-key="t" data-i="0" step="0.5" value="' + im.t[0] + '"></label><label>Y<input type="number" data-key="t" data-i="1" step="0.5" value="' + im.t[1] + '"></label><label>Z<input type="number" data-key="t" data-i="2" step="0.5" value="' + im.t[2] + '"></label>' +
        '<label>RX<input type="number" data-key="r" data-i="0" step="5" value="' + im.r[0] + '"></label><label>RY<input type="number" data-key="r" data-i="1" step="5" value="' + im.r[1] + '"></label><label>RZ<input type="number" data-key="r" data-i="2" step="5" value="' + im.r[2] + '"></label></div></div>';
    }).join('');
  }
  async function importFiles(files) {
    for (const file of files) {
      try {
        const buf = await file.arrayBuffer(), ext = file.name.split('.').pop().toLowerCase();
        let obj;
        if (ext === 'stl') {
          let g = new T.STLLoader().parse(buf);
          g.deleteAttribute('normal');
          g = T.mergeVertices(g, 1e-4);
          g.computeVertexNormals();
          obj = new T.Mesh(g, null);
        } else if (ext === '3mf') {
          obj = new T.ThreeMFLoader().parse(buf);
        } else if (ext === 'obj') {
          obj = new T.OBJLoader().parse(new TextDecoder().decode(buf));
        } else {
          throw new Error('不支持的格式');
        }
        const mat = new T.MeshStandardMaterial({ color: new T.Color().setHSL((S.nextImp * 0.37) % 1, 0.55, 0.62), roughness: 0.55, metalness: 0.05 });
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
        const dims = new T.Box3().setFromObject(obj).getSize(V3()).toArray();
        const im = { id: S.nextImp++, name: file.name, obj, k: 1 / S.scale, t: [0, 0, 0], r: [0, 0, 0], dims, volume: Math.abs(vol), visible: true };
        applyImport(im);
        S.imports.push(im);
        scene.add(obj);
        importsDirty = true;
        flash('已导入 ' + file.name + '（按 1 单位 = ' + num(S.scale, 2) + ' mm 换算，可在下方调整）');
      } catch (err) {
        console.error(err);
        flash('导入失败：' + file.name + '（' + (err && err.message ? err.message : err) + '）');
      }
    }
    refresh();
  }

  // ------------------------------------------------------------------ screenshot + config
  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  }
  function screenshot() {
    render();
    const src = $('#gl'), w = src.width, h = src.height, k = w / src.clientWidth, bar = Math.round(44 * k);
    const c = document.createElement('canvas');
    c.width = w; c.height = h + bar;
    const g = c.getContext('2d');
    const grd = g.createRadialGradient(w / 2, h * 0.46, 0, w / 2, h * 0.46, Math.max(w, h) * 0.75);
    grd.addColorStop(0, '#343c48'); grd.addColorStop(1, '#0b0d10');
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
    g.drawImage(src, 0, 0);
    g.fillStyle = '#121519'; g.fillRect(0, h, w, bar);
    g.textBaseline = 'middle';
    g.fillStyle = '#ffb224'; g.font = '600 ' + Math.round(13 * k) + 'px sans-serif';
    g.fillText('6W63 · X77 装配检具', 14 * k, h + bar / 2);
    g.fillStyle = '#9ba3ae'; g.textAlign = 'right';
    g.fillText('1 Å = ' + num(S.scale, 2) + ' mm · 最小间隙 ' + sgn(stats.minClear, 2) + ' mm · ' + $('#v-path .v').textContent + ' · 磁铁 ' + S.magnets.length + ' 个', w - 14 * k, h + bar / 2);
    c.toBlob((b) => download(b, 'asm-6w63-x77.png'), 'image/png');
  }
  // binary STL from a flat triangle list (9 numbers per triangle, model units), written in millimetres
  function writeSTL(tris, k, name) {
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
    download(new Blob([buf], { type: 'model/stl' }), name);
    return nTri;
  }
  function exportSTL(which) {
    const geo = which === 'rec' ? REC.geo : LIG.geo, p = geo.attributes.position.array, idx = geo.index.array, nTri = idx.length / 3;
    const tris = new Float64Array(nTri * 9);
    for (let t = 0; t < nTri; t++) for (let c = 0; c < 3; c++) {
      const v = idx[3 * t + c] * 3, o = t * 9 + c * 3;
      tris[o] = p[v]; tris[o + 1] = p[v + 1]; tris[o + 2] = p[v + 2];
    }
    const tag = (which === 'rec' ? 'receptor_6w63' : 'ligand_x77') + '_fit_' + num(S.scale, 2) + 'mm-per-A';
    writeSTL(tris, S.scale, tag + '.stl');
    flash('已导出 ' + tag + '.stl（' + nTri + ' 个三角形，单位 mm）');
  }

  // One half of the receptor for the current split plane, with the cut face capped so the half is a closed solid.
  // The surface is clipped per triangle; every cut triangle leaves one segment on the plane, the segments chain
  // into closed loops (matched through the mesh edges they cut), and the loops are triangulated with earcut.
  function buildHalf(side, opts) {
    const n = splitN(), d = splitD(), sgn = side === 'A' ? 1 : -1;
    const V = REC.geo.attributes.position.array, idx = REC.geo.index.array, nV = REC.n, nT = idx.length / 3;
    const s = new Float64Array(nV);
    for (let i = 0; i < nV; i++) s[i] = sgn * (V[3 * i] * n.x + V[3 * i + 1] * n.y + V[3 * i + 2] * n.z - d);
    const cutIndex = new Map(), cutPos = [], out = [], segs = [];
    const getCut = (i, j) => {
      const lo = i < j ? i : j, hi = i < j ? j : i, key = lo * nV + hi;
      let c = cutIndex.get(key);
      if (c === undefined) {
        const t = s[lo] / (s[lo] - s[hi]), a = 3 * lo, b = 3 * hi;
        c = nV + cutPos.length / 3;
        cutPos.push(V[a] + (V[b] - V[a]) * t, V[a + 1] + (V[b + 1] - V[a + 1]) * t, V[a + 2] + (V[b + 2] - V[a + 2]) * t);
        cutIndex.set(key, c);
      }
      return c;
    };
    const emit = (a, b, c) => {
      for (const v of [a, b, c]) {
        if (v < nV) out.push(V[3 * v], V[3 * v + 1], V[3 * v + 2]);
        else { const q = 3 * (v - nV); out.push(cutPos[q], cutPos[q + 1], cutPos[q + 2]); }
      }
    };
    const P3 = (v) => (v < nV ? V3(V[3 * v], V[3 * v + 1], V[3 * v + 2]) : V3(cutPos[3 * (v - nV)], cutPos[3 * (v - nV) + 1], cutPos[3 * (v - nV) + 2]));
    for (let t = 0; t < nT; t++) {
      const a = idx[3 * t], b = idx[3 * t + 1], c = idx[3 * t + 2];
      const ia = s[a] <= 0, ib = s[b] <= 0, ic = s[c] <= 0, cnt = ia + ib + ic;
      if (cnt === 3) { emit(a, b, c); continue; }
      if (cnt === 0) continue;
      const vs = [a, b, c], ins = [ia, ib, ic], poly = [];
      let c0 = -1, c1 = -1;
      for (let k = 0; k < 3; k++) {
        if (ins[k]) poly.push(vs[k]);
        if (ins[k] !== ins[(k + 1) % 3]) { const cv = getCut(vs[k], vs[(k + 1) % 3]); poly.push(cv); if (c0 < 0) c0 = cv; else c1 = cv; }
      }
      for (let k = 1; k + 1 < poly.length; k++) emit(poly[0], poly[k], poly[k + 1]);
      if (c1 >= 0) segs.push(c0, c1);
    }
    // chain the cut segments into closed loops
    const nC = cutPos.length / 3, at = new Map();
    for (let i = 0; i < segs.length; i += 2) for (const v of [segs[i], segs[i + 1]]) {
      const l = at.get(v);
      if (l) l.push(i); else at.set(v, [i]);
    }
    const used = new Uint8Array(segs.length / 2), loops = [], open = [];
    for (let i = 0; i < segs.length; i += 2) {
      if (used[i >> 1]) continue;
      const start = segs[i], loop = [start];
      let prev = segs[i + 1], closed = false;
      used[i >> 1] = 1;
      for (let guard = 0; guard <= segs.length; guard++) {
        if (prev === start) { closed = true; break; }
        const l = at.get(prev), next = l && l.find((x) => !used[x >> 1]);
        if (next === undefined) break;
        used[next >> 1] = 1;
        loop.push(prev);
        prev = next === i ? segs[i] : (segs[next] === prev ? segs[next + 1] : segs[next]);
      }
      (closed ? loops : open).push(loop);
    }
    // magnet pockets on the cut face (optional): a circle on the plane, a wall and a flat bottom
    const [t1, t2] = planeBasis(n), o = REC.center, circles = [], skipped = [];
    if (opts && opts.holes) {
      const dR = aa(S.pocketOffset), inw = n.clone().multiplyScalar(-sgn), NS = 32, w = { pos: V3(), axis: V3() };
      for (const m of S.magnets) {
        if (m.host !== side) continue;
        magnetWorld(m, w, true);
        const den = n.dot(w.axis);
        if (Math.abs(den) < 1e-6) { skipped.push(m.id); continue; }
        const p = w.pos.clone().addScaledVector(w.axis, (d - n.dot(w.pos)) / den);        // hole axis ∩ cut plane
        const r = m.r + aa(S.holeGap), depth = aa(S.holeDepth);
        let ok = SDFR.at(p.x + inw.x * depth, p.y + inw.y * depth, p.z + inw.z * depth) + dR < -aa(0.2);
        for (let k = 0; k < 24 && ok; k++) {
          const a = k / 24 * Math.PI * 2, cx = Math.cos(a) * r, cy = Math.sin(a) * r;
          for (const t of [depth * 0.5, depth]) {
            if (SDFR.at(p.x + inw.x * t + t1.x * cx + t2.x * cy, p.y + inw.y * t + t1.y * cx + t2.y * cy, p.z + inw.z * t + t1.z * cx + t2.z * cy) + dR > -aa(0.2)) { ok = false; break; }
          }
        }
        if (!ok) { skipped.push(m.id); continue; }
        const rel = p.clone().sub(o);
        circles.push({ id: m.id, p, inw, r, depth, cu: rel.dot(t1), cw: rel.dot(t2), verts: [], pts: [] });
      }
      const bad = new Set();
      for (let i = 0; i < circles.length; i++) for (let j = i + 1; j < circles.length; j++) {
        if (Math.hypot(circles[i].cu - circles[j].cu, circles[i].cw - circles[j].cw) < circles[i].r + circles[j].r + 0.05) { bad.add(circles[i].id); bad.add(circles[j].id); }
      }
      for (let i = circles.length - 1; i >= 0; i--) if (bad.has(circles[i].id)) { skipped.push(circles[i].id); circles.splice(i, 1); }
      for (const c of circles) for (let k = 0; k < NS; k++) {
        const a = k / NS * Math.PI * 2, q = c.p.clone().addScaledVector(t1, Math.cos(a) * c.r).addScaledVector(t2, Math.sin(a) * c.r);
        c.verts.push(nV + cutPos.length / 3);
        c.pts.push(q);
        cutPos.push(q.x, q.y, q.z);
      }
    }
    // cap: 2D coordinates on the plane, nesting by point-in-polygon, earcut per outer loop with its holes
    const nAll = nV + cutPos.length / 3, uv = new Float64Array(cutPos.length / 3 * 2);
    for (let c = 0; c < cutPos.length / 3; c++) {
      const x = cutPos[3 * c] - o.x, y = cutPos[3 * c + 1] - o.y, z = cutPos[3 * c + 2] - o.z;
      uv[2 * c] = x * t1.x + y * t1.y + z * t1.z;
      uv[2 * c + 1] = x * t2.x + y * t2.y + z * t2.z;
    }
    const U = (v) => uv[2 * (v - nV)], W = (v) => uv[2 * (v - nV) + 1];      // loops hold global vertex ids, uv is indexed locally
    const inside = (px, py, loop) => {
      let c = false;
      for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
        const a = loop[i], b = loop[j], ay = W(a), by = W(b);
        if ((ay > py) !== (by > py) && px < (U(b) - U(a)) * (py - ay) / (by - ay) + U(a)) c = !c;
      }
      return c;
    };
    const depth = loops.map((L, i) => loops.reduce((acc, M, j) => (j !== i && inside(U(L[0]), W(L[0]), M) ? acc + 1 : acc), 0));
    const nearLoop = (c, loop) => {
      for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
        const ax = U(loop[j]), ay = W(loop[j]), dx = U(loop[i]) - ax, dy = W(loop[i]) - ay;
        const t = clamp(((c.cu - ax) * dx + (c.cw - ay) * dy) / (dx * dx + dy * dy || 1e-12), 0, 1);
        if (Math.hypot(c.cu - ax - dx * t, c.cw - ay - dy * t) < c.r + 0.05) return true;
      }
      return false;
    };
    for (const c of circles) {
      c.owner = loops.findIndex((L, i) => depth[i] % 2 === 0 && inside(c.cu, c.cw, L));
      if (c.owner < 0 || loops.some((L) => nearLoop(c, L))) { skipped.push(c.id); c.owner = -1; }
    }
    let capTris = 0, repaired = 0;
    const ekey = (a, b) => (a < b ? a * nAll + b : b * nAll + a), capEdges = new Map(), planar = [];
    const capTri = (a, b, c) => {
      planar.push(a, b, c);
      capTris++;
      for (const [p, q] of [[a, b], [b, c], [c, a]]) { const k = ekey(p, q), e = capEdges.get(k); if (e) e[0]++; else capEdges.set(k, [1, p, q]); }
    };
    for (let i = 0; i < loops.length; i++) {
      if (depth[i] % 2) continue;
      const outer = loops[i];
      const holes = loops.filter((L, j) => depth[j] === depth[i] + 1 && inside(U(L[0]), W(L[0]), outer));
      for (const c of circles) if (c.owner === i) holes.push(c.verts);
      // tiny deterministic jitter (1e-5 A) so that loops touching themselves become ordinary simple polygons
      const flat = outer.concat(...holes), v2 = (v) => new T.Vector2(U(v) + 1e-5 * Math.sin(v * 12.9898), W(v) + 1e-5 * Math.sin(v * 78.233));
      const faces = T.ShapeUtils.triangulateShape(outer.map(v2), holes.map((h) => h.map(v2)));
      for (const f of faces) {
        const a = flat[f[0]], b = flat[f[1]], c = flat[f[2]];
        const area = (U(b) - U(a)) * (W(c) - W(a)) - (U(c) - U(a)) * (W(b) - W(a));
        if ((area > 0) === (sgn > 0)) capTri(a, b, c); else capTri(a, c, b);
      }
    }
    // Where a loop pinches or touches itself earcut can drop a patch, which would leave the cap open.
    // Every interior edge must be used twice and every loop edge once: fill what is missing with fans.
    const loopEdges = new Set(), broken = [];
    for (const L of loops) for (let i = 0; i < L.length; i++) {
      const p = L[i], q = L[(i + 1) % L.length], k = ekey(p, q);
      loopEdges.add(k);
      if (!capEdges.has(k)) broken.push([p, q]);
    }
    for (const c of circles) for (let i = 0; i < c.verts.length; i++) loopEdges.add(ekey(c.verts[i], c.verts[(i + 1) % c.verts.length]));
    for (const [k, e] of capEdges) if (e[0] === 1 && !loopEdges.has(k)) broken.push([e[1], e[2]]);
    const adj = new Map();
    for (const [a, b] of broken) {
      if (!adj.has(a)) adj.set(a, []);
      if (!adj.has(b)) adj.set(b, []);
      adj.get(a).push(b); adj.get(b).push(a);
    }
    const seenV = new Set(), dR = aa(S.pocketOffset), inw = n.clone().multiplyScalar(-sgn);
    for (const s of adj.keys()) {
      if (seenV.has(s)) continue;
      const chain = [s];
      seenV.add(s);
      for (let cur = s; ;) {
        const nx = adj.get(cur).find((x) => !seenV.has(x));
        if (nx === undefined) break;
        seenV.add(nx); chain.push(nx); cur = nx;
      }
      // The patch is either solid material (cap it facing out) or a small cavity in the cross-section
      // (close it with a lid facing into the cavity); ask the distance field which one it is.
      const m3 = P3(chain[0]).add(P3(chain[1])).add(P3(chain[2])).multiplyScalar(1 / 3).addScaledVector(inw, 0.15);
      const want = SDFR.at(m3.x, m3.y, m3.z) + dR < 0 ? sgn : -sgn;
      for (let i = 1; i + 1 < chain.length; i++) {
        const a = chain[0], b = chain[i], c = chain[i + 1];
        const area = (U(b) - U(a)) * (W(c) - W(a)) - (U(c) - U(a)) * (W(b) - W(a));
        if ((area > 0) === (want > 0)) capTri(a, b, c); else capTri(a, c, b);
        repaired++;
      }
    }
    // Earcut can overlap triangles where the outline touches itself. A triangle whose centroid is deep in
    // the material (more than 0.5 A from any surface) must face out; triangles hugging the outline are left
    // as earcut wound them. (The winding is not propagated across shared edges: where two lobes of the
    // cross-section meet, both sides face out and run the shared edge in the same direction.)
    let flipped = 0;
    for (let i = 0; i < planar.length / 3; i++) {
      const a = planar[3 * i], b = planar[3 * i + 1], c = planar[3 * i + 2];
      const m3 = P3(a).add(P3(b)).add(P3(c)).multiplyScalar(1 / 3).addScaledVector(inw, 0.15);
      if (SDFR.at(m3.x, m3.y, m3.z) + dR < -0.5) {
        const facesOut = ((U(b) - U(a)) * (W(c) - W(a)) - (U(c) - U(a)) * (W(b) - W(a)) > 0) === (sgn > 0);
        if (!facesOut) { planar[3 * i + 1] = c; planar[3 * i + 2] = b; flipped++; }
      }
    }
    for (let i = 0; i < planar.length; i += 3) emit(planar[i], planar[i + 1], planar[i + 2]);
    // pocket walls (normals toward the hole axis) and flat bottoms (normal out of the solid)
    for (const c of circles) {
      const NS = c.verts.length, bot = [], axisMid = c.p.clone().addScaledVector(c.inw, c.depth * 0.5), outw = c.inw.clone().negate();
      for (let k = 0; k < NS; k++) { const q = c.pts[k].clone().addScaledVector(c.inw, c.depth); bot.push(nV + cutPos.length / 3); cutPos.push(q.x, q.y, q.z); }
      for (let k = 0; k < NS; k++) {
        const k2 = (k + 1) % NS, a = c.verts[k], b = bot[k], cc = bot[k2], dd = c.verts[k2];
        const A = P3(a), B = P3(b), C = P3(cc), D = P3(dd);
        const mid = A.clone().add(B).add(C).add(D).multiplyScalar(0.25);
        if (new T.Vector3().crossVectors(B.sub(A), C.sub(A)).dot(axisMid.clone().sub(mid)) > 0) { emit(a, b, cc); emit(a, cc, dd); } else { emit(a, cc, b); emit(a, dd, cc); }
      }
      for (let k = 1; k + 1 < NS; k++) {
        const A = P3(bot[0]), B = P3(bot[k]), C = P3(bot[k + 1]);
        if (new T.Vector3().crossVectors(B.sub(A), C.sub(A)).dot(outw) > 0) emit(bot[0], bot[k], bot[k + 1]); else emit(bot[0], bot[k + 1], bot[k]);
      }
    }
    return { tris: Float64Array.from(out), nTris: out.length / 9, loops: loops.length, open: open.length, capTris, repaired, flipped, segs: segs.length / 2, cutVerts: nC, holes: circles.length, skipped: Array.from(new Set(skipped)) };
  }
  // Orientation frame of an exported half: new +Z points from the cut face into the solid
  // (face down) or away from it (cut face up). Proper rotation, no mirroring.
  function orientFrame(side, faceDown) {
    const Z = splitN().multiplyScalar((side === 'A' ? -1 : 1) * (faceDown ? 1 : -1));
    let X = new T.Vector3().crossVectors(AX.Z, Z);
    if (X.length() < 1e-3) X = new T.Vector3().crossVectors(AX.Y, Z);
    X.normalize();
    const Y = new T.Vector3().crossVectors(Z, X);
    return { X, Y, Z };
  }
  function frameApply(tris, f) {
    for (let i = 0; i < tris.length; i += 3) {
      const x = tris[i], y = tris[i + 1], z = tris[i + 2];
      tris[i] = x * f.X.x + y * f.X.y + z * f.X.z;
      tris[i + 1] = x * f.Y.x + y * f.Y.y + z * f.Y.z;
      tris[i + 2] = x * f.Z.x + y * f.Z.y + z * f.Z.z;
    }
  }
  function frameBounds(tris) {
    const b = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    for (let i = 0; i < tris.length; i += 3) for (let a = 0; a < 3; a++) {
      const v = tris[i + a];
      if (v < b.min[a]) b.min[a] = v;
      if (v > b.max[a]) b.max[a] = v;
    }
    return b;
  }
  function shiftTris(tris, dx, dy, dz) {
    for (let i = 0; i < tris.length; i += 3) { tris[i] += dx; tris[i + 1] += dy; tris[i + 2] += dz; }
  }
  function exportHalf(side) {
    if (!S.split.on) { flash('先在“拆分”页启用拆分'); return; }
    const r = buildHalfExport(side);
    const h = r.half;
    const tag = 'receptor_6w63_half' + side + (S.holes ? '_holes' : '') + (S.post.on ? '_post' : '') + (S.faceDown && !S.post.on ? '_facedown' : '') + '_fit_' + num(S.scale, 2) + 'mm-per-A';
    writeSTL(h.tris, S.scale, tag + '.stl');
    flash('已导出 ' + tag + '.stl（' + (h.tris.length / 9) + ' 个三角形，' + (h.holes ? '含 ' + h.holes + ' 个磁铁孔' : '未打孔') + (S.post.on ? '，含 ⌀' + num(S.post.dia + 2 * S.post.gap, 2) + ' mm 立柱孔（深 ' + num(S.post.depth, 1) + ' mm）' : '') + (h.repaired ? '，切面自动修补 ' + h.repaired + ' 处' : '') +
      (h.skipped.length ? '；磁铁 #' + h.skipped.join('、#') + ' 的孔会穿透或重叠，未导出' : '') + (h.open ? '；有 ' + h.open + ' 条轮廓未闭合，请检查' : '') + '）');
  }
  function exportBase() {
    if (!S.split.on) { flash('先在“拆分”页启用拆分'); return; }
    if (!S.post.on) { flash('先启用“立柱与底座”'); return; }
    const plan = postPlan();
    const tris = buildBasePart(plan);
    frameApply(tris, postFrame());
    shiftTris(tris, -plan.C.x, -plan.C.y, -plan.bottom);
    const tag = 'post_base_double_dia' + num(S.post.dia, 1) + '_depth' + num(S.post.depth, 1) + '_' + num(S.scale, 2) + 'mm-per-A';
    writeSTL(tris, S.scale, tag + '.stl');
    flash('已导出 ' + tag + '.stl（底板 ⌀' + num(S.post.baseDia, 1) + ' × ' + num(S.post.baseThk, 1) + ' mm，立柱 ⌀' + num(S.post.dia, 1) + ' mm：A 高 ' + num(plan.posts.A.len * S.scale, 1) + ' mm / B 高 ' + num(plan.posts.B.len * S.scale, 1) + ' mm，底面落在 z=0，与两个半体同一坐标系）');
  }
  function exportConfig() {
    const n = splitN(), w = { pos: V3(), axis: V3() };
    const cfg = {
      format: 'asm-config-1',
      created: new Date().toISOString(),
      scale_mm_per_angstrom: S.scale,
      target_clearance_mm: S.target,
      fit: { ligand_scale: S.ligScale, ligand_offset_mm: S.ligOffset, pocket_offset_mm: S.pocketOffset },
      pose: { translate_mm: S.pose.t.slice(), rotate_deg: S.pose.r.slice() },
      holes: { depth_mm: S.holeDepth, gap_mm: S.holeGap, enabled: S.holes, face_down: S.faceDown },
      post: { enabled: S.post.on, dia_mm: S.post.dia, depth_mm: S.post.depth, gap_mm: S.post.gap, base_dia_mm: S.post.baseDia, base_thk_mm: S.post.baseThk, pos_a: S.post.pos.A ? [S.post.pos.A.x, S.post.pos.A.y, S.post.pos.A.z] : null, pos_b: S.post.pos.B ? [S.post.pos.B.x, S.post.pos.B.y, S.post.pos.B.z] : null },
      split: { enabled: S.split.on, normal: n.toArray().map((v) => +v.toFixed(5)), d_mm: +(splitD() * S.scale).toFixed(3), explode_mm: S.split.explode },
      ligand_centroid_angstrom: LIG.c.toArray(),
      magnets: S.magnets.map((m) => {
        magnetWorld(m, w);
        return { id: m.id, host: m.host, center_mm: w.pos.toArray().map((v) => +(v * S.scale).toFixed(3)), axis: w.axis.toArray().map((v) => +v.toFixed(4)), diameter_mm: S.magD, thickness_mm: S.magH, pole: m.pole };
      }),
      printer: { model: PRINTERS[S.printer][0], bed_mm: S.bed, nozzle_mm: S.nozzle },
    };
    download(new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' }), 'asm-config.json');
  }

  // ------------------------------------------------------------------ printer + config import
  function applyPrinter(key, bed) {
    S.printer = key;
    S.bed = bed.slice(0, 3);
    $('#s-printer').value = key;
    $('#custom-bed').hidden = key !== 'custom';
    $('#n-bx').value = S.bed[0]; $('#n-by').value = S.bed[1]; $('#n-bz').value = S.bed[2];
    $('#bed-hint').textContent = '打印床 ' + S.bed[0] + ' × ' + S.bed[1] + ' mm，最大高度 ' + S.bed[2] + ' mm';
    refreshBed(true);
  }

  // restore everything that exportConfig() writes
  function applyConfig(cfg) {
    if (!cfg || cfg.format !== 'asm-config-1') throw new Error('不是装配检具导出的配置文件');
    const val = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
    const vec = (a) => (Array.isArray(a) && a.length === 3 && a.every((v) => typeof v === 'number' && isFinite(v)) ? V3(a[0], a[1], a[2]) : null);
    S.scale = clamp(val(cfg.scale_mm_per_angstrom, S.scale), 0.3, 2.5);
    S.target = clamp(val(cfg.target_clearance_mm, S.target), 0.05, 0.6);
    const f = cfg.fit || {};
    S.ligScale = clamp(val(f.ligand_scale, 1), 0.7, 1);
    S.ligOffset = clamp(val(f.ligand_offset_mm, 0), 0, 1.5);
    S.pocketOffset = clamp(val(f.pocket_offset_mm, 0), 0, 2);
    const ps = cfg.pose || {};
    S.pose.t = [0, 1, 2].map((i) => clamp(val(Array.isArray(ps.translate_mm) ? ps.translate_mm[i] : 0, 0), -5, 5));
    S.pose.r = [0, 1, 2].map((i) => clamp(val(Array.isArray(ps.rotate_deg) ? ps.rotate_deg[i] : 0, 0), -180, 180));
    updatePose();
    const ho = cfg.holes || {};
    S.holeDepth = clamp(val(ho.depth_mm, S.holeDepth), 0.5, 8);
    S.holeGap = clamp(val(ho.gap_mm, S.holeGap), 0, 0.6);
    S.holes = ho.enabled !== false;
    S.faceDown = ho.face_down !== false;
    const po = cfg.post || {};
    if (typeof po.enabled === 'boolean') S.post.on = po.enabled;
    S.post.dia = clamp(val(po.dia_mm, S.post.dia), 2, 14);
    S.post.depth = clamp(val(po.depth_mm, S.post.depth), 0.5, 12);
    S.post.gap = clamp(val(po.gap_mm, S.post.gap), 0, 0.5);
    S.post.baseDia = clamp(val(po.base_dia_mm, S.post.baseDia), 15, 120);
    S.post.baseThk = clamp(val(po.base_thk_mm, S.post.baseThk), 1, 8);
    S.post.pos.A = Array.isArray(po.pos_a) && po.pos_a.length === 3 ? { x: po.pos_a[0], y: po.pos_a[1], z: po.pos_a[2] } : null;
    S.post.pos.B = Array.isArray(po.pos_b) && po.pos_b.length === 3 ? { x: po.pos_b[0], y: po.pos_b[1], z: po.pos_b[2] } : null;
    const sp = cfg.split || {}, nrm = vec(sp.normal);
    if (nrm && nrm.length() > 1e-6) {
      setSplitNormal(nrm.normalize());
      if (typeof sp.d_mm === 'number') S.split.off = clamp(sp.d_mm - LIG.c.dot(splitN()) * S.scale, -25, 25);
    }
    S.split.on = !!sp.enabled;
    S.split.explode = clamp(val(sp.explode_mm, 0), 0, 40);
    S.split.travel = 0;

    for (const m of S.magnets) scene.remove(m.group);
    S.magnets.length = 0;
    let first = true;
    for (const cm of Array.isArray(cfg.magnets) ? cfg.magnets : []) {
      const pos = vec(cm && cm.center_mm), axis = vec(cm && cm.axis);
      if (!pos || !axis || axis.length() < 1e-6) continue;
      const host = ['A', 'B', 'rec', 'lig'].includes(cm.host) ? cm.host : 'rec';
      const d = clamp(val(cm.diameter_mm, S.magD), 2, 12), h = clamp(val(cm.thickness_mm, S.magH), 1, 5);
      const keep = [S.magD, S.magH];
      S.magD = d; S.magH = h;
      if (first) { keep[0] = d; keep[1] = h; first = false; }
      pos.multiplyScalar(1 / S.scale);
      axis.normalize();
      let m;
      if (host === 'lig') {
        // undo the manual pose, then the fit: world = c + R*(bound - c) + T, bound = c + s*(base - c) - dL*axis
        const c = LIG.c, s = S.ligScale, dL = aa(S.ligOffset), R = LIG.poseR, T = LIG.poseT;
        const dx = pos.x - c.x - T[0], dy = pos.y - c.y - T[1], dz = pos.z - c.z - T[2];
        const bx = c.x + R[0] * dx + R[3] * dy + R[6] * dz, by = c.y + R[1] * dx + R[4] * dy + R[7] * dz, bz = c.z + R[2] * dx + R[5] * dy + R[8] * dz;
        const ax = R[0] * axis.x + R[3] * axis.y + R[6] * axis.z, ay = R[1] * axis.x + R[4] * axis.y + R[7] * axis.z, az = R[2] * axis.x + R[5] * axis.y + R[8] * axis.z;
        m = addMagnet('lig', V3(c.x + (bx + dL * ax - c.x) / s, c.y + (by + dL * ay - c.y) / s, c.z + (bz + dL * az - c.z) / s), V3(ax, ay, az));
      } else {
        m = addMagnet(host, pos, axis);
      }
      S.magD = keep[0]; S.magH = keep[1];
      m.pole = cm.pole === -1 ? -1 : 1;
      paintMagnet(m);
      if (host === 'A' || host === 'B') {
        const [t1, t2] = planeBasis(splitN()), rel = pos.clone().sub(LIG.c);
        m.uv = [rel.dot(t1), rel.dot(t2)];
      }
    }
    for (const a of S.magnets) {
      if (a.host !== 'A' || a.pair) continue;
      const b = S.magnets.find((x) => x.host === 'B' && !x.pair && Math.hypot(x.uv[0] - a.uv[0], x.uv[1] - a.uv[1]) < 0.05);
      if (b) { a.pair = b; b.pair = a; a.outer = 1; b.outer = -1; }
    }

    const pr = cfg.printer || {};
    if (Array.isArray(pr.bed_mm) && pr.bed_mm.length === 3 && pr.bed_mm.every((v) => typeof v === 'number' && v > 0)) {
      applyPrinter(Object.keys(PRINTERS).find((k) => PRINTERS[k][0] === pr.model) || 'custom', pr.bed_mm);
    }
    if ([0.2, 0.4, 0.6].includes(pr.nozzle_mm)) { S.nozzle = pr.nozzle_mm; $('#s-nozzle').value = String(pr.nozzle_mm); }
    refresh();
  }
  async function loadConfigFile(file) {
    try {
      applyConfig(JSON.parse(await file.text()));
      flash('已导入配置：1 Å = ' + num(S.scale, 2) + ' mm，磁铁 ' + S.magnets.length + ' 个' + (S.split.on ? '，已启用拆分' : ''));
    } catch (err) {
      console.warn(err);
      flash('导入配置失败：' + (err && err.message ? err.message : err));
    }
  }

  // ------------------------------------------------------------------ refresh + wiring
  function refresh() {
    updateFit();
    syncMaterials();
    applySplit();
    pathCheck();
    checkMagnets();
    syncUI();
    syncReadouts();
    syncPrint();
    syncFragments();
    updatePostPreview();
    renderMagnets();
    renderImports();
    requestRender();
  }

  let anim = null;
  function togglePlay() {
    const btn = $('#b-play');
    if (anim) { anim = null; btn.textContent = '▶ 播放装入'; return; }
    S.split.on = true;
    const top = 24;
    anim = { t0: performance.now(), steps: [[S.split.travel, top, 1300], [top, 0, 1900]] };
    btn.textContent = '■ 停止';
    refresh();
  }
  function tick(now) {
    controls.update();
    if (anim) {
      let u = (now - anim.t0) / anim.steps[0][2];
      if (u >= 1) { anim.steps.shift(); anim.t0 = now; u = 0; }
      if (!anim.steps.length) { anim = null; $('#b-play').textContent = '▶ 播放装入'; S.split.travel = 0; refresh(); }
      else { const [a, b, dur] = anim.steps[0]; S.split.travel = a + (b - a) * smooth(0, 1, u); refresh(); }
    }
    if (needsRender) render();
  }

  function solveFit(mode) {
    for (let it = 0; it < 8; it++) {
      updateFit();
      const need = S.target - stats.minClear;
      if (Math.abs(need) < 0.004) break;
      if (mode === 'pocket') S.pocketOffset = clamp(S.pocketOffset + need, 0, 2);
      else if (mode === 'lig') S.ligOffset = clamp(S.ligOffset + need * 1.15, 0, 1.5);
      else { S.pocketOffset = clamp(S.pocketOffset + need * 0.55, 0, 2); S.ligOffset = clamp(S.ligOffset + need * 0.55, 0, 1.5); }
    }
    refresh();
  }

  function initUI() {
    const on = (id, ev, fn) => $('#' + id).addEventListener(ev, fn);
    const rng = (id, fn) => on(id, 'input', (e) => { fn(parseFloat(e.target.value)); refresh(); });
    const chk = (id, fn) => on(id, 'change', (e) => { fn(e.target.checked); refresh(); });
    rng('r-scale', (v) => { S.scale = v; });
    rng('r-target', (v) => { S.target = v; });
    rng('r-poff', (v) => { S.pocketOffset = v; });
    rng('r-loff', (v) => { S.ligOffset = v; });
    rng('r-lscl', (v) => { S.ligScale = v; });
    rng('r-rec-op', (v) => { S.recOpacity = v; });
    rng('r-lig-op', (v) => { S.ligOpacity = v; });
    rng('r-stick', (v) => { S.stick = v; buildSkel(); });
    rng('r-az', (v) => { S.split.on = true; S.split.az = v; });
    rng('r-el', (v) => { S.split.on = true; S.split.el = v; });
    rng('r-off', (v) => { S.split.on = true; S.split.off = v; });
    rng('r-exp', (v) => { S.split.on = true; S.split.explode = v; });
    rng('r-trav', (v) => { S.split.on = true; S.split.travel = v; });
    rng('r-md', (v) => { S.magD = v; });
    rng('r-mh', (v) => { S.magH = v; });
    rng('r-hd', (v) => { S.holeDepth = v; });
    rng('r-hg', (v) => { S.holeGap = v; });
    chk('c-holes', (v) => { S.holes = v; });
    chk('c-facedown', (v) => { S.faceDown = v; });
    chk('c-rec', (v) => { S.showRec = v; });
    chk('c-lig', (v) => { S.showLig = v; });
    chk('c-skel', (v) => { S.showSkel = v; });
    chk('c-cav', (v) => { S.showCav = v; });
    chk('c-mag', (v) => { S.showMag = v; });
    chk('c-color', (v) => { S.showColor = v; });
    chk('c-bed', (v) => { S.showBed = v; });
    chk('c-axes', (v) => { S.showAxes = v; });
    chk('c-wire', (v) => { S.wire = v; });
    chk('c-split', (v) => { S.split.on = v; });
    chk('c-showa', (v) => { S.split.on = true; S.split.showA = v; });
    chk('c-showb', (v) => { S.split.on = true; S.split.showB = v; });

    on('b-auto-pocket', 'click', () => solveFit('pocket'));
    on('b-auto-half', 'click', () => solveFit('half'));
    on('b-auto-lig', 'click', () => solveFit('lig'));
    on('b-fit-reset', 'click', () => { S.ligScale = 1; S.ligOffset = 0; S.pocketOffset = 0; refresh(); });
    for (let i = 0; i < 3; i++) {
      rng('r-p' + 'xyz'[i], (v) => { S.pose.t[i] = v; });
      rng('r-pr' + 'xyz'[i], (v) => { S.pose.r[i] = v; });
    }
    on('b-pose-reset', 'click', () => { S.pose.t = [0, 0, 0]; S.pose.r = [0, 0, 0]; refresh(); });

    $('#split-presets').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const p = b.dataset.p;
      if (p === 'auto') {
        const r = searchSplit();
        if (!r) { flash('没找到合适的切面'); return; }
        setSplitNormal(V3(r.nx, r.ny, r.nz));
        S.split.off = 0; S.split.on = true;
        flash(r.feasible ? '已找到可无碰撞装入的切面（A 半占 ' + num(r.frac * 100, 0) + '%）' : '没有完全无碰撞的方向，已取最接近的一个');
      } else if (p === 'flip') {
        S.split.az = ((S.split.az + 540) % 360) - 180; S.split.el = -S.split.el;
      } else {
        const n = p === 'x' ? AX.X : p === 'y' ? AX.Y : p === 'z' ? AX.Z : META.split_presets && META.split_presets[+p] ? V3(...META.split_presets[+p].n) : null;
        if (!n) return;
        setSplitNormal(n); S.split.off = 0; S.split.on = true;
      }
      refresh();
    });
    on('b-play', 'click', togglePlay);
    on('b-look', 'click', () => viewDir(splitN(), REC.radius / Math.sin(camera.fov * DEG / 2) * 1.12));
    on('b-pick-plane', 'click', () => setPick('plane'));
    on('b-pick-surf', 'click', () => setPick('surface'));
    $('#mag-presets').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      S.magD = parseFloat(b.dataset.d); S.magH = parseFloat(b.dataset.h);
      refresh();
    });
    $('#mag-list').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const m = S.magnets.find((x) => x.id === +b.dataset.id);
      if (!m) return;
      if (b.dataset.act === 'del') removeMagnet(m);
      else { const t = m.pair || m; t.pole = -t.pole; paintMagnet(t); }
      refresh();
    });

    $('#tabs').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      $$('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
      $$('.tab').forEach((x) => x.classList.toggle('on', x.dataset.tab === b.dataset.tab));
    });

    $('#views').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const v = b.dataset.view, dist = REC.radius / Math.sin(camera.fov * DEG / 2) * 1.12;
      $$('#views button').forEach((x) => x.classList.toggle('on', x === b && v !== 'reset'));
      if (v === 'asm') {
        S.split.on = false; S.split.explode = 0; S.split.travel = 0; S.split.showA = S.split.showB = true; S.showRec = true;
        if (S.recOpacity > 0.9) S.recOpacity = 0.38;
      } else if (v === 'a' || v === 'b') {
        S.split.on = true; S.split.explode = 0; S.split.travel = 0; S.showRec = true;
        S.split.showA = v === 'a'; S.split.showB = v === 'b';
        if (S.recOpacity < 0.9) S.recOpacity = 1;
        viewDir(v === 'a' ? splitN() : splitN().negate(), dist);
      } else if (v === 'top') viewDir(V3(0, -0.001, 1), dist);
      else if (v === 'front') viewDir(V3(0, -1, 0), dist);
      else if (v === 'side') viewDir(V3(1, 0, 0), dist);
      else if (v === 'reset') resetView();
      refresh();
    });

    on('b-stl-a', 'click', () => exportHalf('A'));
    on('b-stl-b', 'click', () => exportHalf('B'));
    on('b-stl-rec', 'click', () => exportSTL('rec'));
    on('b-stl-lig', 'click', () => exportSTL('lig'));
    on('b-config2', 'click', exportConfig);
    on('b-shot', 'click', screenshot);
    on('b-config', 'click', exportConfig);
    on('b-config-in', 'click', () => $('#f-config').click());
    on('f-config', 'change', (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) loadConfigFile(file);
    });
    on('b-import', 'click', () => $('#f-import').click());
    on('f-import', 'change', (e) => { importFiles(Array.from(e.target.files)); e.target.value = ''; });
    const st = $('#stage');
    st.addEventListener('dragover', (e) => { e.preventDefault(); });
    st.addEventListener('drop', (e) => {
      e.preventDefault();
      const files = Array.from(e.dataTransfer.files), cfg = files.filter((x) => /\.json$/i.test(x.name)), rest = files.filter((x) => !/\.json$/i.test(x.name));
      for (const x of cfg) loadConfigFile(x);
      if (rest.length) importFiles(rest);
    });

    const sel = $('#s-printer');
    for (const [key, p] of Object.entries(PRINTERS)) {
      const o = document.createElement('option');
      o.value = key; o.textContent = p[0];
      sel.appendChild(o);
    }
    sel.value = S.printer;
    $('#bed-hint').textContent = '打印床 ' + S.bed[0] + ' × ' + S.bed[1] + ' mm，最大高度 ' + S.bed[2] + ' mm';
    sel.addEventListener('change', () => { applyPrinter(sel.value, PRINTERS[sel.value].slice(1)); refresh(); });
    for (const id of ['n-bx', 'n-by', 'n-bz']) {
      on(id, 'input', () => {
        applyPrinter('custom', [Math.max(20, +$('#n-bx').value || 0), Math.max(20, +$('#n-by').value || 0), Math.max(20, +$('#n-bz').value || 0)]);
        refresh();
      });
    }
    chk('c-post', (v) => { S.post.on = v; if (!v && (S.pick === 'postA' || S.pick === 'postB')) setPick(null); });
    rng('r-pdia', (v) => { S.post.dia = v; });
    rng('r-pdep', (v) => { S.post.depth = v; });
    rng('r-pgap', (v) => { S.post.gap = v; });
    rng('r-bdia', (v) => { S.post.baseDia = v; });
    rng('r-bthk', (v) => { S.post.baseThk = v; });
    on('b-post', 'click', () => exportBase());
    on('b-pick-post-a', 'click', () => { if (!S.post.on) { flash('先启用“立柱与底座”'); return; } setPick('postA'); });
    on('b-pick-post-b', 'click', () => { if (!S.post.on) { flash('先启用“立柱与底座”'); return; } setPick('postB'); });
    on('b-post-auto', 'click', () => { S.post.pos.A = null; S.post.pos.B = null; refresh(); flash('立柱位置已恢复自动排布'); });

    on('s-nozzle', 'change', (e) => { S.nozzle = parseFloat(e.target.value); refresh(); });

    $('#import-list').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const im = S.imports.find((x) => x.id === +b.dataset.id);
      if (!im) return;
      if (b.dataset.act === 'del') { scene.remove(im.obj); S.imports.splice(S.imports.indexOf(im), 1); }
      else if (b.dataset.act === 'tolig') { im.t = LIG.c.toArray(); applyImport(im); flash('已把 ' + im.name + ' 平移到配体中心'); }
      else im.visible = !im.visible;
      importsDirty = true;
      refresh();
    });
    $('#import-list').addEventListener('input', (e) => {
      const t = e.target;
      if (!t.dataset || !t.dataset.key) return;
      const im = S.imports.find((x) => x.id === +t.closest('.mag').querySelector('button').dataset.id);
      if (!im) return;
      const v = parseFloat(t.value);
      if (!isFinite(v)) return;
      if (t.dataset.key === 'k') im.k = v; else im[t.dataset.key][+t.dataset.i] = v;
      applyImport(im);
      refresh();
    });

    const cv = $('#gl');
    let down = null;
    cv.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
    cv.addEventListener('pointerup', (e) => {
      if (down && S.pick && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) pickAt(e);
      down = null;
    });
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.pick) setPick(null); });
  }

  // ------------------------------------------------------------------ boot
  function insideSamples() {
    const out = [], st = 3, s = SDFR;
    for (let i = 0; i < s.nx; i += st) for (let j = 0; j < s.ny; j += st) for (let k = 0; k < s.nz; k += st) {
      if (s.lut[s.v[i * s.strideX + j * s.nz + k] + 128] < 0) out.push(s.o[0] + i * s.h, s.o[1] + j * s.h, s.o[2] + k * s.h);
    }
    return new Float32Array(out);
  }

  async function boot() {
    const { meta, sec } = await decodeBundle($('#asm-data').textContent);
    META = meta;
    SDFR = new SDF(sec[meta.sdf.receptor.section], meta.sdf.receptor);
    SDFL = new SDF(sec[meta.sdf.ligand.section], meta.sdf.ligand);
    INS = insideSamples();
    initScene();
    renderer.setAnimationLoop(tick);
    buildReceptor(sec);
    buildLigand(sec);
    buildSkel();
    buildCavity(sec);
    buildBed();
    buildGizmo();
    initMagAssets();
    initPostAssets();
    if (meta.split_presets && meta.split_presets[0]) setSplitNormal(V3(...meta.split_presets[0].n));
    initUI();
    resize();
    resetView();
    refresh();
    window.__asm = { S, stats, META, REC, LIG, SDFR, SDFL, splitN, splitD, refresh, searchSplit, addPlanePair, addMagnet, setPick, solveFit, march, visibleRec, camera, raycaster, buildHalf, drillPostHole, buildBasePart, postAnchor, postPlan, postFrame, postSite, postSites, postAutoPair, buildHalfExport, exportBase, ready: true };
  }

  boot().catch((err) => {
    console.error(err);
    const f = $('#fatal'), msg = err && err.message ? err.message : String(err);
    f.hidden = false;
    if (/webgl/i.test(msg)) {
      f.innerHTML = '<b>浏览器没有可用的 WebGL2，三维视图无法启动。</b><br>Firefox 的 WebGL 依赖 GPU 进程：启动时退回 X11、或 GPU 进程中途退出，都会让 WebGL 不可用。<br>请重启 Firefox 后重试；也可在 <code>about:support</code> 的“图形”里确认 WebGL 驱动，或改用 Chrome / Edge / Chromium 打开本文件。';
    } else {
      f.textContent = '加载失败：' + msg;
    }
  });
})();
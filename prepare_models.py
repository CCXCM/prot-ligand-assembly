#!/usr/bin/env python3
"""Build the data bundle, STL exports and report for the assembly viewer.

    python3 prepare_models.py [--src DIR] [--out DIR] [--h 0.5]

Inputs (PyMOL VRML exports, coordinates in angstrom):
    6w63-x77-nowat.wrl   receptor surface; it also contains a copy of the ligand surface
                         and a small internal cavity
    x77.wrl              ligand surface, exported in its own centred frame
    x77-licorice.wrl     ligand stick model, same frame as x77.wrl

Outputs (in out/):
    receptor_6w63.stl, ligand_x77.stl, cavity.stl   binary STL, 1 unit = 1 A
    report.json, report.md                           geometry + fit numbers
    model-data.blob                                  gzipped bundle for build_viewer.py

Requires numpy + scipy.
"""
import argparse
import gzip
import json
import os
import struct
import sys
import time
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import meshlib as ml


def part_stats(V, F):
    lo, hi = V.min(0), V.max(0)
    return {
        'nVerts': int(len(V)), 'nTris': int(len(F)),
        'bbox': [lo.tolist(), hi.tolist()], 'size': (hi - lo).tolist(),
        'centroid': V.mean(0).tolist(),
        'volume': ml.mesh_volume(V, F), 'area': ml.mesh_area(V, F),
        'edges': ml.edge_report(F),
    }


def fib_sphere(n):
    i = np.arange(n) + 0.5
    phi = np.arccos(1 - 2 * i / n); theta = np.pi * (1 + 5 ** 0.5) * i
    return np.stack([np.cos(theta) * np.sin(phi), np.sin(theta) * np.sin(phi), np.cos(phi)], 1)


def make_sampler(lo, h, dims, D):
    def sample(P):
        g = (P - lo) / h
        i0 = np.floor(g).astype(int)
        f = g - i0
        ok = np.all((i0 >= 0) & (i0 < dims - 1), axis=1)
        i0 = np.clip(i0, 0, dims - 2)
        x0, y0, z0 = i0[:, 0], i0[:, 1], i0[:, 2]
        fx, fy, fz = f[:, 0], f[:, 1], f[:, 2]
        def at(dx, dy, dz):
            return D[x0 + dx, y0 + dy, z0 + dz]
        v = ((at(0, 0, 0) * (1 - fx) + at(1, 0, 0) * fx) * (1 - fy) * (1 - fz)
             + (at(0, 1, 0) * (1 - fx) + at(1, 1, 0) * fx) * fy * (1 - fz)
             + (at(0, 0, 1) * (1 - fx) + at(1, 0, 1) * fx) * (1 - fy) * fz
             + (at(0, 1, 1) * (1 - fx) + at(1, 1, 1) * fx) * fy * fz)
        return np.where(ok, v, 8.0)
    return sample


def path_worst(P, n, d, sample, h_step=0.5, max_travel=40.0):
    """Worst clearance when every point of P is pulled out of half-space {n.x <= d} along +n.
    Points that already lie on the far side are unconstrained (+inf)."""
    t_exit = np.maximum(0.0, d - P @ n)
    worst = np.full(len(P), np.inf)
    steps = int(np.ceil(min(t_exit.max(), max_travel) / h_step))
    for k in range(steps + 1):
        t = k * h_step
        m = t < t_exit
        if not m.any():
            break
        worst[m] = np.minimum(worst[m], sample(P[m] + t * n))
    return worst


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--src', default=os.path.join(HERE, '..'))
    ap.add_argument('--out', default=os.path.join(HERE, 'out'))
    ap.add_argument('--h', type=float, default=0.5, help='SDF grid spacing in angstrom')
    ap.add_argument('--clearance', type=float, default=0.2, help='target fit clearance (angstrom) for suggestions')
    args = ap.parse_args()
    t0 = time.time()

    def log(msg):
        print(f'[{time.time() - t0:6.1f}s] {msg}', flush=True)

    os.makedirs(args.out, exist_ok=True)

    # ---- receptor file: main body + ligand copy + internal cavity --------------------
    P, T = ml.parse_surface(os.path.join(args.src, '6w63-x77-nowat.wrl'))
    Vr, Fr = ml.weld(P, T)
    comps = ml.split_components(Vr, Fr)
    log(f'receptor file: {len(Vr)} verts, {len(Fr)} tris, {len(comps)} components')

    # ---- ligand, aligned to the copy that sits in the pocket -------------------------
    Pl, Tl = ml.parse_surface(os.path.join(args.src, 'x77.wrl'))
    Vl, Fl = ml.weld(Pl, Tl)
    copy_idx = None
    for i, (V, F) in enumerate(comps):
        if len(V) == len(Vl) and len(F) == len(Fl) and np.allclose(ml.tri_edges(V, F), ml.tri_edges(Vl, Fl), atol=2e-3):
            copy_idx = i
    if copy_idx is not None:
        Vc, Fc = comps[copy_idx]
        ca, cb = Vl[Fl].mean(1), Vc[Fc].mean(1)
        R, t = ml.kabsch(ca, cb)
        rmsd = float(np.sqrt(((ca @ R.T + t - cb) ** 2).sum(1).mean()))
        rot = float(np.degrees(np.arccos(np.clip((np.trace(R) - 1) / 2, -1, 1))))
        Vl = Vl @ R.T + t
        alignment = {'found': True, 'R': R.tolist(), 't': t.tolist(), 'rmsd': rmsd, 'rotation_deg': rot}
        log(f'ligand aligned to the copy in the receptor file: rotation {rot:.2f} deg, RMSD {rmsd:.1e} A')
    else:
        R, t = np.eye(3), np.zeros(3)
        alignment = {'found': False, 'R': R.tolist(), 't': t.tolist(), 'rmsd': None, 'rotation_deg': 0.0}
        log('WARNING: no ligand copy in the receptor file - assuming both files share one frame')

    Vmain, Fmain = comps[0]
    cavity = None; extra = []
    for i, (V, F) in enumerate(comps):
        if i in (0, copy_idx):
            continue
        if ml.mesh_volume(V, F) < 0 and cavity is None:
            cavity = (V, F)
        else:
            extra.append((V, F))
    if cavity:
        log(f'internal cavity: {len(cavity[0])} verts, volume {ml.mesh_volume(*cavity):.1f} A^3')

    # ---- licorice --------------------------------------------------------------------
    prims = ml.parse_licorice(os.path.join(args.src, 'x77-licorice.wrl'))
    for p in prims:
        p['c'] = (R @ p['c'] + t).tolist()
        if 'axis' in p:
            p['axis'] = (R @ p['axis']).tolist()

    # ---- exact fit numbers -----------------------------------------------------------
    d_lig = ml.signed_distance(Vl, Vmain, Fmain, k=12)      # ligand verts -> receptor (neg = inside receptor)
    lo, hi = Vl.min(0) - 6.0, Vl.max(0) + 6.0
    sel = np.where(np.all((Vmain >= lo) & (Vmain <= hi), axis=1))[0]
    d_rec = ml.signed_distance(Vmain[sel], Vl, Fl, k=12)    # pocket verts -> ligand
    fa = 0.5 * np.linalg.norm(ml.face_normals(Vl, Fl), axis=1)

    def area_frac(thr):
        return float(fa[(d_lig[Fl] < thr).all(1)].sum() / fa.sum())

    c = Vl.mean(0)
    target = args.clearance

    def min_clear(scale):
        return float(ml.signed_distance(c + scale * (Vl - c), Vmain, Fmain, k=12).min())

    if d_lig.min() >= target:
        s_suggest = 1.0
    else:
        a, b = 0.6, 1.0
        for _ in range(18):
            m = 0.5 * (a + b)
            if min_clear(m) < target:
                b = m
            else:
                a = m
        s_suggest = a
    fit = {
        'ligand_min_clearance': float(d_lig.min()),
        'ligand_p5': float(np.percentile(d_lig, 5)),
        'ligand_median': float(np.median(d_lig)),
        'interference_area_frac': area_frac(0.0),
        'tight_area_frac_0.5': area_frac(0.5),
        'buried_area_frac_2.0': area_frac(2.0),
        'pocket_verts': int(len(sel)),
        'pocket_min_clearance': float(d_rec.min()),
        'target_clearance': target,
        'suggest_ligand_scale': float(s_suggest),
        'suggest_pocket_offset': float(max(0.0, target - d_lig.min())),
    }
    log('fit: min clearance %.3f A, interference area %.1f%%, buried(<2A) area %.1f%%, suggest ligand scale %.3f or pocket offset %.3f A'
        % (fit['ligand_min_clearance'], 100 * fit['interference_area_frac'], 100 * fit['buried_area_frac_2.0'],
           fit['suggest_ligand_scale'], fit['suggest_pocket_offset']))

    # ---- signed distance fields ------------------------------------------------------
    def prog(name):
        state = {'last': -1}
        def f(a, b):
            pct = int(100 * a / max(b, 1))
            if pct >= state['last'] + 20 or a == b:
                state['last'] = pct
                log(f'  {name}: {pct}%')
        return f

    lo_r, h, dims_r, enc_r, D_r = ml.sdf_grid(Vmain, Fmain, h=args.h, progress=prog('receptor SDF'))
    lo_l, _, dims_l, enc_l, D_l = ml.sdf_grid(Vl, Fl, h=args.h)
    vol_grid = float((D_r < 0).sum() * h ** 3)
    vol_mesh = ml.mesh_volume(Vmain, Fmain)
    log(f'receptor SDF {tuple(dims_r)}: solid volume from grid {vol_grid:.0f} A^3 vs mesh {vol_mesh:.0f} A^3')

    # ---- split-direction search (same maths as the viewer) ---------------------------
    sample = make_sampler(lo_r, h, dims_r, D_r)
    sub = np.stack(np.meshgrid(*[lo_r[a] + h * np.arange(0, dims_r[a], 2) for a in range(3)], indexing='ij'), -1).reshape(-1, 3)
    inside = D_r[::2, ::2, ::2].reshape(-1) < 0
    sub_in = sub[inside]
    dirs = fib_sphere(800)
    bound_min = float(d_lig.min())
    cand = []
    for n in dirs:
        d = float(c @ n)
        w = path_worst(Vl, n, d, sample)
        worst = float(w.min())
        frac = float((sub_in @ n <= d).mean())
        feasible = worst >= bound_min - 0.05
        score = (100.0 if feasible else 0.0) + min(worst, 1.0) - 0.6 * abs(frac - 0.5)
        cand.append((score, worst, frac, feasible, n))
    cand.sort(key=lambda x: -x[0])
    picks = []
    for sc, worst, frac, feasible, n in cand:
        if all(np.degrees(np.arccos(np.clip(n @ p['n'], -1, 1))) > 25 for p in picks):
            picks.append({'n': n.tolist(), 'd': float(c @ n), 'worst': worst, 'fracA': frac, 'feasible': bool(feasible)})
        if len(picks) == 4:
            break
    n_feas = sum(1 for x in cand if x[3])
    log(f'split search: {n_feas}/{len(cand)} directions allow the ligand to be pulled out; best ' +
        ', '.join('worst %.2f A fracA %.2f' % (p['worst'], p['fracA']) for p in picks))

    # ---- STL exports (1 unit = 1 A) --------------------------------------------------
    ml.write_stl(os.path.join(args.out, 'receptor_6w63.stl'), Vmain, Fmain)
    ml.write_stl(os.path.join(args.out, 'ligand_x77.stl'), Vl - c, Fl)
    if cavity:
        ml.write_stl(os.path.join(args.out, 'cavity.stl'), cavity[0], cavity[1])

    # ---- data bundle -----------------------------------------------------------------
    sections = []; blob = bytearray()

    def add(name, arr):
        arr = np.ascontiguousarray(arr)
        blob.extend(b'\0' * ((8 - len(blob) % 8) % 8))      # keep every section 8-byte aligned
        b = arr.tobytes()
        sections.append({'name': name, 'offset': len(blob), 'length': len(b), 'dtype': str(arr.dtype), 'shape': list(arr.shape)})
        blob.extend(b)

    def add_mesh(prefix, V, F):
        q, _ = ml.quantize_positions(V)
        add(prefix + '_pos', q)
        add(prefix + '_idx', F.astype(np.uint32))

    add_mesh('rec', Vmain, Fmain)
    add_mesh('lig', Vl, Fl)
    if cavity:
        add_mesh('cav', cavity[0], cavity[1])
    add('sdf_rec', enc_r.reshape(-1))
    add('sdf_lig', enc_l.reshape(-1))

    meta = {
        'format': 'asm1',
        'units': 'angstrom',
        'sections': sections,
        'receptor': dict(part_stats(Vmain, Fmain), name='6W63', pos='rec_pos', idx='rec_idx'),
        'ligand': dict(part_stats(Vl, Fl), name='X77', pos='lig_pos', idx='lig_idx', centroid=c.tolist()),
        'cavity': dict(part_stats(*cavity), name='cavity', pos='cav_pos', idx='cav_idx') if cavity else None,
        'extra': [part_stats(V, F) for V, F in extra],
        'alignment': alignment,
        'licorice': prims,
        'sdf': {
            'receptor': {'origin': lo_r.tolist(), 'h': h, 'dims': dims_r.tolist(), 'range': 8.0, 'section': 'sdf_rec'},
            'ligand': {'origin': lo_l.tolist(), 'h': h, 'dims': dims_l.tolist(), 'range': 8.0, 'section': 'sdf_lig'},
        },
        'fit': fit,
        'split_presets': picks,
    }
    js = json.dumps(meta, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    js += b' ' * ((8 - len(js) % 8) % 8)
    with open(os.path.join(args.out, 'model-data.blob'), 'wb') as f:
        f.write(gzip.compress(b'ASM1' + struct.pack('<I', len(js)) + js + bytes(blob), compresslevel=9, mtime=0))
    log('wrote model-data.blob (%.2f MB gzipped)' % (os.path.getsize(os.path.join(args.out, 'model-data.blob')) / 1e6))

    # ---- report ----------------------------------------------------------------------
    report = {
        'receptor': meta['receptor'], 'ligand': meta['ligand'], 'cavity': meta['cavity'],
        'alignment': alignment, 'fit': fit, 'split_presets': picks,
        'sdf_receptor': {'dims': dims_r.tolist(), 'h': h, 'volume_grid': vol_grid, 'volume_mesh': vol_mesh},
    }
    with open(os.path.join(args.out, 'report.json'), 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=2)

    def fmt(v, nd=2):
        return ', '.join(f'{x:.{nd}f}' for x in v)

    rec, lig = meta['receptor'], meta['ligand']
    L = []
    L.append('# 6W63 – X77 装配模型数据报告')
    L.append('')
    L.append('由 `prepare_models.py` 自动生成；坐标单位 Å（1 Å = 1 mm 时即 3D 打印尺寸）。')
    L.append('')
    L.append('## 部件')
    L.append('')
    L.append('| 部件 | 顶点 | 三角形 | 包围盒尺寸 (Å) | 体积 (Å³) | 开放边 | 非流形边 |')
    L.append('|---|---:|---:|---|---:|---:|---:|')
    for title, s in (('受体 6W63（主体）', rec), ('配体 X77', lig)) + ((('受体内部空腔', meta['cavity']),) if cavity else ()):
        L.append(f"| {title} | {s['nVerts']} | {s['nTris']} | {fmt(s['size'])} | {s['volume']:.0f} | {s['edges']['boundary']} | {s['edges']['nonmanifold']} |")
    L.append('')
    if cavity:
        L.append(f"- 内部空腔：封闭在蛋白内部的小空腔（体积 {meta['cavity']['volume']:.0f} Å³），打印时建议直接删掉。")
    if rec['edges']['nonmanifold']:
        L.append(f"- 受体有 {rec['edges']['nonmanifold']} 条非流形边（两张表面共用一条边），对切片无影响。")
    L.append('')
    L.append('## 配体与口袋的配合（原始模型，未做任何调整）')
    L.append('')
    if alignment['found']:
        L.append(f"- `x77.wrl` 与受体文件中的配体拷贝是同一张表面，坐标系不同：需旋转 {alignment['rotation_deg']:.2f}° 并平移 ({fmt(alignment['t'], 3)}) Å 才能放回口袋（拟合残差 {alignment['rmsd']:.1e} Å）。查看器已自动完成这一步。")
    L.append(f"- 最小间隙（配体表面到受体表面，有符号）：**{fit['ligand_min_clearance']:.2f} Å**，即最多互相嵌入 {abs(fit['ligand_min_clearance']):.2f} Å。")
    L.append(f"- 配体表面有 {100 * fit['interference_area_frac']:.1f}% 的面积与受体互相嵌入，{100 * fit['tight_area_frac_0.5']:.1f}% 间隙不足 0.5 Å，{100 * fit['buried_area_frac_2.0']:.1f}% 距受体不到 2 Å（深埋口袋）。")
    L.append(f"- 要留出 {target:.2f} Å 间隙，可把配体整体缩小到 **{100 * fit['suggest_ligand_scale']:.1f}%**，或把受体表面沿法线内缩 **{fit['suggest_pocket_offset']:.2f} Å**，或两者搭配（查看器里可实时调）。")
    L.append('')
    L.append('## 拆分方向建议（平面过配体中心）')
    L.append('')
    L.append('| # | 法向 (x, y, z) | 平面位置 d (Å) | 抽出过程最差间隙 (Å) | A 半体积占比 | 可装入 |')
    L.append('|---:|---|---:|---:|---:|:---:|')
    for i, p in enumerate(picks, 1):
        L.append(f"| {i} | ({fmt(p['n'], 3)}) | {p['d']:.2f} | {p['worst']:.2f} | {p['fracA']:.2f} | {'是' if p['feasible'] else '否'} |")
    L.append('')
    L.append('“可装入”表示沿该方向把配体从 A 半抽出时，不会比原始姿态产生更多干涉。')
    L.append('')
    with open(os.path.join(args.out, 'report.md'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(L))
    log('done')


if __name__ == '__main__':
    main()
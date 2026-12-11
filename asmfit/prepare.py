"""Turn any receptor / ligand mesh pair into an ASM1 bundle for the viewer."""
from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path

import numpy as np

from . import formats
from . import meshlib as ml
from . import report as report_module
from .bundle import write_bundle


def _part_stats(V: np.ndarray, F: np.ndarray) -> dict:
    lo, hi = V.min(0), V.max(0)
    return {
        'nVerts': int(len(V)), 'nTris': int(len(F)),
        'bbox': [lo.tolist(), hi.tolist()], 'size': (hi - lo).tolist(),
        'centroid': V.mean(0).tolist(),
        'volume': ml.mesh_volume(V, F), 'area': ml.mesh_area(V, F),
        'edges': ml.edge_report(F),
    }


def _fib_sphere(n: int) -> np.ndarray:
    i = np.arange(n) + 0.5
    phi = np.arccos(1 - 2 * i / n)
    theta = np.pi * (1 + 5 ** 0.5) * i
    return np.stack([np.cos(theta) * np.sin(phi), np.sin(theta) * np.sin(phi), np.cos(phi)], 1)


def _make_sampler(lo, h, dims, D):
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


def _path_worst(P, n, d, sample, h_step=0.5, max_travel=40.0):
    """Worst clearance when every point of P is pulled out of {n.x <= d} along +n."""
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


def _unit_scale(fmt: str, units) -> float:
    if units is None:
        units = 'auto'
    if units == 'auto':
        unit = formats.DEFAULT_UNITS.get(fmt, 'angstrom')
    elif units in ('angstrom', 'mm'):
        unit = units
    else:
        raise ValueError(
            f"units must be 'auto', 'angstrom' or 'mm', not {units!r}")
    return 10.0 if unit == 'mm' else 1.0


def _load_mesh(path, units, role: str):
    fmt = formats.sniff_format(path)
    scale = _unit_scale(fmt, units)
    points, triangles = formats.read_mesh(path)
    if not np.isfinite(points).all():
        raise ValueError(f'{role} mesh {path!s} contains non-finite coordinates')
    vertices, faces = ml.weld(points * scale, triangles)
    if len(vertices) == 0 or len(faces) == 0:
        raise ValueError(f'{role} mesh {path!s} contains no triangles')
    return vertices, faces, fmt


def _file_safe(name: str) -> str:
    cleaned = re.sub(r'[^A-Za-z0-9._-]+', '_', name).strip('._-')
    return cleaned or 'model'


def prepare(receptor, ligand, *, licorice=None, receptor_name=None, ligand_name=None,
            units='auto', h=0.5, clearance=0.2, out_dir=None, log=None) -> bytes:
    """Prepare one receptor / ligand pair and return the ASM1 bundle bytes.

    See ARCHITECTURE.md for the bundle contract.  With out_dir the bundle, STL
    exports and the JSON / markdown reports are also written there.
    """
    emit = log if log is not None else (lambda message: None)
    if h is None or not np.isfinite(h) or h <= 0:
        raise ValueError(f'h must be a positive grid spacing, not {h!r}')
    if clearance is None or not np.isfinite(clearance) or clearance < 0:
        raise ValueError(f'clearance must be a non-negative distance, not {clearance!r}')

    started = time.time()

    def note(message: str) -> None:
        emit(f'[{time.time() - started:6.1f}s] {message}')

    receptor_name = receptor_name or Path(receptor).stem.upper() or 'RECEPTOR'
    ligand_name = ligand_name or Path(ligand).stem.upper() or 'LIGAND'

    # ---- inputs: read, convert units, weld -------------------------------------
    Vr, Fr, _ = _load_mesh(receptor, units, 'receptor')
    Vl, Fl, _ = _load_mesh(ligand, units, 'ligand')
    components = ml.split_components(Vr, Fr)
    note(f'receptor mesh: {len(Vr)} verts, {len(Fr)} tris, {len(components)} components')
    note(f'ligand mesh: {len(Vl)} verts, {len(Fl)} tris')

    # ---- ligand copy inside the receptor file ----------------------------------
    copy_index = None
    for index, (V, F) in enumerate(components):
        if (len(V) == len(Vl) and len(F) == len(Fl)
                and np.allclose(ml.tri_edges(V, F), ml.tri_edges(Vl, Fl), atol=2e-3)):
            copy_index = index
    if copy_index is not None:
        Vc, Fc = components[copy_index]
        ca, cb = Vl[Fl].mean(1), Vc[Fc].mean(1)
        R, t = ml.kabsch(ca, cb)
        rmsd = float(np.sqrt(((ca @ R.T + t - cb) ** 2).sum(1).mean()))
        rotation = float(np.degrees(np.arccos(np.clip((np.trace(R) - 1) / 2, -1, 1))))
        Vl = Vl @ R.T + t
        alignment = {'found': True, 'R': R.tolist(), 't': t.tolist(),
                     'rmsd': rmsd, 'rotation_deg': rotation}
        note(f'ligand aligned to the copy in the receptor file: rotation {rotation:.2f} deg, '
             f'RMSD {rmsd:.1e} A')
    else:
        R, t = np.eye(3), np.zeros(3)
        alignment = {'found': False, 'R': R.tolist(), 't': t.tolist(),
                     'rmsd': None, 'rotation_deg': 0.0}
        note('warning: no ligand copy in the receptor file - assuming both files share one frame')

    # ---- receptor body / cavity / extra components -----------------------------
    body_vertices: list[np.ndarray] = []
    body_faces: list[np.ndarray] = []
    offset = 0
    negatives: list[tuple[np.ndarray, np.ndarray, float]] = []
    for index, (V, F) in enumerate(components):
        if index == copy_index:
            continue
        volume = ml.mesh_volume(V, F)
        if volume > 0:
            body_vertices.append(V)
            body_faces.append(F + offset)
            offset += len(V)
        elif volume < 0:
            negatives.append((V, F, volume))
    if not body_vertices:
        raise ValueError(
            f'receptor mesh {receptor!s} has no positive-volume component; nothing to print')
    Vmain = np.concatenate(body_vertices, axis=0)
    Fmain = np.concatenate(body_faces, axis=0)

    cavity = None
    extra: list[tuple[np.ndarray, np.ndarray]] = []
    if negatives:
        largest = int(np.argmax([abs(volume) for _, _, volume in negatives]))
        cavity = negatives[largest][:2]
        extra = [(V, F) for index, (V, F, _) in enumerate(negatives) if index != largest]
        note(f'internal cavity: {len(cavity[0])} verts, volume '
             f'{ml.mesh_volume(*cavity):.1f} A^3')
    if extra:
        note(f'{len(extra)} additional negative-volume component(s) recorded in extra')

    # ---- licorice primitives, moved with the ligand ----------------------------
    primitives = formats.read_licorice(licorice) if licorice is not None else []
    for primitive in primitives:
        primitive['c'] = (R @ primitive['c'] + t).tolist()
        if 'axis' in primitive:
            primitive['axis'] = (R @ primitive['axis']).tolist()

    # ---- exact fit numbers -----------------------------------------------------
    d_lig = ml.signed_distance(Vl, Vmain, Fmain, k=12)
    lo, hi = Vl.min(0) - 6.0, Vl.max(0) + 6.0
    pocket = np.where(np.all((Vmain >= lo) & (Vmain <= hi), axis=1))[0]
    if len(pocket):
        d_rec = ml.signed_distance(Vmain[pocket], Vl, Fl, k=12)
        pocket_min_clearance = float(d_rec.min())
    else:
        pocket_min_clearance = None
    face_area = 0.5 * np.linalg.norm(ml.face_normals(Vl, Fl), axis=1)
    total_area = float(face_area.sum())
    if total_area <= 0:
        raise ValueError(f'ligand mesh {ligand!s} has zero surface area')

    def area_fraction(threshold):
        return float(face_area[(d_lig[Fl] < threshold).all(1)].sum() / total_area)

    centroid = Vl.mean(0)
    target = float(clearance)

    def min_clearance(scale):
        return float(ml.signed_distance(
            centroid + scale * (Vl - centroid), Vmain, Fmain, k=12).min())

    if float(d_lig.min()) >= target:
        suggested_scale = 1.0
    else:
        lower, upper = 0.6, 1.0
        for _ in range(18):
            middle = 0.5 * (lower + upper)
            if min_clearance(middle) < target:
                upper = middle
            else:
                lower = middle
        suggested_scale = lower
    fit = {
        'ligand_min_clearance': float(d_lig.min()),
        'ligand_p5': float(np.percentile(d_lig, 5)),
        'ligand_median': float(np.median(d_lig)),
        'interference_area_frac': area_fraction(0.0),
        'tight_area_frac_0.5': area_fraction(0.5),
        'buried_area_frac_2.0': area_fraction(2.0),
        'pocket_verts': int(len(pocket)),
        'pocket_min_clearance': pocket_min_clearance,
        'target_clearance': target,
        'suggest_ligand_scale': float(suggested_scale),
        'suggest_pocket_offset': float(max(0.0, target - d_lig.min())),
    }
    note('fit: min clearance %.3f A, interference area %.1f%%, buried(<2A) area %.1f%%, '
         'suggest ligand scale %.3f or pocket offset %.3f A'
         % (fit['ligand_min_clearance'], 100 * fit['interference_area_frac'],
            100 * fit['buried_area_frac_2.0'], fit['suggest_ligand_scale'],
            fit['suggest_pocket_offset']))

    # ---- signed distance fields ------------------------------------------------
    def progress(name):
        state = {'last': -1}

        def callback(done, total):
            percent = int(100 * done / max(total, 1))
            if percent >= state['last'] + 20 or done == total:
                state['last'] = percent
                note(f'  {name}: {percent}%')

        return callback

    lo_r, h, dims_r, enc_r, D_r = ml.sdf_grid(
        Vmain, Fmain, h=h, progress=progress('receptor SDF'))
    lo_l, _, dims_l, enc_l, D_l = ml.sdf_grid(Vl, Fl, h=h)
    volume_grid = float((D_r < 0).sum() * h ** 3)
    volume_mesh = ml.mesh_volume(Vmain, Fmain)
    note(f'receptor SDF {tuple(dims_r)}: solid volume from grid {volume_grid:.0f} A^3 '
         f'vs mesh {volume_mesh:.0f} A^3')

    # ---- split-direction search (same maths as the viewer) ---------------------
    sample = _make_sampler(lo_r, h, dims_r, D_r)
    sub = np.stack(np.meshgrid(
        *[lo_r[axis] + h * np.arange(0, dims_r[axis], 2) for axis in range(3)],
        indexing='ij'), -1).reshape(-1, 3)
    inside = D_r[::2, ::2, ::2].reshape(-1) < 0
    sub_in = sub[inside]
    directions = _fib_sphere(800)
    bound_min = float(d_lig.min())
    candidates = []
    for normal in directions:
        plane = float(centroid @ normal)
        worst = float(_path_worst(Vl, normal, plane, sample).min())
        fraction = float((sub_in @ normal <= plane).mean()) if len(sub_in) else 0.0
        feasible = worst >= bound_min - 0.05
        score = (100.0 if feasible else 0.0) + min(worst, 1.0) - 0.6 * abs(fraction - 0.5)
        candidates.append((score, worst, fraction, feasible, normal))
    candidates.sort(key=lambda item: -item[0])
    presets = []
    for _, worst, fraction, feasible, normal in candidates:
        if all(np.degrees(np.arccos(np.clip(normal @ preset['n'], -1, 1))) > 25
               for preset in presets):
            presets.append({'n': normal.tolist(), 'd': float(centroid @ normal),
                            'worst': worst, 'fracA': fraction, 'feasible': bool(feasible)})
        if len(presets) == 4:
            break
    feasible_count = sum(1 for item in candidates if item[3])
    note(f'split search: {feasible_count}/{len(candidates)} directions allow the ligand to be '
         'pulled out; best ' + ', '.join(
             'worst %.2f A fracA %.2f' % (preset['worst'], preset['fracA'])
             for preset in presets))

    # ---- bundle sections -------------------------------------------------------
    sections: dict[str, np.ndarray] = {}

    def add_mesh(prefix, V, F):
        quantised, _ = ml.quantize_positions(V)
        sections[prefix + '_pos'] = np.ascontiguousarray(quantised)
        sections[prefix + '_idx'] = np.ascontiguousarray(F.astype(np.uint32))

    add_mesh('rec', Vmain, Fmain)
    add_mesh('lig', Vl, Fl)
    if cavity is not None:
        add_mesh('cav', cavity[0], cavity[1])
    sections['sdf_rec'] = np.ascontiguousarray(enc_r.reshape(-1))
    sections['sdf_lig'] = np.ascontiguousarray(enc_l.reshape(-1))

    meta = {
        'format': 'asm1',
        'units': 'angstrom',
        'sections': [],
        'receptor': dict(_part_stats(Vmain, Fmain), name=receptor_name,
                         pos='rec_pos', idx='rec_idx'),
        'ligand': dict(_part_stats(Vl, Fl), name=ligand_name,
                       pos='lig_pos', idx='lig_idx', centroid=centroid.tolist()),
        'cavity': (dict(_part_stats(*cavity), name='cavity',
                        pos='cav_pos', idx='cav_idx') if cavity is not None else None),
        'extra': [_part_stats(V, F) for V, F in extra],
        'alignment': alignment,
        'licorice': primitives,
        'sdf': {
            'receptor': {'origin': lo_r.tolist(), 'h': float(h), 'dims': dims_r.tolist(),
                         'range': 8.0, 'section': 'sdf_rec', 'volume_grid': volume_grid},
            'ligand': {'origin': lo_l.tolist(), 'h': float(h), 'dims': dims_l.tolist(),
                       'range': 8.0, 'section': 'sdf_lig'},
        },
        'fit': fit,
        'split_presets': presets,
    }
    blob = write_bundle(meta, sections)
    note('prepared bundle (%.2f MB gzipped)' % (len(blob) / 1e6))

    # ---- optional exports ------------------------------------------------------
    if out_dir is not None:
        out = Path(out_dir)
        out.mkdir(parents=True, exist_ok=True)
        (out / 'model-data.blob').write_bytes(blob)
        ml.write_stl(str(out / f'receptor_{_file_safe(receptor_name)}.stl'), Vmain, Fmain)
        ml.write_stl(str(out / f'ligand_{_file_safe(ligand_name)}.stl'), Vl - centroid, Fl)
        if cavity is not None:
            ml.write_stl(str(out / 'cavity.stl'), cavity[0], cavity[1])
        with open(out / 'report.json', 'w', encoding='utf-8') as handle:
            json.dump(report_module.report_dict(meta), handle, ensure_ascii=False, indent=2)
        with open(out / 'report.md', 'w', encoding='utf-8') as handle:
            handle.write(report_module.render_report(meta))
        note(f'wrote exports to {out!s}')
    return blob

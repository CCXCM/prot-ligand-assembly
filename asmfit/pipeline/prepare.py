"""Turn a receptor / ligand complex into an ASM2 bundle for the viewer.

The receptor may contain any number of ligand copies; every ligand is aligned
to its copy (when present), measured against the receptor body and stored as
a full bundle part.  The output metadata is the canonical ASM2 schema.
"""
from __future__ import annotations

import json
import re
import time
from pathlib import Path

import numpy as np

from ..analysis import align, sdf as sdf_module, split as split_module
from ..analysis.fit import ligand_fit
from ..bundle import write_bundle
from ..geometry import formats, mesh
from ..report import render_report, report_dict


def _part_stats(V: np.ndarray, F: np.ndarray) -> dict:
    lo, hi = V.min(0), V.max(0)
    return {
        'nVerts': int(len(V)), 'nTris': int(len(F)),
        'bbox': [lo.tolist(), hi.tolist()], 'size': (hi - lo).tolist(),
        'centroid': V.mean(0).tolist(),
        'volume': mesh.mesh_volume(V, F), 'area': mesh.mesh_area(V, F),
        'edges': mesh.edge_report(F),
    }


def _geometry(V: np.ndarray, F: np.ndarray, pos: str, idx: str) -> dict:
    stats = _part_stats(V, F)
    edges = stats['edges']
    return {
        'pos': pos,
        'idx': idx,
        'bbox': stats['bbox'],
        'nVerts': stats['nVerts'],
        'nTris': stats['nTris'],
        'size': stats['size'],
        'centroid': stats['centroid'],
        'volume': stats['volume'],
        'area': stats['area'],
        'edges': {
            'open': int(edges['boundary']),
            'nonManifold': int(edges['nonmanifold']),
        },
    }


def _sdf_meta(lo, h, dims, section):
    return {'origin': lo.tolist(), 'h': float(h), 'dims': dims.tolist(),
            'range': 8.0, 'section': section}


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
    vertices, faces = mesh.weld(points * scale, triangles)
    if len(vertices) == 0 or len(faces) == 0:
        raise ValueError(f'{role} mesh {path!s} contains no triangles')
    return vertices, faces, fmt


def _file_safe(name: str) -> str:
    cleaned = re.sub(r'[^A-Za-z0-9._-]+', '_', name).strip('._-')
    return cleaned or 'model'


def _as_list(value):
    if value is None:
        return []
    if isinstance(value, (list, tuple)):
        return list(value)
    return [value]


def _entry(sequence, index):
    return sequence[index] if 0 <= index < len(sequence) else None


def _canonical_preset(preset: dict) -> dict:
    return {
        'n': [float(value) for value in preset['n']],
        'd': float(preset['d']),
        'worst': float(preset['worst']),
        'fracA': float(preset['fracA']),
        'feasible': bool(preset['feasible']),
        'cut': [int(index) for index in preset.get('cut', [])],
        'blocked': [int(index) for index in preset.get('blocked', [])],
        'worst_all': float(preset.get('worst_all', preset['worst'])),
    }


def prepare(receptor, ligands, *, receptor_name=None,
            ligand_names=None, ligand_roles=None, units='auto', h=0.5,
            clearance=0.2, out_dir=None, log=None) -> bytes:
    """Prepare a receptor with one or more ligands and return ASM2 bundle bytes.

    ligands is a path or a list of paths.  ligand_names and ligand_roles are
    None, a single value, or a list indexed like the ligands.  With out_dir the
    bundle, STL exports and the JSON / markdown reports are also written there.
    """
    emit = log if log is not None else (lambda message: None)
    if h is None or not np.isfinite(h) or h <= 0:
        raise ValueError(f'h must be a positive grid spacing, not {h!r}')
    if clearance is None or not np.isfinite(clearance) or clearance < 0:
        raise ValueError(f'clearance must be a non-negative distance, not {clearance!r}')

    started = time.time()

    def note(message: str) -> None:
        emit(f'[{time.time() - started:6.1f}s] {message}')

    ligand_paths = _as_list(ligands)
    if not ligand_paths:
        raise ValueError('at least one ligand mesh is required')
    name_entries = _as_list(ligand_names)
    role_entries = _as_list(ligand_roles)

    ligand_names_final: list[str] = []
    ligand_roles_final: list[str] = []
    for index, path in enumerate(ligand_paths):
        name = _entry(name_entries, index)
        if name is None or name == '':
            name = Path(path).stem.upper() or f'LIGAND{index + 1}'
        elif not isinstance(name, str):
            raise ValueError(f'ligand name {index + 1} must be a string or null')
        role = _entry(role_entries, index)
        if role is None:
            role = ''
        elif not isinstance(role, str):
            raise ValueError(f'ligand role {index + 1} must be a string or null')
        ligand_names_final.append(name)
        ligand_roles_final.append(role)

    receptor_name = receptor_name or Path(receptor).stem.upper() or 'RECEPTOR'

    # ---- inputs: read, convert units, weld -------------------------------------
    Vr, Fr, _ = _load_mesh(receptor, units, 'receptor')
    components = mesh.split_components(Vr, Fr)
    component_volumes = [mesh.mesh_volume(V, F) for V, F in components]
    note(f'receptor mesh: {len(Vr)} verts, {len(Fr)} tris, {len(components)} components')

    loaded_ligands: list[tuple[np.ndarray, np.ndarray]] = []
    for index, path in enumerate(ligand_paths):
        V, F, _ = _load_mesh(path, units, f'ligand {index + 1}')
        loaded_ligands.append((V, F))
        note(f'ligand {index + 1} {ligand_names_final[index]!r}: '
             f'{len(V)} verts, {len(F)} tris')

    # ---- ligand copies inside the receptor file --------------------------------
    component_info = []
    for index, (V, F) in enumerate(components):
        if component_volumes[index] <= 0:
            component_info.append(None)
            continue
        data = align.edge_data(V, F)
        data['centroid'] = V.mean(0)
        component_info.append(data)

    used_copies: set[int] = set()
    ligand_infos: list[dict] = []
    for index, (V, F) in enumerate(loaded_ligands):
        source = ligand_paths[index]
        data = align.edge_data(V, F)
        own_centroid = V.mean(0)
        matches = []
        for component_index, info in enumerate(component_info):
            if info is None or component_index in used_copies:
                continue
            component_V, component_F = components[component_index]
            if (len(component_V) != len(V) or len(component_F) != len(F)):
                continue
            if align.edge_sets_match(info, data):
                matches.append(component_index)
        if matches:
            best = min(matches, key=lambda candidate: float(
                np.linalg.norm(component_info[candidate]['centroid'] - own_centroid)))
            used_copies.add(best)
            distance = float(np.linalg.norm(component_info[best]['centroid'] - own_centroid))
            if distance <= 1.0:
                R, t = np.eye(3), np.zeros(3)
                rmsd = 0.0
                rotation = 0.0
                note(f'ligand {index + 1} is already placed at a receptor component '
                     f'(centroid distance {distance:.2f} A)')
            else:
                R, t, rmsd = align.match_copy_transform(data, component_info[best])
                rotation = float(np.degrees(np.arccos(
                    np.clip((np.trace(R) - 1) / 2, -1, 1))))
                V = V @ R.T + t
                note(f'ligand {index + 1} aligned to the copy in the receptor file: '
                     f'rotation {rotation:.2f} deg, RMSD {rmsd:.1e} A')
            alignment = {'found': True, 'R': R.tolist(), 't': t.tolist(),
                         'rmsd': rmsd, 'rotation_deg': rotation}
        else:
            R, t = np.eye(3), np.zeros(3)
            alignment = {'found': False, 'R': R.tolist(), 't': t.tolist(),
                         'rmsd': None, 'rotation_deg': 0.0}
            note(f'warning: no copy of ligand {index + 1} in the receptor file - '
                 'keeping its coordinates')
        ligand_infos.append({
            'source': source,
            'V': V,
            'F': F,
            'name': ligand_names_final[index],
            'role': ligand_roles_final[index],
            'R': R,
            't': t,
            'alignment': alignment,
            'centroid': V.mean(0),
        })

    # ---- receptor body / cavity / extra components -----------------------------
    body_vertices: list[np.ndarray] = []
    body_faces: list[np.ndarray] = []
    offset = 0
    negatives: list[tuple[np.ndarray, np.ndarray, float]] = []
    for index, (V, F) in enumerate(components):
        if index in used_copies:
            continue
        volume = component_volumes[index]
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
             f'{mesh.mesh_volume(*cavity):.1f} A^3')
    if extra:
        note(f'{len(extra)} additional negative-volume component(s) recorded in extra')

    # ---- exact fit numbers per ligand ------------------------------------------
    target = float(clearance)
    for index, info in enumerate(ligand_infos):
        fit, d_lig = ligand_fit(info['V'], info['F'], Vmain, Fmain,
                                info['centroid'], target, info['source'])
        info['fit'] = fit
        info['d_lig'] = d_lig
        note(f'ligand {index + 1} fit: min clearance {fit["ligand_min_clearance"]:.3f} A, '
             f'interference area {100 * fit["interference_area_frac"]:.1f}%, '
             f'suggest scale {fit["suggest_ligand_scale"]:.3f} or offset '
             f'{fit["suggest_pocket_offset"]:.3f} A')

    # ---- signed distance fields -------------------------------------------------
    def progress(name):
        state = {'last': -1}

        def callback(done, total):
            percent = int(100 * done / max(total, 1))
            if percent >= state['last'] + 20 or done == total:
                state['last'] = percent
                note(f'  {name}: {percent}%')

        return callback

    lo_r, h, dims_r, enc_r, D_r = sdf_module.sdf_grid(
        Vmain, Fmain, h=h, progress=progress('receptor SDF'))
    volume_grid = float((D_r < 0).sum() * h ** 3)
    volume_mesh = mesh.mesh_volume(Vmain, Fmain)
    note(f'receptor SDF {tuple(dims_r)}: solid volume from grid {volume_grid:.0f} A^3 '
         f'vs mesh {volume_mesh:.0f} A^3')

    for index, info in enumerate(ligand_infos):
        lo_l, _, dims_l, enc_l, _ = sdf_module.sdf_grid(info['V'], info['F'], h=h)
        info['sdf'] = _sdf_meta(lo_l, h, dims_l, f'lig{index}_sdf')
        info['sdf_encoded'] = enc_l

    # ---- split-direction search (plane through ligand 0's centroid) ------------
    sample = split_module.make_sampler(lo_r, h, dims_r, D_r)
    sub_in = split_module.inside_samples(lo_r, h, dims_r, D_r)
    ligand_count = len(ligand_infos)
    presets, candidates = split_module.search_split_presets(
        ligand_infos, sample, sub_in, split_module.fib_sphere(800), fast=True)
    feasible_count = sum(1 for item in candidates if item['feasible'])
    note(f'split search: {feasible_count}/{len(candidates)} directions allow ligand 1 to be '
         'pulled out; best ' + ', '.join(
             'worst %.2f A fracA %.2f' % (preset['worst'], preset['fracA'])
             for preset in presets))

    # ---- bundle sections (canonical ASM2 names) ---------------------------------
    sections: dict[str, np.ndarray] = {}

    def quantised_mesh(V, F):
        quantised, _ = mesh.quantize_positions(V)
        return np.ascontiguousarray(quantised), np.ascontiguousarray(F.astype(np.uint32))

    rec_pos, rec_idx = quantised_mesh(Vmain, Fmain)
    sections['rec_pos'] = rec_pos
    sections['rec_idx'] = rec_idx
    sections['rec_sdf'] = np.ascontiguousarray(enc_r.reshape(-1))
    cavity_entry = None
    if cavity is not None:
        cav_pos, cav_idx = quantised_mesh(cavity[0], cavity[1])
        sections['cav_pos'] = cav_pos
        sections['cav_idx'] = cav_idx
        cavity_entry = {
            'name': 'cavity',
            'geometry': _geometry(cavity[0], cavity[1], 'cav_pos', 'cav_idx'),
        }
    ligand_entries = []
    ligand_sdfs = []
    alignments = []
    fits = []
    for index, info in enumerate(ligand_infos):
        pos_name = f'lig{index}_pos'
        idx_name = f'lig{index}_idx'
        lig_pos, lig_idx = quantised_mesh(info['V'], info['F'])
        sections[pos_name] = lig_pos
        sections[idx_name] = lig_idx
        sections[f'lig{index}_sdf'] = np.ascontiguousarray(
            info['sdf_encoded'].reshape(-1))
        ligand_entries.append({
            'name': info['name'],
            'role': info['role'],
            'geometry': _geometry(info['V'], info['F'], pos_name, idx_name),
        })
        ligand_sdfs.append(info['sdf'])
        alignments.append(info['alignment'])
        fits.append(info['fit'])

    receptor_sdf = _sdf_meta(lo_r, h, dims_r, 'rec_sdf')
    receptor_sdf['volume_grid'] = volume_grid
    extra_meta = [_part_stats(V, F) for V, F in extra]

    meta = {
        'format': 'asm2',
        'version': 2,
        'units': 'angstrom',
        'sections': [],
        'model': {
            'receptor': {
                'name': receptor_name,
                'geometry': _geometry(Vmain, Fmain, 'rec_pos', 'rec_idx'),
            },
            'cavity': cavity_entry,
            'ligands': ligand_entries,
        },
        'analysis': {
            'sdf': {
                'receptor': receptor_sdf,
                'ligands': ligand_sdfs,
            },
            'alignments': alignments,
            'fits': fits,
            'split_presets': [_canonical_preset(preset) for preset in presets],
            'extra': extra_meta,
        },
    }

    blob = write_bundle(meta, sections)
    note('prepared bundle (%.2f MB gzipped)' % (len(blob) / 1e6))

    # ---- optional exports -------------------------------------------------------
    if out_dir is not None:
        out = Path(out_dir)
        out.mkdir(parents=True, exist_ok=True)
        (out / 'model-data.blob').write_bytes(blob)
        mesh.write_stl(str(out / f'receptor_{_file_safe(receptor_name)}.stl'), Vmain, Fmain)
        if ligand_count == 1:
            info = ligand_infos[0]
            mesh.write_stl(str(out / f'ligand_{_file_safe(info["name"])}.stl'),
                           info['V'] - info['centroid'], info['F'])
        else:
            for index, info in enumerate(ligand_infos):
                mesh.write_stl(str(out / f'ligand_{index}_{_file_safe(info["name"])}.stl'),
                               info['V'] - info['centroid'], info['F'])
        if cavity is not None:
            mesh.write_stl(str(out / 'cavity.stl'), cavity[0], cavity[1])
        with open(out / 'report.json', 'w', encoding='utf-8') as handle:
            json.dump(report_dict(meta), handle, ensure_ascii=False, indent=2)
        with open(out / 'report.md', 'w', encoding='utf-8') as handle:
            handle.write(render_report(meta))
        note(f'wrote exports to {out!s}')
    return blob

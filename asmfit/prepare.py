"""Turn a receptor / ligand complex into an ASM1 bundle for the viewer.

The receptor may contain any number of ligand copies; every ligand is aligned
to its copy (when present), measured against the receptor body and stored as a
full bundle part.  A one-ligand bundle keeps the original single-ligand keys
and section names so older viewers keep working.
"""
from __future__ import annotations

import json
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


def _split_direction(normal, plane, centroid):
    """The half containing the centroid and that half's outward normal."""
    side_a = bool(float(centroid @ normal) <= plane)
    direction = normal if side_a else -normal
    half_plane = plane if side_a else -plane
    return side_a, direction, half_plane


def _split_metrics(normal, plane, vertices, centroid, resting_clearance, sample):
    """Insertability and cut status of one ligand for one split plane.

    The ligand belongs to the half containing its centroid and is pulled out
    along that half's outward normal (A: +n, B: -n).
    """
    side_a, direction, half_plane = _split_direction(normal, plane, centroid)
    worst = float(_path_worst(vertices, direction, half_plane, sample).min())
    signed = vertices @ normal - plane
    cut = bool(float(signed.max()) > 0.3 and float(signed.min()) < -0.3)
    return {
        'side_a': side_a,
        'worst': worst,
        'cut': cut,
        'insertable': bool(worst >= resting_clearance - 0.05),
    }


def _path_insertable(P, n, d, sample, threshold, h_step=0.5, max_travel=40.0):
    """Exact insertability test with an early exit once the clearance is too low.

    Returns the same boolean as _path_worst(P, n, d, sample).min() >= threshold,
    but stops as soon as the running worst drops below the threshold.
    """
    t_exit = np.maximum(0.0, d - P @ n)
    worst = np.full(len(P), np.inf)
    steps = int(np.ceil(min(t_exit.max(), max_travel) / h_step))
    for k in range(steps + 1):
        t = k * h_step
        mask = t < t_exit
        if not mask.any():
            break
        worst[mask] = np.minimum(worst[mask], sample(P[mask] + t * n))
        if worst.min() < threshold:
            return False
    return bool(worst.min() >= threshold)


def _plane_worst(vertices, centroid, normal, plane, sample):
    """Exact pull-out worst clearance of one ligand for a fixed plane."""
    _, direction, half_plane = _split_direction(normal, plane, centroid)
    return float(_path_worst(vertices, direction, half_plane, sample).min())


def _split_score(feasible, fraction, blocked_count):
    """Rank presets by volume balance first; path freedom only breaks ties."""
    return (-abs(fraction - 0.5)
            + 0.12 * (1.0 if feasible else 0.0)
            - 0.04 * blocked_count)


def _search_split_presets(ligand_infos, sample, sub_in, directions, fast: bool = True):
    """Rank split planes and return (presets, candidates).

    The ranking is volume balance first (small |fracA - 0.5|), then ligand 0's
    insertability and any other blocked ligands.  With fast=True other ligands
    are only tested for insertability (early exit) while ranking; their exact
    worst clearance is materialised only for the chosen presets.
    """
    centroid0 = ligand_infos[0]['centroid']
    ligand_count = len(ligand_infos)
    candidates = []
    for normal in directions:
        plane = float(centroid0 @ normal)
        if fast:
            first = _split_metrics(normal, plane, ligand_infos[0]['V'], centroid0,
                                   ligand_infos[0]['fit']['ligand_min_clearance'], sample)
            cut = []
            blocked = []
            for index in range(1, ligand_count):
                info = ligand_infos[index]
                _, direction, half_plane = _split_direction(normal, plane, info['centroid'])
                if not _path_insertable(info['V'], direction, half_plane, sample,
                                        info['fit']['ligand_min_clearance'] - 0.05):
                    blocked.append(index)
                signed = info['V'] @ normal - plane
                if float(signed.max()) > 0.3 and float(signed.min()) < -0.3:
                    cut.append(index)
        else:
            metrics = [_split_metrics(normal, plane, info['V'], info['centroid'],
                                      info['fit']['ligand_min_clearance'], sample)
                       for info in ligand_infos]
            first = metrics[0]
            cut = [k for k in range(1, ligand_count) if metrics[k]['cut']]
            blocked = [k for k in range(1, ligand_count)
                       if not metrics[k]['insertable']]
        fraction = float((sub_in @ normal <= plane).mean()) if len(sub_in) else 0.0
        candidates.append({
            'score': _split_score(first['insertable'], fraction, len(blocked)),
            'n': normal,
            'worst': first['worst'],
            'fracA': fraction,
            'feasible': bool(first['insertable']),
            'cut': cut,
            'blocked': blocked,
        })
    candidates.sort(key=lambda item: -item['score'])

    presets = []
    for item in candidates:
        normal = item['n']
        if all(np.degrees(np.arccos(np.clip(normal @ preset['n'], -1, 1))) > 25
               for preset in presets):
            preset = {
                'n': normal.tolist(),
                'd': float(centroid0 @ normal),
                'worst': item['worst'],
                'fracA': item['fracA'],
                'feasible': item['feasible'],
            }
            if ligand_count > 1:
                preset['cut'] = item['cut']
                preset['blocked'] = item['blocked']
            presets.append(preset)
        if len(presets) == 4:
            break

    if ligand_count > 1:
        for preset in presets:
            normal = np.asarray(preset['n'])
            plane = preset['d']
            worsts = [preset['worst']]
            for index in range(1, ligand_count):
                info = ligand_infos[index]
                worsts.append(_plane_worst(info['V'], info['centroid'], normal, plane, sample))
            preset['worst_all'] = float(min(worsts))
    return presets, candidates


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


def _as_list(value):
    if value is None:
        return []
    if isinstance(value, (list, tuple)):
        return list(value)
    return [value]


def _entry(sequence, index):
    return sequence[index] if 0 <= index < len(sequence) else None


_KEY_WEIGHTS = np.array([1.0, 1.7320508075688772, 3.141592653589793])
_KEY_TOLERANCE = 1e-3


def _edge_data(V: np.ndarray, F: np.ndarray) -> dict:
    """Per-triangle sorted edge lengths, continuous sort keys and centroids.

    The sort key is a continuous, positive-weighted sum of the sorted edge
    lengths.  Unlike a lexicographic sort it cannot be flipped by floating
    point noise on one coordinate while another coordinate differs a lot:
    triangles with close keys are close in all three edge lengths, so a local
    swap in the order stays within the copy tolerance.
    """
    edges = np.sort(ml.tri_edges(V, F), axis=1)
    keys = edges @ _KEY_WEIGHTS
    order = np.argsort(keys, kind='stable')
    return {
        'keys': keys,
        'order': order,
        'sorted': edges[order],
        'centroids': V[F].mean(1),
    }


def _edge_sets_match(source: dict, target: dict, atol: float = 2e-3) -> bool:
    """True when two triangle edge-triple multisets agree within atol.

    The fast path compares the canonically sorted rows.  A few triangles can
    still trade places when two distinct triples have nearly the same sort key
    (the key is continuous, so such rows are local neighbours); the fallback
    matches them with a small sliding window.
    """
    if len(source['sorted']) != len(target['sorted']):
        return False
    if np.allclose(source['sorted'], target['sorted'], atol=atol):
        return True
    return _local_multiset_match(source['sorted'], target['sorted'], atol)


def _local_multiset_match(source: np.ndarray, target: np.ndarray,
                          atol: float, window: int = 128) -> bool:
    count = len(source)
    used = np.zeros(count, dtype=bool)
    for index in range(count):
        row = source[index]
        best = -1
        best_distance = atol
        lower = max(0, index - window)
        upper = min(count, index + window + 1)
        for candidate in range(lower, upper):
            if used[candidate]:
                continue
            distance = float(np.abs(target[candidate] - row).max())
            if distance <= best_distance:
                best = candidate
                best_distance = distance
        if best < 0:
            return False
        used[best] = True
    return True


def _runs(keys_sorted: np.ndarray, tolerance: float = _KEY_TOLERANCE):
    """Split a sorted key array into runs whose neighbouring gap is <= tolerance."""
    runs = []
    start = 0
    for index in range(1, len(keys_sorted)):
        if keys_sorted[index] - keys_sorted[index - 1] > tolerance:
            runs.append((start, index))
            start = index
    runs.append((start, len(keys_sorted)))
    return runs


def _fingerprint_orders(ligand: dict, component: dict):
    """Order triangles by a rigid-invariant distance fingerprint.

    Used when the sort keys leave large ambiguous runs (for example a highly
    symmetric icosphere): the distance from each triangle centroid to all
    other centroids is invariant under a rigid transform, so corresponding
    triangles receive the same ordering even if the triangle order differs.
    """
    source = ligand['centroids']
    target = component['centroids']
    order_source = ligand['order']
    order_target = component['order']
    runs_source = _runs(ligand['keys'][order_source])
    runs_target = _runs(component['keys'][order_target])
    if [stop - start for start, stop in runs_source] != [
            stop - start for start, stop in runs_target]:
        return None
    total = sum(stop - start for start, stop in runs_source if stop - start > 1) * len(source)
    if total > 2_000_000:
        return None

    def fingerprint(centroids, indices):
        result = {}
        for index in indices:
            distances = np.linalg.norm(centroids - centroids[index], axis=1)
            result[index] = tuple(np.round(np.sort(distances), 4))
        return result

    paired_source = []
    paired_target = []
    for (start, stop), (target_start, target_stop) in zip(runs_source, runs_target):
        members_source = order_source[start:stop]
        members_target = order_target[target_start:target_stop]
        if len(members_source) == 1:
            paired_source.append(members_source[0])
            paired_target.append(members_target[0])
            continue
        prints_source = fingerprint(source, members_source)
        prints_target = fingerprint(target, members_target)
        paired_source.extend(sorted(members_source, key=lambda index: prints_source[index]))
        paired_target.extend(sorted(members_target, key=lambda index: prints_target[index]))
    if len(paired_source) != len(source):
        return None
    return np.array(paired_source), np.array(paired_target)


def _refine_transform(R, t, source: np.ndarray, target: np.ndarray, iterations: int = 3):
    """Refine a rigid transform by nearest-neighbour correspondence."""
    from scipy.spatial import cKDTree
    tree = cKDTree(target)
    for _ in range(iterations):
        moved = source @ R.T + t
        _, nearest = tree.query(moved, k=1)
        R, t = ml.kabsch(source, target[nearest])
    distance, _ = tree.query(source @ R.T + t, k=1)
    return R, t, float(np.sqrt((distance ** 2).mean()))


def _ransac_transform(source: np.ndarray, target: np.ndarray,
                      tolerance: float = 2e-3, max_attempts: int = 256):
    """Fallback transform search for congruent point sets without a good pairing.

    Only used when the canonical pairing is ambiguous (a mesh made of many
    congruent triangles, such as a sphere) and the triangle order differs.
    Three non-collinear anchor centroids with distinct pairwise distances fix a
    rigid transform; candidates are verified with nearest-neighbour RMSD.
    """
    from scipy.spatial import cKDTree
    count = len(source)
    if count < 3 or count > 2000:
        return None

    anchor = None
    for i1 in range(1, min(count, 40)):
        for i2 in range(i1 + 1, min(count, 40)):
            d01 = float(np.linalg.norm(source[i1] - source[0]))
            d02 = float(np.linalg.norm(source[i2] - source[0]))
            d12 = float(np.linalg.norm(source[i2] - source[i1]))
            if min(d01, d02, d12) < 1e-6:
                continue
            if min(abs(d01 - d02), abs(d01 - d12), abs(d02 - d12)) < 1e-2:
                continue
            if np.linalg.norm(np.cross(source[i1] - source[0], source[i2] - source[0])) < 1e-4:
                continue
            anchor = (i1, i2, d01, d02, d12)
            break
        if anchor is not None:
            break
    if anchor is None:
        return None
    i1, i2, d01, d02, d12 = anchor
    tree = cKDTree(target)
    anchors_source = source[[0, i1, i2]]
    best = None
    attempts = 0
    for j0 in range(count):
        candidates_1 = [j for j in tree.query_ball_point(target[j0], d01 + tolerance)
                        if abs(np.linalg.norm(target[j] - target[j0]) - d01) <= tolerance]
        candidates_2 = [j for j in tree.query_ball_point(target[j0], d02 + tolerance)
                        if abs(np.linalg.norm(target[j] - target[j0]) - d02) <= tolerance]
        for j1 in candidates_1:
            for j2 in candidates_2:
                if j1 == j2:
                    continue
                if abs(np.linalg.norm(target[j2] - target[j1]) - d12) > tolerance:
                    continue
                R, t = ml.kabsch(anchors_source, target[[j0, j1, j2]])
                R, t, rmsd = _refine_transform(R, t, source, target)
                attempts += 1
                if best is None or rmsd < best[2]:
                    best = (R, t, rmsd)
                if rmsd < 1e-3 or attempts >= max_attempts:
                    return best
    return best


def _match_copy_transform(ligand: dict, component: dict):
    """Rigid transform from a ligand to its copy, plus the residual RMSD.

    Triangles are first paired in the canonical order implied by their sorted
    edge triples.  Isolated keys give an unambiguous Kabsch seed; when the key
    runs are ambiguous (congruent triangles) the pairings are refined with
    rigid-invariant distance fingerprints, and every candidate transform is
    polished with nearest-neighbour matching.
    """
    source = ligand['centroids']
    target = component['centroids']
    order_source = ligand['order']
    order_target = component['order']
    starts = [ml.kabsch(source[order_source], target[order_target])]

    runs_source = _runs(ligand['keys'][order_source])
    runs_target = _runs(component['keys'][order_target])
    if [stop - start for start, stop in runs_source] == [
            stop - start for start, stop in runs_target]:
        singleton = [(order_source[start], order_target[target_start])
                     for (start, stop), (target_start, target_stop)
                     in zip(runs_source, runs_target)
                     if stop - start == 1]
        if len(singleton) >= 3:
            source_indices = np.array([pair[0] for pair in singleton])
            target_indices = np.array([pair[1] for pair in singleton])
            starts.append(ml.kabsch(source[source_indices], target[target_indices]))
        else:
            fingerprint = _fingerprint_orders(ligand, component)
            if fingerprint is not None:
                starts.append(ml.kabsch(source[fingerprint[0]], target[fingerprint[1]]))

    best = None
    for R, t in starts:
        R, t, rmsd = _refine_transform(R, t, source, target)
        if best is None or rmsd < best[2]:
            best = (R, t, rmsd)
    if best is None or best[2] > 0.01:
        fallback = _ransac_transform(source, target)
        if fallback is not None and (best is None or fallback[2] < best[2]):
            best = fallback
    return best


def _ligand_fit(Vl, Fl, Vmain, Fmain, centroid, target, source):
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
        raise ValueError(f'ligand mesh {source!s} has zero surface area')

    def area_fraction(threshold):
        return float(face_area[(d_lig[Fl] < threshold).all(1)].sum() / total_area)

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
    return fit, d_lig


def _sdf_meta(lo, h, dims, section):
    return {'origin': lo.tolist(), 'h': float(h), 'dims': dims.tolist(),
            'range': 8.0, 'section': section}


def prepare(receptor, ligands, *, receptor_name=None,
            ligand_names=None, ligand_roles=None, units='auto', h=0.5,
            clearance=0.2, out_dir=None, log=None) -> bytes:
    """Prepare a receptor with one or more ligands and return ASM1 bundle bytes.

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
    components = ml.split_components(Vr, Fr)
    component_volumes = [ml.mesh_volume(V, F) for V, F in components]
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
        data = _edge_data(V, F)
        data['centroid'] = V.mean(0)
        component_info.append(data)

    used_copies: set[int] = set()
    ligand_infos: list[dict] = []
    for index, (V, F) in enumerate(loaded_ligands):
        source = ligand_paths[index]
        data = _edge_data(V, F)
        own_centroid = V.mean(0)
        matches = []
        for component_index, info in enumerate(component_info):
            if info is None or component_index in used_copies:
                continue
            component_V, component_F = components[component_index]
            if (len(component_V) != len(V) or len(component_F) != len(F)):
                continue
            if _edge_sets_match(info, data):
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
                R, t, rmsd = _match_copy_transform(data, component_info[best])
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
             f'{ml.mesh_volume(*cavity):.1f} A^3')
    if extra:
        note(f'{len(extra)} additional negative-volume component(s) recorded in extra')

    # ---- exact fit numbers per ligand ------------------------------------------
    target = float(clearance)
    for index, info in enumerate(ligand_infos):
        fit, d_lig = _ligand_fit(info['V'], info['F'], Vmain, Fmain,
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

    lo_r, h, dims_r, enc_r, D_r = ml.sdf_grid(
        Vmain, Fmain, h=h, progress=progress('receptor SDF'))
    volume_grid = float((D_r < 0).sum() * h ** 3)
    volume_mesh = ml.mesh_volume(Vmain, Fmain)
    note(f'receptor SDF {tuple(dims_r)}: solid volume from grid {volume_grid:.0f} A^3 '
         f'vs mesh {volume_mesh:.0f} A^3')

    for index, info in enumerate(ligand_infos):
        lo_l, _, dims_l, enc_l, _ = ml.sdf_grid(info['V'], info['F'], h=h)
        info['sdf'] = _sdf_meta(lo_l, h, dims_l, f'sdf_lig{index}')
        info['sdf_encoded'] = enc_l

    # ---- split-direction search (plane through ligand 0's centroid) ------------
    sample = _make_sampler(lo_r, h, dims_r, D_r)
    sub = np.stack(np.meshgrid(
        *[lo_r[axis] + h * np.arange(0, dims_r[axis], 2) for axis in range(3)],
        indexing='ij'), -1).reshape(-1, 3)
    inside = D_r[::2, ::2, ::2].reshape(-1) < 0
    sub_in = sub[inside]
    ligand_count = len(ligand_infos)
    presets, candidates = _search_split_presets(
        ligand_infos, sample, sub_in, _fib_sphere(800), fast=True)
    feasible_count = sum(1 for item in candidates if item['feasible'])
    note(f'split search: {feasible_count}/{len(candidates)} directions allow ligand 1 to be '
         'pulled out; best ' + ', '.join(
             'worst %.2f A fracA %.2f' % (preset['worst'], preset['fracA'])
             for preset in presets))

    # ---- bundle sections --------------------------------------------------------
    sections: dict[str, np.ndarray] = {}

    def add_mesh(prefix, V, F):
        quantised, _ = ml.quantize_positions(V)
        sections[prefix + '_pos'] = np.ascontiguousarray(quantised)
        sections[prefix + '_idx'] = np.ascontiguousarray(F.astype(np.uint32))

    add_mesh('rec', Vmain, Fmain)
    if ligand_count == 1:
        add_mesh('lig', ligand_infos[0]['V'], ligand_infos[0]['F'])
    else:
        for index, info in enumerate(ligand_infos):
            add_mesh(f'lig{index}', info['V'], info['F'])
    if cavity is not None:
        add_mesh('cav', cavity[0], cavity[1])
    sections['sdf_rec'] = np.ascontiguousarray(enc_r.reshape(-1))
    if ligand_count == 1:
        sections['sdf_lig'] = np.ascontiguousarray(ligand_infos[0]['sdf_encoded'].reshape(-1))
    else:
        for index, info in enumerate(ligand_infos):
            sections[f'sdf_lig{index}'] = np.ascontiguousarray(
                info['sdf_encoded'].reshape(-1))
        sections['lig_pos'] = sections['lig0_pos']
        sections['lig_idx'] = sections['lig0_idx']
        sections['sdf_lig'] = sections['sdf_lig0']

    # ---- metadata ---------------------------------------------------------------
    receptor_meta = dict(_part_stats(Vmain, Fmain), name=receptor_name,
                         pos='rec_pos', idx='rec_idx')
    cavity_meta = (dict(_part_stats(*cavity), name='cavity',
                        pos='cav_pos', idx='cav_idx') if cavity is not None else None)
    extra_meta = [_part_stats(V, F) for V, F in extra]
    receptor_sdf = _sdf_meta(lo_r, h, dims_r, 'sdf_rec')
    receptor_sdf['volume_grid'] = volume_grid

    if ligand_count == 1:
        info = ligand_infos[0]
        meta = {
            'format': 'asm1',
            'units': 'angstrom',
            'sections': [],
            'receptor': receptor_meta,
            'ligand': dict(_part_stats(info['V'], info['F']), name=info['name'],
                           pos='lig_pos', idx='lig_idx',
                           centroid=info['centroid'].tolist()),
            'cavity': cavity_meta,
            'extra': extra_meta,
            'alignment': info['alignment'],
            'sdf': {
                'receptor': receptor_sdf,
                'ligand': {**info['sdf'], 'section': 'sdf_lig'},
            },
            'fit': info['fit'],
            'split_presets': presets,
        }
    else:
        entries = []
        for index, info in enumerate(ligand_infos):
            entry = dict(_part_stats(info['V'], info['F']), name=info['name'],
                         role=info['role'], pos=f'lig{index}_pos', idx=f'lig{index}_idx',
                         alignment=info['alignment'],
                         sdf=info['sdf'], fit=info['fit'])
            entries.append(entry)
        legacy = {key: value for key, value in entries[0].items()
                  if key not in ('alignment', 'sdf', 'fit')}
        legacy['pos'] = 'lig_pos'
        legacy['idx'] = 'lig_idx'
        legacy_sdf = dict(entries[0]['sdf'])
        legacy_sdf['section'] = 'sdf_lig'
        meta = {
            'format': 'asm1',
            'units': 'angstrom',
            'sections': [],
            'receptor': receptor_meta,
            'ligand': legacy,
            'cavity': cavity_meta,
            'extra': extra_meta,
            'alignment': entries[0]['alignment'],
            'sdf': {'receptor': receptor_sdf, 'ligand': legacy_sdf},
            'fit': entries[0]['fit'],
            'split_presets': presets,
            'ligands': entries,
        }

    blob = write_bundle(meta, sections)
    note('prepared bundle (%.2f MB gzipped)' % (len(blob) / 1e6))

    # ---- optional exports -------------------------------------------------------
    if out_dir is not None:
        out = Path(out_dir)
        out.mkdir(parents=True, exist_ok=True)
        (out / 'model-data.blob').write_bytes(blob)
        ml.write_stl(str(out / f'receptor_{_file_safe(receptor_name)}.stl'), Vmain, Fmain)
        if ligand_count == 1:
            info = ligand_infos[0]
            ml.write_stl(str(out / f'ligand_{_file_safe(info["name"])}.stl'),
                         info['V'] - info['centroid'], info['F'])
        else:
            for index, info in enumerate(ligand_infos):
                ml.write_stl(str(out / f'ligand_{index}_{_file_safe(info["name"])}.stl'),
                             info['V'] - info['centroid'], info['F'])
        if cavity is not None:
            ml.write_stl(str(out / 'cavity.stl'), cavity[0], cavity[1])
        with open(out / 'report.json', 'w', encoding='utf-8') as handle:
            json.dump(report_module.report_dict(meta), handle, ensure_ascii=False, indent=2)
        with open(out / 'report.md', 'w', encoding='utf-8') as handle:
            handle.write(report_module.render_report(meta))
        note(f'wrote exports to {out!s}')
    return blob

"""Split preset search: plane metrics, cut/blocked checks and ranking."""
from __future__ import annotations

import numpy as np


def fib_sphere(n: int) -> np.ndarray:
    i = np.arange(n) + 0.5
    phi = np.arccos(1 - 2 * i / n)
    theta = np.pi * (1 + 5 ** 0.5) * i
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


def inside_samples(lo, h, dims, D) -> np.ndarray:
    """Every second grid point inside the solid, used for the A-half volume fraction."""
    sub = np.stack(np.meshgrid(
        *[lo[axis] + h * np.arange(0, dims[axis], 2) for axis in range(3)],
        indexing='ij'), -1).reshape(-1, 3)
    inside = D[::2, ::2, ::2].reshape(-1) < 0
    return sub[inside]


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


def split_metrics(normal, plane, vertices, centroid, resting_clearance, sample):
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


def split_score(feasible, fraction, blocked_count):
    """Rank presets by volume balance first; path freedom only breaks ties."""
    return (-abs(fraction - 0.5)
            + 0.12 * (1.0 if feasible else 0.0)
            - 0.04 * blocked_count)


def search_split_presets(ligand_infos, sample, sub_in, directions, fast: bool = True):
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
            first = split_metrics(normal, plane, ligand_infos[0]['V'], centroid0,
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
            metrics = [split_metrics(normal, plane, info['V'], info['centroid'],
                                     info['fit']['ligand_min_clearance'], sample)
                       for info in ligand_infos]
            first = metrics[0]
            cut = [k for k in range(1, ligand_count) if metrics[k]['cut']]
            blocked = [k for k in range(1, ligand_count)
                       if not metrics[k]['insertable']]
        fraction = float((sub_in @ normal <= plane).mean()) if len(sub_in) else 0.0
        candidates.append({
            'score': split_score(first['insertable'], fraction, len(blocked)),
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

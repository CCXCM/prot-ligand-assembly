"""Ligand copy matching: Kabsch, edge fingerprints, RANSAC seed and refinement."""
from __future__ import annotations

import numpy as np

from ..geometry.mesh import tri_edges

_KEY_WEIGHTS = np.array([1.0, 1.7320508075688772, 3.141592653589793])
_KEY_TOLERANCE = 1e-3


def kabsch(A, B):
    """Rigid transform (R, t) with B ~ A @ R.T + t."""
    ca, cb = A.mean(0), B.mean(0)
    H = (A - ca).T @ (B - cb)
    U, S, Vt = np.linalg.svd(H)
    d = np.sign(np.linalg.det(Vt.T @ U.T))
    R = Vt.T @ np.diag([1, 1, d]) @ U.T
    return R, cb - R @ ca


def edge_data(V: np.ndarray, F: np.ndarray) -> dict:
    """Per-triangle sorted edge lengths, continuous sort keys and centroids.

    The sort key is a continuous, positive-weighted sum of the sorted edge
    lengths.  Unlike a lexicographic sort it cannot be flipped by floating
    point noise on one coordinate while another coordinate differs a lot:
    triangles with close keys are close in all three edge lengths, so a local
    swap in the order stays within the copy tolerance.
    """
    edges = np.sort(tri_edges(V, F), axis=1)
    keys = edges @ _KEY_WEIGHTS
    order = np.argsort(keys, kind='stable')
    return {
        'keys': keys,
        'order': order,
        'sorted': edges[order],
        'centroids': V[F].mean(1),
    }


def edge_sets_match(source: dict, target: dict, atol: float = 2e-3) -> bool:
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


def refine_transform(R, t, source: np.ndarray, target: np.ndarray, iterations: int = 3):
    """Refine a rigid transform by nearest-neighbour correspondence."""
    from scipy.spatial import cKDTree
    tree = cKDTree(target)
    for _ in range(iterations):
        moved = source @ R.T + t
        _, nearest = tree.query(moved, k=1)
        R, t = kabsch(source, target[nearest])
    distance, _ = tree.query(source @ R.T + t, k=1)
    return R, t, float(np.sqrt((distance ** 2).mean()))


def ransac_transform(source: np.ndarray, target: np.ndarray,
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
                R, t = kabsch(anchors_source, target[[j0, j1, j2]])
                R, t, rmsd = refine_transform(R, t, source, target)
                attempts += 1
                if best is None or rmsd < best[2]:
                    best = (R, t, rmsd)
                if rmsd < 1e-3 or attempts >= max_attempts:
                    return best
    return best


def match_copy_transform(ligand: dict, component: dict):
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
    starts = [kabsch(source[order_source], target[order_target])]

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
            starts.append(kabsch(source[source_indices], target[target_indices]))
        else:
            fingerprint = _fingerprint_orders(ligand, component)
            if fingerprint is not None:
                starts.append(kabsch(source[fingerprint[0]], target[fingerprint[1]]))

    best = None
    for R, t in starts:
        R, t, rmsd = refine_transform(R, t, source, target)
        if best is None or rmsd < best[2]:
            best = (R, t, rmsd)
    if best is None or best[2] > 0.01:
        fallback = ransac_transform(source, target)
        if fallback is not None and (best is None or fallback[2] < best[2]):
            best = fallback
    return best

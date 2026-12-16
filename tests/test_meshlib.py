"""Tests for the geometry and SDF kernels (asmfit.geometry.mesh, asmfit.analysis.sdf)."""
from __future__ import annotations

import numpy as np

from asmfit.analysis import sdf as sdf_module
from asmfit.analysis.align import kabsch
from asmfit.geometry import mesh as ml
from conftest import icosphere, rotation_matrix


def cube():
    V = np.array([
        [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
        [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1],
    ], dtype=np.float64)
    F = np.array([
        [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7],
        [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5],
        [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
    ], dtype=np.int64)
    return V, F


def test_mesh_module_has_no_duplicate_sdf_kernels():
    for name in ('signed_distance', 'sdf_grid', 'decode_sdf'):
        assert not hasattr(ml, name)
        assert callable(getattr(sdf_module, name))


def test_weld_merges_duplicates():
    P = np.array([
        [0, 0, 0], [1, 0, 0], [0, 1, 0],
        [1, 0, 0], [0, 1, 0], [0, 0, 0],
    ], dtype=np.float64)
    T = np.array([[0, 1, 2], [3, 4, 5]], dtype=np.int64)
    V, F = ml.weld(P, T)
    assert V.shape == (3, 3)
    assert F.shape == (2, 3)
    for old, new in zip(T, F):
        assert np.allclose(P[old], V[new])


def test_components_labels_disjoint_meshes():
    V = np.array([
        [0, 0, 0], [1, 0, 0], [0, 1, 0],
        [5, 5, 5], [6, 5, 5], [5, 6, 5],
    ], dtype=np.float64)
    F = np.array([[0, 1, 2], [3, 4, 5]], dtype=np.int64)
    labels = ml.components(V, F)
    assert labels[0] == labels[1] == labels[2]
    assert labels[3] == labels[4] == labels[5]
    assert labels[0] != labels[3]
    parts = ml.split_components(V, F)
    assert [len(part[0]) for part in parts] == [3, 3]
    assert np.allclose(parts[0][0], V[:3])


def test_mesh_volume_of_cube():
    V, F = cube()
    assert ml.mesh_volume(V, F) == 1.0
    assert ml.mesh_area(V, F) == 6.0
    assert ml.mesh_volume(V, F[:, ::-1]) == -1.0


def test_kabsch_recovers_rotation_and_translation():
    rng = np.random.default_rng(7)
    A = rng.normal(size=(32, 3))
    R = rotation_matrix([0.3, 1.2, -0.4], 0.9)
    t = np.array([2.0, -1.0, 5.0])
    B = A @ R.T + t
    recovered_R, recovered_t = kabsch(A, B)
    assert np.allclose(recovered_R, R, atol=1e-12)
    assert np.allclose(recovered_t, t, atol=1e-12)


def test_signed_distance_matches_brute_force():
    V, F = icosphere(radius=2.0, subdiv=1)
    rng = np.random.default_rng(3)
    P = rng.normal(size=(25, 3)) * 2.5
    P = np.vstack([P, [[0, 0, 0], [2.0, 0, 0], [0, 0, 2.5], [0.5, 0.2, -0.3]]])
    d = sdf_module.signed_distance(P, V, F, k=len(V))

    A, B, C = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    Q, _ = ml.closest_on_triangles(P[:, None, :], A[None], B[None], C[None])
    distance = np.linalg.norm(P[:, None, :] - Q, axis=2).min(axis=1)
    sign = np.where(np.linalg.norm(P, axis=1) < 2.0, -1.0, 1.0)
    assert np.allclose(d, distance * sign, atol=1e-9)
    assert (d[np.linalg.norm(P, axis=1) < 2.0] < 0).all()
    assert (d[np.linalg.norm(P, axis=1) > 2.0] > 0).all()


def test_signed_distance_edge_feature_uses_order_independent_key():
    # Regression: a point whose closest feature is an edge with descending vertex ids in its
    # face used to look up the wrong edge and flip the pseudo-normal sign. The point is outside
    # the sphere (|p| > 2), so the signed distance must be positive.
    V, F = icosphere(radius=2.0, subdiv=2)
    perm = np.random.default_rng(7).permutation(len(V))
    Vp = V[perm]
    Fp = np.argsort(perm)[F]
    p = np.array([[-2.1901634890826847, -0.6053463001986422, -0.1994870122560817]])
    d = sdf_module.signed_distance(p, Vp, Fp)[0]
    A, B, C = Vp[Fp[:, 0]], Vp[Fp[:, 1]], Vp[Fp[:, 2]]
    Q, _ = ml.closest_on_triangles(p[:, None, :], A[None], B[None], C[None])
    distance = np.linalg.norm(p[:, None, :] - Q, axis=2).min()
    assert np.isclose(d, distance, atol=1e-9)


def test_sdf_grid_and_decode_are_consistent():
    V, F = icosphere(radius=2.0, subdiv=1)
    origin, h, dims, encoded, decoded = sdf_module.sdf_grid(V, F, h=0.5)
    assert h == 0.5
    assert encoded.dtype == np.int8
    assert encoded.shape == (int(np.prod(dims)),)
    assert np.allclose(origin, V.min(0) - 3.0)
    # Decoding is exact for values inside the encoded range and preserves the sign.
    assert np.allclose(sdf_module.decode_sdf(encoded),
                       np.clip(decoded.reshape(-1), -8.0, 8.0), atol=0.08)
    assert decoded.min() < 0 < decoded.max()
    grid = encoded.reshape(tuple(int(dim) for dim in dims))
    centre = tuple(((np.array([0.0, 0.0, 0.0]) - origin) / h).astype(int))
    assert grid[centre] < 0

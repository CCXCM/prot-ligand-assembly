"""Signed distance field kernels: exact signed distance, SDF grids and decoding."""
from __future__ import annotations

import numpy as np

from ..geometry.mesh import (
    angle_weighted_normals,
    area_weighted_normals,
    closest_on_triangles,
    corner_angles,
    edge_face_map,
    face_normals,
    vertex_faces,
)


def signed_distance(P, V, F, tree=None, k=8, chunk=4000, progress=None):
    """Exact signed distance from points P to the closed triangle mesh (V, F).

    Negative = inside the solid. The sign uses the angle-weighted pseudo-normal of the feature
    (face / edge / vertex) that contains the closest point (Baerentzen & Aanaes 2005), which stays
    correct on the creases of a molecular surface where interpolated vertex normals fail."""
    from scipy.spatial import cKDTree
    if tree is None:
        tree = cKDTree(V)
    nV = len(V)
    vt = vertex_faces(nV, F)
    N = angle_weighted_normals(V, F)
    fn = face_normals(V, F)
    fnu = fn / np.maximum(np.linalg.norm(fn, axis=1, keepdims=True), 1e-20)
    ang = corner_angles(V, F)
    ukeys, ef1, ef2 = edge_face_map(F)
    P = np.asarray(P, dtype=np.float64)
    out = np.empty(len(P))

    def edge_weight(face, a, b):
        fa = F[face]
        ka = np.argmax(fa == a[:, None], axis=1); kb = np.argmax(fa == b[:, None], axis=1)
        return ang[face, ka] + ang[face, kb]

    for s in range(0, len(P), chunk):
        q = P[s:s + chunk]
        _, idx = tree.query(q, k=min(k, nV))
        cand = vt[idx].reshape(len(q), -1)
        valid = cand >= 0
        cf = np.where(valid, cand, 0)
        A, B, C = V[F[cf, 0]], V[F[cf, 1]], V[F[cf, 2]]
        Q, (u, v, w) = closest_on_triangles(q[:, None, :], A, B, C)
        d = np.linalg.norm(q[:, None, :] - Q, axis=2)
        # interpolated sign: only used to break ties against candidates with no definite sign
        pn = u[..., None] * N[F[cf, 0]] + v[..., None] * N[F[cf, 1]] + w[..., None] * N[F[cf, 2]]
        sg = np.sign((q[:, None, :] - Q) * pn).sum(-1)
        ar = np.arange(len(q))
        j = np.where(valid, d + np.where(sg == 0, 1e-9, 0.0), np.inf).argmin(1)
        bf = cf[ar, j]; ub, vb, wb = u[ar, j], v[ar, j], w[ar, j]
        f0, f1, f2 = F[bf, 0], F[bf, 1], F[bf, 2]
        pos = (ub > 0).astype(int) + (vb > 0).astype(int) + (wb > 0).astype(int)
        feat = np.where((pos == 3)[:, None], fnu[bf], 0.0)                       # face interior
        vtx = np.where(ub > 0, f0, np.where(vb > 0, f1, f2))
        feat = np.where((pos == 1)[:, None], N[vtx], feat)                       # vertex
        ea = np.where(ub <= 0, f1, f0)
        eb = np.where(ub <= 0, f2, np.where(vb <= 0, f2, f1))
        # edge_face_map keys are order-independent (min, max); sorting before lookup avoids
        # picking an unrelated edge (and its normal) when ea > eb.
        e_lo = np.minimum(ea, eb)
        e_hi = np.maximum(ea, eb)
        ei = np.clip(np.searchsorted(ukeys, e_lo.astype(np.int64) * nV + e_hi), 0, len(ukeys) - 1)
        adj = np.where(ef1[ei] == bf, ef2[ei], ef1[ei])
        pen = edge_weight(bf, ea, eb)[:, None] * fnu[bf] + edge_weight(adj, ea, eb)[:, None] * fnu[adj]
        feat = np.where((pos == 2)[:, None], pen, feat)                         # edge
        sgn = np.sign(((q - Q[ar, j]) * feat).sum(-1))
        out[s:s + chunk] = d[ar, j] * np.where(sgn < 0, -1.0, 1.0)
        if progress:
            progress(min(s + chunk, len(P)), len(P))
    return out


def sdf_grid(V, F, h=0.5, pad=3.0, range_=8.0, near=2.0, progress=None):
    """Sample the signed distance field of a closed mesh on a regular grid.

    Near the surface (<= near angstrom) the distance is exact (point-to-triangle); farther away
    it is the distance to the nearest vertex with the sign taken from that vertex's normal.
    Returns (origin, h, dims, int8-encoded values, decoded values).
    Encoding: v = sign(d)*sqrt(min(|d|,R)/R)*127, so precision is highest near the surface."""
    from scipy.spatial import cKDTree
    tree = cKDTree(V)
    lo = V.min(0) - pad; hi = V.max(0) + pad
    dims = np.ceil((hi - lo) / h).astype(int) + 1
    gx = lo[0] + h * np.arange(dims[0]); gy = lo[1] + h * np.arange(dims[1]); gz = lo[2] + h * np.arange(dims[2])
    G = np.stack(np.meshgrid(gx, gy, gz, indexing='ij'), -1).reshape(-1, 3)
    d1, i1 = tree.query(G, k=1)
    D = d1.copy()
    far = d1 > near
    Na = area_weighted_normals(V, F)
    sg = np.sign(((G[far] - V[i1[far]]) * Na[i1[far]]).sum(1)); sg[sg == 0] = 1.0
    D[far] *= sg
    near_idx = np.where(~far)[0]
    D[near_idx] = signed_distance(G[near_idx], V, F, tree=tree, k=6, progress=progress)
    enc = np.round(np.sign(D) * np.sqrt(np.minimum(np.abs(D), range_) / range_) * 127.0).astype(np.int8)
    return lo, h, dims, enc, D.reshape(dims)


def decode_sdf(enc, range_=8.0):
    v = enc.astype(np.float64) / 127.0
    return np.sign(v) * v * v * range_

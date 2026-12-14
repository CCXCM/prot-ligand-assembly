"""Numpy-only mesh kernels for the 3D-print assembly viewer."""
import struct
import numpy as np

def parse_surface(path):
    """Parse a PyMOL-exported VRML2 IndexedFaceSet -> (points[N,3], triangles[M,3])."""
    txt = open(path, 'r', encoding='utf-8', errors='replace').read()
    i = txt.index('point ['); j = txt.index(']', i)
    pts = np.fromstring(txt[i + 7:j].replace(',', ' '), sep=' ').reshape(-1, 3)
    k = txt.index('coordIndex [', j); l = txt.index(']', k)
    idx = np.fromstring(txt[k + 12:l].replace(',', ' '), sep=' ')
    tri = idx[idx >= 0].astype(np.int64).reshape(-1, 3)
    return pts, tri

def weld(pts, tri):
    """Merge identical vertices; returns (unique verts, re-indexed triangles)."""
    u, inv = np.unique(pts, axis=0, return_inverse=True)
    return u, inv.reshape(-1)[tri]

def face_normals(V, F):
    return np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])

def area_weighted_normals(V, F):
    fn = face_normals(V, F)
    N = np.zeros_like(V)
    for k in range(3):
        np.add.at(N, F[:, k], fn)
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-20)
    return N

def angle_weighted_normals(V, F):
    """Unit normals weighted by the corner angle (Baerentzen & Aanaes pseudo-normals)."""
    p0, p1, p2 = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    fn = np.cross(p1 - p0, p2 - p0)
    fnu = fn / np.maximum(np.linalg.norm(fn, axis=1, keepdims=True), 1e-20)
    def corner(a, b, c):
        e1, e2 = b - a, c - a
        cosang = (e1 * e2).sum(1) / (np.linalg.norm(e1, axis=1) * np.linalg.norm(e2, axis=1) + 1e-20)
        return np.arccos(np.clip(cosang, -1.0, 1.0))
    N = np.zeros_like(V)
    for k, ang in enumerate((corner(p0, p1, p2), corner(p1, p2, p0), corner(p2, p0, p1))):
        np.add.at(N, F[:, k], fnu * ang[:, None])
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-20)
    return N

def components(V, F):
    """Connected-component label per vertex (union-find)."""
    e = np.sort(np.vstack([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]]), axis=1)
    parent = list(range(len(V)))
    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]; a = parent[a]
        return a
    for a, b in e.tolist():
        ra, rb = find(a), find(b)
        if ra != rb: parent[rb] = ra
    return np.array([find(i) for i in range(len(V))])

def split_components(V, F):
    """-> list of (V, F) sub-meshes, largest first."""
    roots = components(V, F)
    ids, counts = np.unique(roots, return_counts=True)
    out = []
    for cid in ids[np.argsort(-counts)]:
        m = roots == cid
        out.append((V[m], (np.cumsum(m) - 1)[F[m[F].all(1)]]))
    return out

def tri_edges(V, F):
    """Ordered edge lengths of every triangle (M,3)."""
    return np.stack([np.linalg.norm(V[F[:, a]] - V[F[:, b]], axis=1)
                     for a, b in ((0, 1), (1, 2), (2, 0))], 1)

def edge_report(F):
    e = np.sort(np.vstack([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]]), axis=1)
    ue, cnt = np.unique(e, axis=0, return_counts=True)
    return {'edges': int(len(ue)), 'boundary': int((cnt == 1).sum()),
            'manifold': int((cnt == 2).sum()), 'nonmanifold': int((cnt > 2).sum())}

def mesh_volume(V, F):
    p0, p1, p2 = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    return float(np.einsum('ij,ij->i', p0, np.cross(p1 - p0, p2 - p0)).sum() / 6.0)

def mesh_area(V, F):
    return float(0.5 * np.linalg.norm(face_normals(V, F), axis=1).sum())

def vertex_faces(nV, F):
    """Padded vertex -> incident faces table (nV, max_valence), -1 padded."""
    flat = F.ravel()
    order = np.argsort(flat, kind='stable')
    vs = flat[order]; fs = np.repeat(np.arange(len(F)), 3)[order]
    start = np.searchsorted(vs, np.arange(nV)); end = np.searchsorted(vs, np.arange(nV), side='right')
    cnt = end - start; M = int(cnt.max())
    vt = np.full((nV, M), -1, np.int64)
    vt[vs, np.arange(len(vs)) - np.repeat(start, cnt)] = fs
    return vt

def closest_on_triangles(P, A, B, C):
    """Closest point on triangles (Ericson 5.1.5). P/A/B/C broadcast to (...,3).
    Returns (Q, (u, v, w)) with Q = u*A + v*B + w*C."""
    ab, ac, ap = B - A, C - A, P - A
    d1 = (ab * ap).sum(-1); d2 = (ac * ap).sum(-1)
    bp = P - B; d3 = (ab * bp).sum(-1); d4 = (ac * bp).sum(-1)
    cp = P - C; d5 = (ab * cp).sum(-1); d6 = (ac * cp).sum(-1)
    vc = d1 * d4 - d3 * d2; vb = d5 * d2 - d1 * d6; va = d3 * d6 - d5 * d4
    den = va + vb + vc
    den = np.where(np.abs(den) > 1e-30, den, 1.0)
    u, v, w = va / den, vb / den, vc / den
    def safe_div(a, b):
        return a / np.where(np.abs(b) > 1e-30, b, 1.0)
    m = (va <= 0) & ((d4 - d3) >= 0) & ((d5 - d6) >= 0)          # edge BC
    t = safe_div(d4 - d3, (d4 - d3) + (d5 - d6))
    u = np.where(m, 0.0, u); v = np.where(m, 1 - t, v); w = np.where(m, t, w)
    m = (vb <= 0) & (d2 >= 0) & (d6 <= 0)                          # edge AC
    t = safe_div(d2, d2 - d6)
    u = np.where(m, 1 - t, u); v = np.where(m, 0.0, v); w = np.where(m, t, w)
    m = (vc <= 0) & (d1 >= 0) & (d3 <= 0)                          # edge AB
    t = safe_div(d1, d1 - d3)
    u = np.where(m, 1 - t, u); v = np.where(m, t, v); w = np.where(m, 0.0, w)
    m = (d6 >= 0) & (d5 <= d6)                                    # vertex C
    u = np.where(m, 0.0, u); v = np.where(m, 0.0, v); w = np.where(m, 1.0, w)
    m = (d3 >= 0) & (d4 <= d3)                                    # vertex B
    u = np.where(m, 0.0, u); v = np.where(m, 1.0, v); w = np.where(m, 0.0, w)
    m = (d1 <= 0) & (d2 <= 0)                                     # vertex A
    u = np.where(m, 1.0, u); v = np.where(m, 0.0, v); w = np.where(m, 0.0, w)
    Q = u[..., None] * A + v[..., None] * B + w[..., None] * C
    return Q, (u, v, w)

def corner_angles(V, F):
    """Corner angle of every triangle at each of its vertices -> (M,3)."""
    p0, p1, p2 = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    def corner(a, b, c):
        e1, e2 = b - a, c - a
        cosang = (e1 * e2).sum(1) / (np.linalg.norm(e1, axis=1) * np.linalg.norm(e2, axis=1) + 1e-20)
        return np.arccos(np.clip(cosang, -1.0, 1.0))
    return np.stack([corner(p0, p1, p2), corner(p1, p2, p0), corner(p2, p0, p1)], 1)


def edge_face_map(F):
    """Sorted unique edge keys with the (up to) two faces that share each edge."""
    nV = int(F.max()) + 1
    e = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]])
    fidx = np.tile(np.arange(len(F)), 3)
    # key must be order-independent: always (min, max)
    key = np.minimum(e[:, 0], e[:, 1]).astype(np.int64) * nV + np.maximum(e[:, 0], e[:, 1])
    order = np.argsort(key, kind='stable')
    ks, fs = key[order], fidx[order]
    start = np.r_[0, np.where(ks[1:] != ks[:-1])[0] + 1]
    return ks[start], fs[start], fs[np.minimum(start + 1, len(fs) - 1)]


def write_stl(path, V, F):
    """Binary STL (units are whatever V uses)."""
    n = face_normals(V, F)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-20)
    rec = np.zeros(len(F), dtype=[('n', '<f4', 3), ('v', '<f4', (3, 3)), ('attr', '<u2')])
    rec['n'] = n; rec['v'] = V[F]
    with open(path, 'wb') as f:
        f.write(b'\0' * 80); f.write(struct.pack('<I', len(F))); f.write(rec.tobytes())

def quantize_positions(V):
    """-> (uint16 array (N,3), bbox) for compact storage."""
    lo, hi = V.min(0), V.max(0)
    span = np.where(hi - lo > 0, hi - lo, 1.0)
    q = np.round((V - lo) / span * 65535.0).astype(np.uint16)
    return q, np.vstack([lo, hi])
"""Small numpy-only mesh helpers for the 3D-print assembly viewer."""
import re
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

def parse_licorice(path):
    """Parse PyMOL licorice VRML (Transform + Cylinder/Sphere) -> list of primitives."""
    txt = open(path, 'r', encoding='utf-8', errors='replace').read()
    out = []
    for blk in txt.split('Transform {')[1:]:
        m = re.search(r'translation\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)', blk)
        if not m:
            continue
        c = np.array([float(m.group(k)) for k in (1, 2, 3)])
        m = re.search(r'rotation\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)', blk)
        axis = np.array([float(m.group(k)) for k in (1, 2, 3)]) if m else np.array([0.0, 1.0, 0.0])
        ang = float(m.group(4)) if m else 0.0
        axis = axis / max(np.linalg.norm(axis), 1e-12)
        kind = 'sphere' if re.search(r'geometry\s+Sphere', blk) else 'cylinder'
        rad = float(re.search(r'radius\s+([-\d.eE+]+)', blk).group(1))
        hm = re.search(r'height\s+([-\d.eE+]+)', blk)
        col = re.search(r'diffuseColor\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)', blk)
        color = [float(col.group(k)) for k in (1, 2, 3)] if col else [0.8, 0.8, 0.8]
        # VRML cylinders point along local +Y; rotate it by the axis-angle
        y = np.array([0.0, 1.0, 0.0])
        d = y * np.cos(ang) + np.cross(axis, y) * np.sin(ang) + axis * np.dot(axis, y) * (1 - np.cos(ang))
        prim = {'type': kind, 'c': c, 'r': rad, 'color': color}
        if kind == 'cylinder':
            prim['h'] = float(hm.group(1)) if hm else 0.0
            prim['axis'] = d / max(np.linalg.norm(d), 1e-12)
        out.append(prim)
    return out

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

def kabsch(A, B):
    """Rigid transform (R, t) with B ~ A @ R.T + t."""
    ca, cb = A.mean(0), B.mean(0)
    H = (A - ca).T @ (B - cb)
    U, S, Vt = np.linalg.svd(H)
    d = np.sign(np.linalg.det(Vt.T @ U.T))
    R = Vt.T @ np.diag([1, 1, d]) @ U.T
    return R, cb - R @ ca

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
        ei = np.clip(np.searchsorted(ukeys, ea.astype(np.int64) * nV + eb), 0, len(ukeys) - 1)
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
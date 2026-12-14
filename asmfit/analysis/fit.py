"""Ligand fit statistics against the receptor body."""
from __future__ import annotations

import numpy as np

from ..geometry.mesh import face_normals
from .sdf import signed_distance


def ligand_fit(Vl, Fl, Vmain, Fmain, centroid, target, source):
    """Measure clearance and interference of one ligand against the receptor."""
    d_lig = signed_distance(Vl, Vmain, Fmain, k=12)
    lo, hi = Vl.min(0) - 6.0, Vl.max(0) + 6.0
    pocket = np.where(np.all((Vmain >= lo) & (Vmain <= hi), axis=1))[0]
    if len(pocket):
        d_rec = signed_distance(Vmain[pocket], Vl, Fl, k=12)
        pocket_min_clearance = float(d_rec.min())
    else:
        pocket_min_clearance = None
    face_area = 0.5 * np.linalg.norm(face_normals(Vl, Fl), axis=1)
    total_area = float(face_area.sum())
    if total_area <= 0:
        raise ValueError(f'ligand mesh {source!s} has zero surface area')

    def area_fraction(threshold):
        return float(face_area[(d_lig[Fl] < threshold).all(1)].sum() / total_area)

    def min_clearance(scale):
        return float(signed_distance(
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

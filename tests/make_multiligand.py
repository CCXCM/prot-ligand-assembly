#!/usr/bin/env python3
"""Build tests/fixtures/multiligand.blob from the single-ligand fixture.

Ligand 0 is X77 in its bound pose; ligand 1 is a 2.5 A icosphere placed on a
surface site chosen with the fixture's receptor distance field.  The receptor
input is the main body plus a rigidly transformed copy of each ligand, so both
ligands exercise the copy detection / Kabsch alignment path.

Run from the repository root: python3 tests/make_multiligand.py
"""
from __future__ import annotations

import sys
import tempfile
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'tests'))

from conftest import icosphere, part_mesh, rotation_matrix  # noqa: E402
from asmfit import prepare, read_bundle  # noqa: E402
from asmfit.analysis.sdf import decode_sdf  # noqa: E402
from asmfit.geometry.mesh import write_stl  # noqa: E402

FIXTURE = ROOT / 'tests' / 'fixtures' / '6w63-x77.blob'
OUTPUT = ROOT / 'tests' / 'fixtures' / 'multiligand.blob'
SPHERE_RADIUS = 2.5


def find_surface_site(bundle, x77_centroid, radius=SPHERE_RADIUS):
    """Pick a deterministic surface site from the fixture's receptor SDF.

    The sphere centre must be outside the solid with at least 0.5 A clearance
    (distance >= radius + 0.5), within 4 A of the surface and at least 8 A from
    the X77 centroid.
    """
    meta = bundle.meta
    sdf = meta['analysis']['sdf']['receptor']
    origin = np.asarray(sdf['origin'], dtype=np.float64)
    h = float(sdf['h'])
    dims = tuple(int(dim) for dim in sdf['dims'])
    encoded = bundle.sections[sdf['section']]
    distance = decode_sdf(encoded, range_=float(sdf['range'])).reshape(dims)
    indices = np.argwhere((distance >= radius + 0.5) & (distance <= 4.0))
    if not len(indices):
        raise RuntimeError('no surface site satisfies the placement constraints')
    points = origin + h * indices
    from_x77 = np.linalg.norm(points - x77_centroid, axis=1)
    keep = from_x77 >= 8.0
    points = points[keep]
    values = distance[tuple(indices[keep].T)]
    if not len(points):
        raise RuntimeError('no surface site is at least 8 A from the X77 centroid')
    order = np.lexsort((points[:, 2], points[:, 1], points[:, 0], -values))
    return points[order[0]], float(values[order[0]])


def main():
    bundle = read_bundle(FIXTURE.read_bytes())
    body, body_faces = part_mesh(bundle, 'receptor')
    x77, x77_faces = part_mesh(bundle, 'ligand')
    x77_centroid = x77.mean(0)

    site, clearance = find_surface_site(bundle, x77_centroid)
    sphere, sphere_faces = icosphere(SPHERE_RADIUS, 2, center=site)

    rotation_0 = rotation_matrix([0.25, -0.4, 0.88], 0.8)
    translation_0 = np.array([60.0, -30.0, 20.0])
    rotation_1 = rotation_matrix([-0.6, 0.3, 0.74], 1.2)
    translation_1 = np.array([-40.0, 50.0, -30.0])

    ligand_0 = x77 @ rotation_0.T + translation_0
    ligand_1 = sphere @ rotation_1.T + translation_1

    receptor_vertices = np.vstack([body, x77, sphere])
    receptor_faces = np.vstack([
        body_faces,
        x77_faces + len(body),
        sphere_faces + len(body) + len(x77),
    ])

    with tempfile.TemporaryDirectory(prefix='asmfit-multiligand-') as temporary:
        directory = Path(temporary)
        receptor_path = directory / 'receptor.stl'
        ligand_0_path = directory / 'ligand_0.stl'
        ligand_1_path = directory / 'ligand_1.stl'
        write_stl(str(receptor_path), receptor_vertices, receptor_faces)
        write_stl(str(ligand_0_path), ligand_0, x77_faces)
        write_stl(str(ligand_1_path), ligand_1, sphere_faces)

        blob = prepare(
            str(receptor_path), [str(ligand_0_path), str(ligand_1_path)],
            ligand_names=['X77', 'SPH'], ligand_roles=['配体', '辅因子'],
            units='angstrom', h=0.5)

    OUTPUT.write_bytes(blob)
    bundle = read_bundle(blob)
    meta = bundle.meta
    model = meta['model']
    analysis = meta['analysis']
    print(f'wrote {OUTPUT} ({len(blob) / 1e6:.2f} MB)')
    print(f'surface site {site.round(3).tolist()}  SDF distance {clearance:.2f} A')
    for index, entry in enumerate(model['ligands']):
        geometry = entry['geometry']
        alignment = analysis['alignments'][index]
        fit = analysis['fits'][index]
        print(f"ligand {index}: name={entry['name']!r} role={entry['role']!r} "
              f"verts={geometry['nVerts']} centroid={np.round(geometry['centroid'], 3).tolist()} "
              f"min_clearance={fit['ligand_min_clearance']:.3f} "
              f"found={alignment['found']} "
              f"rmsd={alignment['rmsd']:.2e}")
    print('split presets:')
    for index, preset in enumerate(analysis['split_presets'], 1):
        print(f"  {index}: worst={preset['worst']:.3f} feasible={preset['feasible']} "
              f"cut={preset['cut']} blocked={preset['blocked']} "
              f"worst_all={preset['worst_all']:.3f}")


if __name__ == '__main__':
    main()

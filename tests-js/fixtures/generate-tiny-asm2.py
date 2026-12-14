#!/usr/bin/env python3
"""Generate tests-js/fixtures/tiny-asm2.blob with the Python asmfit ASM2 writer.

The fixture is a tiny synthetic receptor + ligand model used to verify cross-language
compatibility: JS decodeBundle() must decode exactly what Python write_bundle() writes.
Run from 3dmodel/assembly: python3 tests-js/fixtures/generate-tiny-asm2.py
"""
from pathlib import Path
import sys
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from asmfit.bundle import read_bundle, write_bundle


def geometry(pos, idx, bbox, n_verts, n_tris, size, centroid, volume, area):
    return {
        'pos': pos,
        'idx': idx,
        'bbox': bbox,
        'nVerts': n_verts,
        'nTris': n_tris,
        'size': size,
        'centroid': centroid,
        'volume': volume,
        'area': area,
        'edges': {'open': 0, 'nonManifold': 0},
    }


def main():
    out = Path(__file__).with_name('tiny-asm2.blob')
    tet_idx = np.array([[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]], dtype=np.uint32)
    rec_pos = np.array([
        [0, 0, 0],
        [65535, 0, 0],
        [0, 65535, 0],
        [0, 0, 65535],
    ], dtype=np.uint16)
    lig_pos = np.array([
        [100, 200, 300],
        [65535, 200, 300],
        [100, 65535, 300],
        [100, 200, 65535],
    ], dtype=np.uint16)
    rec_sdf = np.array([-100, -50, -20, 10, 0, 30, 60, 100], dtype=np.int8).reshape(2, 2, 2)
    lig_sdf = np.array([-90, -40, -10, 20, 10, 40, 70, 110], dtype=np.int8).reshape(2, 2, 2)
    sections = {
        'rec_pos': rec_pos,
        'rec_idx': tet_idx,
        'rec_sdf': rec_sdf,
        'lig0_pos': lig_pos,
        'lig0_idx': tet_idx,
        'lig0_sdf': lig_sdf,
    }
    meta = {
        'format': 'asm2',
        'version': 2,
        'units': 'angstrom',
        'model': {
            'receptor': {
                'name': 'TINYREC',
                'geometry': geometry('rec_pos', 'rec_idx', [[0, 0, 0], [4, 4, 4]], 4, 4,
                                     [4.0, 4.0, 4.0], [1.0, 1.0, 1.0], 2.5, 7.5),
            },
            'cavity': None,
            'ligands': [{
                'name': 'TINYLIG',
                'role': '药物',
                'geometry': geometry('lig0_pos', 'lig0_idx', [[1, 1, 1], [3, 3, 3]], 4, 4,
                                     [2.0, 2.0, 2.0], [2.0, 2.0, 2.0], 0.5, 2.0),
            }],
        },
        'analysis': {
            'sdf': {
                'receptor': {'origin': [0.0, 0.0, 0.0], 'h': 1.0, 'dims': [2, 2, 2], 'range': 8.0, 'section': 'rec_sdf'},
                'ligands': [
                    {'origin': [1.0, 1.0, 1.0], 'h': 0.5, 'dims': [2, 2, 2], 'range': 4.0, 'section': 'lig0_sdf'},
                ],
            },
            'alignments': [{
                'found': False,
                'R': [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
                't': [0.0, 0.0, 0.0],
                'rmsd': 0.0,
                'rotation_deg': 0.0,
            }],
            'fits': [{'ligand_min_clearance': -0.25, 'target_clearance': 0.2}],
            'split_presets': [{
                'n': [1.0, 0.0, 0.0], 'd': 2.0, 'worst': -0.25, 'fracA': 0.5,
                'feasible': True, 'cut': [], 'blocked': [], 'worst_all': -0.25,
            }],
            'extra': [{'name': 'removed', 'nVerts': 4}],
        },
    }
    blob = write_bundle(meta, sections)
    out.write_bytes(blob)
    bundle = read_bundle(blob)
    assert bundle.meta['model']['receptor']['name'] == 'TINYREC'
    assert bundle.meta['model']['ligands'][0]['name'] == 'TINYLIG'
    print(f'wrote {out} ({len(blob)} bytes)')


if __name__ == '__main__':
    main()

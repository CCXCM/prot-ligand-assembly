"""End-to-end tests for asmfit.prepare (three full pipeline runs at most)."""
from __future__ import annotations

import struct

import numpy as np
import pytest

from asmfit.bundle import read_bundle
from asmfit.meshlib import write_stl
from asmfit.prepare import prepare
from conftest import icosphere, part_mesh, rotation_matrix

EXPECTED_CENTROID = np.array([3.042, 2.219, 18.928])


def export_part(bundle, name, path):
    vertices, triangles = part_mesh(bundle, name)
    write_stl(str(path), vertices, triangles)
    return path


def test_prepare_extracted_fixture_meshes(fixture_bundle, tmp_path):
    receptor = export_part(fixture_bundle, 'receptor', tmp_path / 'receptor.stl')
    ligand = export_part(fixture_bundle, 'ligand', tmp_path / 'ligand.stl')
    out = tmp_path / 'out'

    blob = prepare(str(receptor), str(ligand), units='angstrom',
                   receptor_name='6W63', ligand_name='X77', h=0.5, out_dir=str(out))
    assert isinstance(blob, bytes)
    bundle = read_bundle(blob)
    meta = bundle.meta
    fixture_meta = fixture_bundle.meta

    assert meta['receptor']['nVerts'] == 74153
    assert meta['receptor']['nTris'] == 148316
    assert meta['ligand']['nVerts'] == 2453
    assert meta['ligand']['nTris'] == 4902
    assert meta['receptor']['name'] == '6W63'
    assert meta['ligand']['name'] == 'X77'
    assert np.allclose(meta['ligand']['centroid'], EXPECTED_CENTROID, atol=0.01)
    assert meta['fit']['ligand_min_clearance'] == pytest.approx(-0.679, abs=0.005)
    assert meta['alignment']['found'] is False
    assert len(meta['split_presets']) == 4
    assert meta['sdf']['receptor']['dims'] == fixture_meta['sdf']['receptor']['dims']
    assert meta['sdf']['ligand']['dims'] == fixture_meta['sdf']['ligand']['dims']
    assert meta['cavity'] is None
    assert bundle.sections['rec_pos'].shape == (74153, 3)
    assert bundle.sections['sdf_rec'].dtype == np.int8

    assert (out / 'model-data.blob').read_bytes() == blob
    assert (out / 'receptor_6W63.stl').exists()
    assert (out / 'ligand_X77.stl').exists()
    assert not (out / 'cavity.stl').exists()
    report_json = (out / 'report.json').read_text(encoding='utf-8')
    report_md = (out / 'report.md').read_text(encoding='utf-8')
    assert '6W63' in report_md and 'X77' in report_md
    assert 'x77.wrl' not in report_md
    assert '"ligand_min_clearance"' in report_json


def test_prepare_detects_ligand_copy(fixture_bundle, tmp_path):
    body, body_faces = part_mesh(fixture_bundle, 'receptor')
    ligand, ligand_faces = part_mesh(fixture_bundle, 'ligand')
    rotation = rotation_matrix([0.3, -0.5, 0.8], 1.1)
    translation = np.array([0.0, 80.0, 0.0])
    copy_vertices = ligand @ rotation.T + translation

    receptor = tmp_path / 'receptor_with_copy.stl'
    write_stl(str(receptor), np.vstack([body, copy_vertices]),
              np.vstack([body_faces, ligand_faces + len(body)]))
    ligand_path = export_part(fixture_bundle, 'ligand', tmp_path / 'ligand.stl')

    blob = prepare(str(receptor), str(ligand_path), units='angstrom', h=1.0,
                   receptor_name='REC', ligand_name='LIG')
    meta = read_bundle(blob).meta

    assert meta['alignment']['found'] is True
    assert meta['alignment']['rmsd'] < 1e-3
    assert np.allclose(meta['ligand']['centroid'], copy_vertices.mean(0), atol=1e-3)
    assert meta['receptor']['nVerts'] == 74153
    assert meta['ligand']['nVerts'] == 2453


def test_prepare_synthetic_cavity_and_errors(tmp_path):
    outer, outer_faces = icosphere(10.0, 2)
    cavity, cavity_faces = icosphere(3.0, 1, center=(0.5, 0.2, -0.3), reverse=True)
    extra, extra_faces = icosphere(1.5, 1, center=(2.0, 2.0, 2.0), reverse=True)
    receptor = tmp_path / 'spheres.stl'
    write_stl(str(receptor),
              np.vstack([outer, cavity, extra]),
              np.vstack([outer_faces, cavity_faces + len(outer),
                         extra_faces + len(outer) + len(cavity)]))
    ligand, ligand_faces = icosphere(0.8, 1, center=(0.0, 10.0, 0.0))
    ligand_path = tmp_path / 'ligand.stl'
    write_stl(str(ligand_path), ligand, ligand_faces)
    out = tmp_path / 'out'

    blob = prepare(str(receptor), str(ligand_path), units='angstrom', h=1.0,
                   out_dir=str(out))
    meta = read_bundle(blob).meta
    assert meta['cavity'] is not None
    assert meta['cavity']['volume'] < 0
    assert meta['cavity']['name'] == 'cavity'
    assert len(meta['extra']) == 1
    assert meta['extra'][0]['volume'] < 0
    assert meta['receptor']['nVerts'] == len(outer)
    assert meta['alignment']['found'] is False
    assert (out / 'cavity.stl').exists()

    empty = tmp_path / 'empty.stl'
    empty.write_bytes(b'\x00' * 80 + struct.pack('<I', 0))
    with pytest.raises(ValueError, match='no triangles'):
        prepare(str(empty), str(ligand_path))
    with pytest.raises(ValueError, match='cannot read'):
        prepare(str(tmp_path / 'missing.stl'), str(ligand_path))

    reversed_vertices, reversed_faces = icosphere(2.0, 1, reverse=True)
    reversed_path = tmp_path / 'reversed.stl'
    write_stl(str(reversed_path), reversed_vertices, reversed_faces)
    with pytest.raises(ValueError, match='positive-volume'):
        prepare(str(reversed_path), str(ligand_path))

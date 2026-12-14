"""End-to-end tests for asmfit.prepare (full pipeline runs kept small)."""
from __future__ import annotations

import struct
from pathlib import Path

import numpy as np
import pytest

from asmfit import prepare, read_bundle
from asmfit.analysis.sdf import decode_sdf
from asmfit.analysis.split import (fib_sphere, inside_samples, make_sampler,
                                   search_split_presets, split_metrics, split_score)
from asmfit.geometry.mesh import write_stl
from conftest import icosphere, part_geometry, part_mesh, rotation_matrix

EXPECTED_CENTROID = np.array([3.042, 2.219, 18.928])
MULTILIGAND_FIXTURE = Path(__file__).resolve().parent / 'fixtures' / 'multiligand.blob'
LEGACY_TOP_KEYS = ('receptor', 'ligand', 'ligands', 'alignment', 'fit', 'sdf',
                   'split_presets', 'extra')


def export_part(bundle, name, path):
    vertices, triangles = part_mesh(bundle, name)
    write_stl(str(path), vertices, triangles)
    return path


def decode_part(bundle, part):
    geometry = part.get('geometry') if isinstance(part, dict) and 'geometry' in part else part
    lo, hi = (np.asarray(bound, dtype=np.float64) for bound in geometry['bbox'])
    quantised = bundle.sections[geometry['pos']].astype(np.float64)
    return quantised / 65535.0 * (hi - lo) + lo


def assert_no_licorice(meta):
    assert 'licorice' not in meta
    for key in LEGACY_TOP_KEYS:
        assert key not in meta
    assert 'licorice' not in meta.get('model', {})
    for entry in meta.get('model', {}).get('ligands') or []:
        assert 'licorice' not in entry


def assert_single_ligand_layout(meta, sections):
    assert set(meta) == {'format', 'version', 'units', 'sections', 'model', 'analysis'}
    assert meta['format'] == 'asm2'
    assert meta['version'] == 2
    assert meta['units'] == 'angstrom'
    model = meta['model']
    assert set(model) == {'receptor', 'cavity', 'ligands'}
    assert len(model['ligands']) == 1
    ligand = model['ligands'][0]
    assert set(ligand) == {'name', 'role', 'geometry'}
    assert ligand['role'] == ''
    geometry = ligand['geometry']
    assert geometry['pos'] == 'lig0_pos'
    assert geometry['idx'] == 'lig0_idx'
    assert set(geometry['edges']) == {'open', 'nonManifold'}
    analysis = meta['analysis']
    assert set(analysis) == {'sdf', 'alignments', 'fits', 'split_presets', 'extra'}
    for preset in analysis['split_presets']:
        assert set(preset) == {'n', 'd', 'worst', 'fracA', 'feasible',
                               'cut', 'blocked', 'worst_all'}
    expected_sections = {'rec_pos', 'rec_idx', 'rec_sdf',
                         'lig0_pos', 'lig0_idx', 'lig0_sdf'}
    if model['cavity'] is not None:
        expected_sections |= {'cav_pos', 'cav_idx'}
    assert set(sections) == expected_sections
    assert_no_licorice(meta)


@pytest.fixture(scope='module')
def multiligand_split_data():
    bundle = read_bundle(MULTILIGAND_FIXTURE.read_bytes())
    meta = bundle.meta
    infos = []
    for index, entry in enumerate(meta['model']['ligands']):
        V = decode_part(bundle, entry)
        infos.append({'V': V, 'centroid': V.mean(0),
                      'fit': meta['analysis']['fits'][index]})
    sdf = meta['analysis']['sdf']['receptor']
    encoded = bundle.sections[sdf['section']]
    grid = decode_sdf(encoded, range_=float(sdf['range'])).reshape(
        tuple(int(dim) for dim in sdf['dims']))
    lo = np.asarray(sdf['origin'], dtype=np.float64)
    h = float(sdf['h'])
    dims = np.asarray(sdf['dims'], dtype=int)
    sample = make_sampler(lo, h, dims, grid)
    sub_in = inside_samples(lo, h, dims, grid)
    return {'infos': infos, 'sample': sample, 'sub_in': sub_in,
            'directions': fib_sphere(800)}


@pytest.fixture(scope='module')
def multiligand_search(multiligand_split_data):
    data = multiligand_split_data
    presets, candidates = search_split_presets(
        data['infos'], data['sample'], data['sub_in'], data['directions'], fast=True)
    return {**data, 'presets': presets, 'candidates': candidates}


def test_fast_split_selection_matches_brute_force(multiligand_search):
    data = multiligand_search
    brute, _ = search_split_presets(
        data['infos'], data['sample'], data['sub_in'], data['directions'], fast=False)
    assert data['presets'] == brute


def test_chosen_presets_avoid_sliver_cuts(multiligand_search):
    presets = multiligand_search['presets']
    candidates = multiligand_search['candidates']
    assert any(abs(candidate['fracA'] - 0.5) <= 0.2 for candidate in candidates)
    assert all(abs(preset['fracA'] - 0.5) <= 0.2 for preset in presets)


def test_prepare_extracted_fixture_meshes(fixture_bundle, tmp_path):
    receptor = export_part(fixture_bundle, 'receptor', tmp_path / 'receptor.stl')
    ligand = export_part(fixture_bundle, 'ligand', tmp_path / 'ligand.stl')
    out = tmp_path / 'out'

    blob = prepare(str(receptor), str(ligand), units='angstrom',
                   receptor_name='6W63', ligand_names='X77', h=0.5, out_dir=str(out))
    assert isinstance(blob, bytes)
    bundle = read_bundle(blob)
    meta = bundle.meta
    fixture_meta = fixture_bundle.meta
    model = meta['model']
    analysis = meta['analysis']
    ligand_entry = model['ligands'][0]
    ligand_geometry = part_geometry(ligand_entry)

    assert meta['format'] == 'asm2'
    assert model['receptor']['name'] == '6W63'
    assert model['receptor']['geometry']['nVerts'] == 74153
    assert model['receptor']['geometry']['nTris'] == 148316
    assert ligand_entry['name'] == 'X77'
    assert ligand_entry['role'] == ''
    assert ligand_geometry['nVerts'] == 2453
    assert ligand_geometry['nTris'] == 4902
    assert np.allclose(ligand_geometry['centroid'], EXPECTED_CENTROID, atol=0.01)
    assert analysis['fits'][0]['ligand_min_clearance'] == pytest.approx(-0.679, abs=0.005)
    assert analysis['alignments'][0]['found'] is False
    assert len(analysis['split_presets']) == 4
    assert all(abs(preset['fracA'] - 0.5) <= 0.2
               for preset in analysis['split_presets'])
    assert analysis['sdf']['receptor']['dims'] == fixture_meta['analysis']['sdf']['receptor']['dims']
    assert analysis['sdf']['ligands'][0]['dims'] == fixture_meta['analysis']['sdf']['ligands'][0]['dims']
    assert model['cavity'] is None
    assert bundle.sections['rec_pos'].shape == (74153, 3)
    assert bundle.sections['rec_sdf'].dtype == np.int8
    assert_single_ligand_layout(meta, bundle.sections)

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
                   receptor_name='REC', ligand_names=['LIG'])
    meta = read_bundle(blob).meta
    alignment = meta['analysis']['alignments'][0]
    model = meta['model']

    assert alignment['found'] is True
    assert alignment['rmsd'] < 1e-3
    assert np.allclose(model['ligands'][0]['geometry']['centroid'],
                       copy_vertices.mean(0), atol=1e-3)
    assert model['receptor']['geometry']['nVerts'] == 74153
    assert model['ligands'][0]['geometry']['nVerts'] == 2453
    assert len(model['ligands']) == 1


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
    bundle = read_bundle(blob)
    meta = bundle.meta
    model = meta['model']
    analysis = meta['analysis']
    assert model['cavity'] is not None
    assert model['cavity']['geometry']['volume'] < 0
    assert model['cavity']['name'] == 'cavity'
    assert model['cavity']['geometry']['pos'] == 'cav_pos'
    assert model['cavity']['geometry']['idx'] == 'cav_idx'
    assert len(analysis['extra']) == 1
    assert analysis['extra'][0]['volume'] < 0
    assert model['receptor']['geometry']['nVerts'] == len(outer)
    assert analysis['alignments'][0]['found'] is False
    assert (out / 'cavity.stl').exists()
    assert len(model['ligands']) == 1
    assert {'cav_pos', 'cav_idx'} <= set(bundle.sections)
    assert_no_licorice(meta)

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
    with pytest.raises(ValueError, match='at least one ligand'):
        prepare(str(receptor), [])


def test_prepare_multiple_ligands(tmp_path):
    outer, outer_faces = icosphere(10.0, 2)
    base, base_faces = icosphere(1.0, 1)
    rotation_a = rotation_matrix([0.3, -0.5, 0.8], 0.9)
    copy_a = base @ rotation_a.T + np.array([13.0, 0.0, 0.0])
    rotation_b = rotation_matrix([-0.7, 0.2, 0.4], 1.3)
    copy_b = base @ rotation_b.T + np.array([0.0, 18.0, 0.0])
    free, free_faces = icosphere(0.8, 1, center=(0.0, -16.0, 0.0))

    receptor = tmp_path / 'receptor.stl'
    write_stl(str(receptor),
              np.vstack([outer, copy_a, copy_b]),
              np.vstack([outer_faces, base_faces + len(outer),
                         base_faces + len(outer) + len(base)]))
    ligand_0 = tmp_path / 'ligand_0.stl'
    ligand_1 = tmp_path / 'ligand_1.stl'
    ligand_2 = tmp_path / 'ligand_2.stl'
    write_stl(str(ligand_0), base, base_faces)
    write_stl(str(ligand_1), copy_b, base_faces)
    write_stl(str(ligand_2), free, free_faces)
    out = tmp_path / 'out'

    blob = prepare(str(receptor), [str(ligand_0), str(ligand_1), str(ligand_2)],
                   ligand_names=['LIG0', 'LIG1', 'FREE'],
                   ligand_roles=['drug', 'cofactor', 'free'],
                   units='angstrom', h=1.0, out_dir=str(out))
    bundle = read_bundle(blob)
    meta = bundle.meta
    model = meta['model']
    analysis = meta['analysis']
    assert meta['format'] == 'asm2'
    assert len(model['ligands']) == 3
    assert [entry['name'] for entry in model['ligands']] == ['LIG0', 'LIG1', 'FREE']
    assert [entry['role'] for entry in model['ligands']] == ['drug', 'cofactor', 'free']
    assert model['receptor']['geometry']['nVerts'] == len(outer)
    assert model['receptor']['geometry']['nTris'] == len(outer_faces)
    assert model['cavity'] is None

    first, second, third = model['ligands']
    alignments = analysis['alignments']
    fits = analysis['fits']
    assert alignments[0]['found'] is True
    assert alignments[0]['rmsd'] < 1e-3
    assert np.allclose(first['geometry']['centroid'], copy_a.mean(0), atol=1e-3)
    assert alignments[1]['found'] is True
    assert np.allclose(alignments[1]['R'], np.eye(3))
    assert np.allclose(alignments[1]['t'], np.zeros(3))
    assert np.allclose(second['geometry']['centroid'], copy_b.mean(0), atol=1e-6)
    assert alignments[2]['found'] is False
    assert np.allclose(third['geometry']['centroid'], free.mean(0), atol=1e-6)

    for index, entry in enumerate(model['ligands']):
        geometry = part_geometry(entry)
        assert geometry['pos'] == f'lig{index}_pos'
        assert geometry['idx'] == f'lig{index}_idx'
        sdf = analysis['sdf']['ligands'][index]
        assert sdf['section'] == f'lig{index}_sdf'
        assert sdf['dims']
        assert isinstance(fits[index]['ligand_min_clearance'], float)
    expected_sections = {'rec_pos', 'rec_idx', 'rec_sdf'}
    for index in range(3):
        expected_sections |= {f'lig{index}_pos', f'lig{index}_idx',
                              f'lig{index}_sdf'}
    assert set(bundle.sections) == expected_sections
    for legacy in ('lig_pos', 'lig_idx', 'sdf_lig'):
        assert legacy not in bundle.sections
    assert_no_licorice(meta)

    presets = analysis['split_presets']
    assert len(presets) == 4
    for preset in presets:
        assert {'n', 'd', 'worst', 'fracA', 'feasible',
                'cut', 'blocked', 'worst_all'} == set(preset)
        assert isinstance(preset['cut'], list) and isinstance(preset['blocked'], list)
        assert preset['worst_all'] <= preset['worst'] + 1e-9
        expected_cut = []
        for index in (1, 2):
            vertices = decode_part(bundle, model['ligands'][index])
            signed = vertices @ np.asarray(preset['n']) - preset['d']
            if signed.max() > 0.3 and signed.min() < -0.3:
                expected_cut.append(index)
        assert preset['cut'] == expected_cut

    assert (out / 'ligand_0_LIG0.stl').exists()
    assert (out / 'ligand_1_LIG1.stl').exists()
    assert (out / 'ligand_2_FREE.stl').exists()
    report_md = (out / 'report.md').read_text(encoding='utf-8')
    for text in ('LIG0', 'LIG1', 'FREE', 'drug', 'cofactor'):
        assert text in report_md


def test_multiligand_fixture():
    bundle = read_bundle(MULTILIGAND_FIXTURE.read_bytes())
    meta = bundle.meta
    model = meta['model']
    analysis = meta['analysis']
    ligands = model['ligands']
    assert len(ligands) == 2
    first, second = ligands
    geometry_0 = part_geometry(first)
    geometry_1 = part_geometry(second)
    assert first['name'] == 'X77' and first['role'] == '配体'
    assert second['name'] == 'SPH' and second['role'] == '辅因子'
    assert geometry_0['nVerts'] == 2453 and geometry_0['nTris'] == 4902
    assert geometry_1['nVerts'] == 162 and geometry_1['nTris'] == 320
    alignments = analysis['alignments']
    fits = analysis['fits']
    assert alignments[0]['found'] is True
    assert alignments[1]['found'] is True
    assert alignments[0]['rmsd'] < 1e-3
    assert alignments[1]['rmsd'] < 1e-3
    assert np.allclose(geometry_0['centroid'], EXPECTED_CENTROID, atol=0.01)
    assert np.linalg.norm(np.asarray(geometry_1['centroid']) - EXPECTED_CENTROID) >= 8.0
    assert fits[1]['ligand_min_clearance'] >= 0.4
    assert_no_licorice(meta)
    expected_sections = {
        'rec_pos', 'rec_idx', 'rec_sdf',
        'lig0_pos', 'lig0_idx', 'lig0_sdf',
        'lig1_pos', 'lig1_idx', 'lig1_sdf',
    }
    assert set(bundle.sections) == expected_sections
    presets = analysis['split_presets']
    assert len(presets) == 4
    expected_presets = [
        (0.4972054380664653, True, [], -0.5905983528461817, -0.5905983528461817),
        (0.5145015105740182, True, [], -0.6791780156081535, -0.6791780156081535),
        (0.5041792547834844, True, [1], -0.6791780156081535, -0.6791780156081535),
        (0.4956445115810675, True, [1], -0.5905983528461817, -0.5905983528461817),
    ]
    for preset, expected in zip(presets, expected_presets):
        frac, feasible, blocked, worst, worst_all = expected
        assert preset['fracA'] == pytest.approx(frac, abs=1e-9)
        assert preset['feasible'] is feasible
        assert preset['blocked'] == blocked
        assert preset['worst'] == pytest.approx(worst, abs=1e-9)
        assert preset['worst_all'] == pytest.approx(worst_all, abs=1e-9)
        assert abs(preset['fracA'] - 0.5) <= 0.2
        assert {'cut', 'blocked', 'worst_all'} <= set(preset)
        expected_cut = []
        vertices = decode_part(bundle, ligands[1])
        signed = vertices @ np.asarray(preset['n']) - preset['d']
        if signed.max() > 0.3 and signed.min() < -0.3:
            expected_cut.append(1)
        assert preset['cut'] == expected_cut


def test_prepared_bundles_have_no_licorice_keys(tmp_path):
    outer, outer_faces = icosphere(10.0, 2)
    ligand, ligand_faces = icosphere(0.8, 1, center=(0.0, 10.0, 0.0))
    receptor = tmp_path / 'receptor.stl'
    ligand_path = tmp_path / 'ligand.stl'
    write_stl(str(receptor), outer, outer_faces)
    write_stl(str(ligand_path), ligand, ligand_faces)

    single_meta = read_bundle(prepare(str(receptor), str(ligand_path),
                                      units='angstrom', h=1.0)).meta
    assert_no_licorice(single_meta)

    multiple_meta = read_bundle(MULTILIGAND_FIXTURE.read_bytes()).meta
    assert len(multiple_meta['model']['ligands']) == 2
    assert_no_licorice(multiple_meta)


def test_split_metrics_cut_and_blocked_on_known_planes():
    normal = np.array([1.0, 0.0, 0.0])

    def constant(value):
        return lambda points: np.full(len(points), value, dtype=np.float64)

    straddling = np.array([[-1.0, 0.0, 0.0], [1.0, 0.0, 0.0],
                           [0.0, 1.0, 0.0], [0.0, -1.0, 0.0]])
    metrics = split_metrics(normal, 0.0, straddling, straddling.mean(0), 0.0,
                            constant(1.0))
    assert metrics['side_a'] is True
    assert metrics['cut'] is True
    assert metrics['insertable'] is True
    assert metrics['worst'] == pytest.approx(1.0)

    on_side_b = np.array([[1.0, 0.0, 0.0], [2.0, 0.0, 0.0],
                          [1.5, 1.0, 0.0], [1.5, -1.0, 0.0]])
    metrics = split_metrics(normal, 0.5, on_side_b, on_side_b.mean(0), 0.0,
                            constant(-1.0))
    assert metrics['side_a'] is False
    assert metrics['cut'] is False
    assert metrics['insertable'] is False
    assert metrics['worst'] == pytest.approx(-1.0)

    assert split_score(True, 0.5, 0) == pytest.approx(0.12)
    assert split_score(False, 0.5, 0) == pytest.approx(0.0)
    assert split_score(True, 0.3, 2) == pytest.approx(-0.16)
    assert split_score(False, 0.8, 1) == pytest.approx(-0.34)

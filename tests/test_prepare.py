"""End-to-end tests for asmfit.prepare (full pipeline runs kept small)."""
from __future__ import annotations

import struct
from pathlib import Path

import numpy as np
import pytest

from asmfit import meshlib as ml
from asmfit.bundle import read_bundle
from asmfit.meshlib import write_stl
from asmfit.prepare import (_fib_sphere, _make_sampler, _search_split_presets,
                            _split_metrics, _split_score, prepare)
from conftest import icosphere, part_mesh, rotation_matrix

EXPECTED_CENTROID = np.array([3.042, 2.219, 18.928])
MULTILIGAND_FIXTURE = Path(__file__).resolve().parent / 'fixtures' / 'multiligand.blob'
LEGACY_LIGAND_KEYS = ('alignment', 'sdf', 'fit')


def export_part(bundle, name, path):
    vertices, triangles = part_mesh(bundle, name)
    write_stl(str(path), vertices, triangles)
    return path


def decode_part(bundle, part):
    lo, hi = (np.asarray(bound, dtype=np.float64) for bound in part['bbox'])
    quantised = bundle.sections[part['pos']].astype(np.float64)
    return quantised / 65535.0 * (hi - lo) + lo


def legacy_view(entry):
    view = {key: value for key, value in entry.items() if key not in LEGACY_LIGAND_KEYS}
    view['pos'] = 'lig_pos'
    view['idx'] = 'lig_idx'
    return view


def assert_no_licorice(meta):
    assert 'licorice' not in meta
    assert 'licorice' not in meta.get('ligand', {})
    for entry in meta.get('ligands') or []:
        assert 'licorice' not in entry


def assert_single_ligand_layout(meta, sections):
    assert 'ligands' not in meta
    assert set(meta) == {'format', 'units', 'sections', 'receptor', 'ligand', 'cavity',
                         'extra', 'alignment', 'sdf', 'fit', 'split_presets'}
    assert set(meta['split_presets'][0]) == {'n', 'd', 'worst', 'fracA', 'feasible'}
    assert set(sections) == {'rec_pos', 'rec_idx', 'lig_pos', 'lig_idx',
                             'sdf_rec', 'sdf_lig'}
    assert_no_licorice(meta)


@pytest.fixture(scope='module')
def multiligand_split_data():
    bundle = read_bundle(MULTILIGAND_FIXTURE.read_bytes())
    meta = bundle.meta
    infos = []
    for entry in meta['ligands']:
        V = decode_part(bundle, entry)
        infos.append({'V': V, 'centroid': V.mean(0), 'fit': entry['fit']})
    sdf = meta['sdf']['receptor']
    encoded = bundle.sections[sdf['section']]
    grid = ml.decode_sdf(encoded, range_=float(sdf['range'])).reshape(
        tuple(int(dim) for dim in sdf['dims']))
    lo = np.asarray(sdf['origin'], dtype=np.float64)
    h = float(sdf['h'])
    dims = np.asarray(sdf['dims'], dtype=int)
    sample = _make_sampler(lo, h, dims, grid)
    sub = np.stack(np.meshgrid(
        *[lo[axis] + h * np.arange(0, dims[axis], 2) for axis in range(3)],
        indexing='ij'), -1).reshape(-1, 3)
    sub_in = sub[grid[::2, ::2, ::2].reshape(-1) < 0]
    return {'infos': infos, 'sample': sample, 'sub_in': sub_in,
            'directions': _fib_sphere(800)}


@pytest.fixture(scope='module')
def multiligand_search(multiligand_split_data):
    data = multiligand_split_data
    presets, candidates = _search_split_presets(
        data['infos'], data['sample'], data['sub_in'], data['directions'], fast=True)
    return {**data, 'presets': presets, 'candidates': candidates}


def test_fast_split_selection_matches_brute_force(multiligand_search):
    data = multiligand_search
    brute, _ = _search_split_presets(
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
    assert all(abs(preset['fracA'] - 0.5) <= 0.2 for preset in meta['split_presets'])
    assert meta['sdf']['receptor']['dims'] == fixture_meta['sdf']['receptor']['dims']
    assert meta['sdf']['ligand']['dims'] == fixture_meta['sdf']['ligand']['dims']
    assert meta['cavity'] is None
    assert bundle.sections['rec_pos'].shape == (74153, 3)
    assert bundle.sections['sdf_rec'].dtype == np.int8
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

    assert meta['alignment']['found'] is True
    assert meta['alignment']['rmsd'] < 1e-3
    assert np.allclose(meta['ligand']['centroid'], copy_vertices.mean(0), atol=1e-3)
    assert meta['receptor']['nVerts'] == 74153
    assert meta['ligand']['nVerts'] == 2453
    assert 'ligands' not in meta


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
    assert 'ligands' not in meta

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

    assert len(meta['ligands']) == 3
    assert [entry['name'] for entry in meta['ligands']] == ['LIG0', 'LIG1', 'FREE']
    assert [entry['role'] for entry in meta['ligands']] == ['drug', 'cofactor', 'free']
    assert meta['receptor']['nVerts'] == len(outer)
    assert meta['receptor']['nTris'] == len(outer_faces)
    assert meta['cavity'] is None

    first, second, third = meta['ligands']
    assert first['alignment']['found'] is True
    assert first['alignment']['rmsd'] < 1e-3
    assert np.allclose(first['centroid'], copy_a.mean(0), atol=1e-3)
    assert second['alignment']['found'] is True
    assert np.allclose(second['alignment']['R'], np.eye(3))
    assert np.allclose(second['alignment']['t'], np.zeros(3))
    assert np.allclose(second['centroid'], copy_b.mean(0), atol=1e-6)
    assert third['alignment']['found'] is False
    assert np.allclose(third['centroid'], free.mean(0), atol=1e-6)

    for index in range(3):
        entry = meta['ligands'][index]
        assert entry['pos'] == f'lig{index}_pos'
        assert entry['idx'] == f'lig{index}_idx'
        assert entry['sdf']['section'] == f'sdf_lig{index}'
        assert entry['sdf']['dims']
        assert isinstance(entry['fit']['ligand_min_clearance'], float)
    assert np.array_equal(bundle.sections['lig_pos'], bundle.sections['lig0_pos'])
    assert np.array_equal(bundle.sections['lig_idx'], bundle.sections['lig0_idx'])
    assert np.array_equal(bundle.sections['sdf_lig'], bundle.sections['sdf_lig0'])
    assert 'lig2_pos' in bundle.sections and 'sdf_lig2' in bundle.sections

    assert meta['ligand'] == legacy_view(first)
    assert meta['alignment'] == first['alignment']
    assert meta['fit'] == first['fit']
    assert meta['sdf']['ligand'] == {**first['sdf'], 'section': 'sdf_lig'}
    assert_no_licorice(meta)

    presets = meta['split_presets']
    assert len(presets) == 4
    for preset in presets:
        assert {'n', 'd', 'worst', 'fracA', 'feasible',
                'cut', 'blocked', 'worst_all'} <= set(preset)
        assert isinstance(preset['cut'], list) and isinstance(preset['blocked'], list)
        assert preset['worst_all'] <= preset['worst'] + 1e-9
        expected_cut = []
        for index in (1, 2):
            vertices = decode_part(bundle, meta['ligands'][index])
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
    assert len(meta['ligands']) == 2
    first, second = meta['ligands']
    assert first['name'] == 'X77' and first['role'] == '配体'
    assert second['name'] == 'SPH' and second['role'] == '辅因子'
    assert first['nVerts'] == 2453 and first['nTris'] == 4902
    assert second['nVerts'] == 162 and second['nTris'] == 320
    assert first['alignment']['found'] is True
    assert second['alignment']['found'] is True
    assert first['alignment']['rmsd'] < 1e-3
    assert second['alignment']['rmsd'] < 1e-3
    assert np.allclose(first['centroid'], EXPECTED_CENTROID, atol=0.01)
    assert np.linalg.norm(np.asarray(second['centroid']) - EXPECTED_CENTROID) >= 8.0
    assert second['fit']['ligand_min_clearance'] >= 0.4
    assert meta['ligand'] == legacy_view(first)
    assert_no_licorice(meta)
    assert set(bundle.sections) >= {'lig0_pos', 'lig0_idx', 'lig1_pos', 'lig1_idx',
                                    'sdf_lig0', 'sdf_lig1',
                                    'lig_pos', 'lig_idx', 'sdf_lig'}
    assert np.array_equal(bundle.sections['lig_pos'], bundle.sections['lig0_pos'])
    assert np.array_equal(bundle.sections['lig_idx'], bundle.sections['lig0_idx'])
    assert np.array_equal(bundle.sections['sdf_lig'], bundle.sections['sdf_lig0'])
    presets = meta['split_presets']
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
        for index in (1,):
            vertices = decode_part(bundle, meta['ligands'][index])
            signed = vertices @ np.asarray(preset['n']) - preset['d']
            if signed.max() > 0.3 and signed.min() < -0.3:
                expected_cut.append(index)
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
    assert len(multiple_meta['ligands']) == 2
    assert_no_licorice(multiple_meta)


def test_split_metrics_cut_and_blocked_on_known_planes():
    normal = np.array([1.0, 0.0, 0.0])

    def constant(value):
        return lambda points: np.full(len(points), value, dtype=np.float64)

    straddling = np.array([[-1.0, 0.0, 0.0], [1.0, 0.0, 0.0],
                           [0.0, 1.0, 0.0], [0.0, -1.0, 0.0]])
    metrics = _split_metrics(normal, 0.0, straddling, straddling.mean(0), 0.0,
                             constant(1.0))
    assert metrics['side_a'] is True
    assert metrics['cut'] is True
    assert metrics['insertable'] is True
    assert metrics['worst'] == pytest.approx(1.0)

    on_side_b = np.array([[1.0, 0.0, 0.0], [2.0, 0.0, 0.0],
                          [1.5, 1.0, 0.0], [1.5, -1.0, 0.0]])
    metrics = _split_metrics(normal, 0.5, on_side_b, on_side_b.mean(0), 0.0,
                             constant(-1.0))
    assert metrics['side_a'] is False
    assert metrics['cut'] is False
    assert metrics['insertable'] is False
    assert metrics['worst'] == pytest.approx(-1.0)

    assert _split_score(True, 0.5, 0) == pytest.approx(0.12)
    assert _split_score(False, 0.5, 0) == pytest.approx(0.0)
    assert _split_score(True, 0.3, 2) == pytest.approx(-0.16)
    assert _split_score(False, 0.8, 1) == pytest.approx(-0.34)

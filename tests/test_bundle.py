"""Tests for the ASM1/ASM2 bundle reader, canonical schema and deterministic ASM2 writer."""
from __future__ import annotations

import copy
import gzip
import json
import struct

import numpy as np
import pytest

from asmfit import read_bundle, write_bundle
from asmfit.bundle import schema
from conftest import FIXTURE

MULTILIGAND_FIXTURE = FIXTURE.parent / 'multiligand.blob'
LEGACY_META_KEYS = ('receptor', 'ligand', 'ligands', 'alignment', 'fit', 'sdf',
                    'split_presets', 'extra', 'licorice')


def pack(meta, binary: bytes = b'', json_bytes: bytes | None = None,
         magic: bytes = b'ASM2') -> bytes:
    payload = json.dumps(meta, separators=(',', ':')).encode() if json_bytes is None else json_bytes
    payload += b' ' * ((8 - len(payload) % 8) % 8)
    return gzip.compress(magic + struct.pack('<I', len(payload)) + payload + binary,
                         compresslevel=9, mtime=0)


def descriptor(**overrides):
    base = {'name': 'a', 'offset': 0, 'length': 12, 'dtype': 'uint32', 'shape': [3]}
    base.update(overrides)
    return base


def geometry_stats(nVerts=3, nTris=1):
    return {
        'bbox': [[0.0, 0.0, 0.0], [1.0, 1.0, 0.0]],
        'nVerts': nVerts,
        'nTris': nTris,
        'size': [1.0, 1.0, 0.0],
        'centroid': [0.333, 0.333, 0.0],
        'volume': 0.0,
        'area': 0.5,
        'edges': {'open': 3, 'nonManifold': 0},
    }


def tiny_sections():
    return {
        'rec_pos': np.array([[0, 0, 0], [65535, 0, 0], [0, 65535, 0]], dtype=np.uint16),
        'rec_idx': np.array([[0, 1, 2]], dtype=np.uint32),
        'rec_sdf': np.zeros(1, dtype=np.int8),
        'lig0_pos': np.array([[0, 0, 0], [65535, 0, 0], [0, 65535, 0]], dtype=np.uint16),
        'lig0_idx': np.array([[0, 1, 2]], dtype=np.uint32),
        'lig0_sdf': np.zeros(1, dtype=np.int8),
    }


def tiny_meta():
    alignment = {'found': False, 'R': [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
                 't': [0.0, 0.0, 0.0], 'rmsd': None, 'rotation_deg': 0.0}
    sdf = {'origin': [0.0, 0.0, 0.0], 'h': 0.5, 'dims': [1, 1, 1], 'range': 8.0}
    return {
        'format': 'asm2',
        'version': 2,
        'units': 'angstrom',
        'sections': [],
        'model': {
            'receptor': {
                'name': 'REC',
                'geometry': {'pos': 'rec_pos', 'idx': 'rec_idx',
                             **geometry_stats(), 'edges': {'open': 3, 'nonManifold': 0}},
            },
            'cavity': None,
            'ligands': [
                {'name': 'LIG', 'role': '',
                 'geometry': {'pos': 'lig0_pos', 'idx': 'lig0_idx',
                              **geometry_stats(), 'edges': {'open': 3, 'nonManifold': 0}}},
            ],
        },
        'analysis': {
            'sdf': {
                'receptor': {**sdf, 'section': 'rec_sdf'},
                'ligands': [{**sdf, 'section': 'lig0_sdf'}],
            },
            'alignments': [alignment],
            'fits': [None],
            'split_presets': [],
            'extra': [],
        },
    }


def test_fixture_asm1_reads_as_canonical_asm2(fixture_bundle):
    meta = fixture_bundle.meta
    sections = fixture_bundle.sections
    assert meta['format'] == 'asm2'
    assert meta['version'] == 2
    assert meta['units'] == 'angstrom'
    assert set(meta) == {'format', 'version', 'units', 'sections', 'model', 'analysis'}
    for key in LEGACY_META_KEYS:
        assert key not in meta

    model = meta['model']
    assert set(model) == {'receptor', 'cavity', 'ligands'}
    receptor = model['receptor']
    assert receptor['name'] == '6W63'
    geometry_keys = {'pos', 'idx', 'bbox', 'nVerts', 'nTris', 'size', 'centroid',
                     'volume', 'area', 'edges'}
    assert set(receptor['geometry']) == geometry_keys
    assert receptor['geometry']['pos'] == 'rec_pos'
    assert receptor['geometry']['idx'] == 'rec_idx'
    assert receptor['geometry']['nVerts'] == 74153
    assert receptor['geometry']['nTris'] == 148316
    assert receptor['geometry']['edges'] == {'open': 0, 'nonManifold': 1}

    assert model['cavity']['name'] == 'cavity'
    assert set(model['cavity']['geometry']) == geometry_keys
    assert model['cavity']['geometry']['pos'] == 'cav_pos'
    assert model['cavity']['geometry']['idx'] == 'cav_idx'
    assert model['cavity']['geometry']['nVerts'] == 527
    assert model['cavity']['geometry']['volume'] < 0

    assert len(model['ligands']) == 1
    ligand = model['ligands'][0]
    assert set(ligand) == {'name', 'role', 'geometry'}
    assert ligand['name'] == 'X77'
    assert ligand['role'] == ''
    assert set(ligand['geometry']) == geometry_keys
    assert ligand['geometry']['pos'] == 'lig0_pos'
    assert ligand['geometry']['idx'] == 'lig0_idx'
    assert ligand['geometry']['nVerts'] == 2453
    assert ligand['geometry']['nTris'] == 4902
    assert np.allclose(ligand['geometry']['centroid'], [3.042, 2.219, 18.928], atol=0.01)

    analysis = meta['analysis']
    assert set(analysis) == {'sdf', 'alignments', 'fits', 'split_presets', 'extra'}
    rec_sdf = analysis['sdf']['receptor']
    assert rec_sdf['section'] == 'rec_sdf'
    assert rec_sdf['dims'] == [165, 123, 104]
    assert analysis['sdf']['ligands'][0]['section'] == 'lig0_sdf'
    assert analysis['sdf']['ligands'][0]['dims'] == [42, 37, 37]
    assert len(analysis['alignments']) == 1
    assert analysis['alignments'][0]['found'] is True
    assert analysis['alignments'][0]['rotation_deg'] == pytest.approx(68.968, abs=0.01)
    assert len(analysis['fits']) == 1
    assert analysis['fits'][0]['ligand_min_clearance'] == pytest.approx(-0.679, abs=0.005)
    assert len(analysis['split_presets']) == 4
    for preset in analysis['split_presets']:
        assert set(preset) == {'n', 'd', 'worst', 'fracA', 'feasible',
                               'cut', 'blocked', 'worst_all'}
        assert preset['cut'] == [] and preset['blocked'] == []
        assert preset['worst_all'] == preset['worst']
        assert len(preset['n']) == 3

    expected_sections = ['rec_pos', 'rec_idx', 'rec_sdf', 'cav_pos', 'cav_idx',
                         'lig0_pos', 'lig0_idx', 'lig0_sdf']
    assert list(sections) == expected_sections
    assert [item['name'] for item in meta['sections']] == expected_sections
    assert 'lig_pos' not in sections and 'sdf_lig' not in sections
    assert sections['rec_pos'].dtype == np.uint16
    assert sections['rec_pos'].shape == (74153, 3)
    assert sections['rec_idx'].dtype == np.uint32
    assert sections['rec_sdf'].dtype == np.int8
    assert sections['lig0_pos'].shape == (2453, 3)
    assert sections['lig0_sdf'].shape == (57498,)
    for item in meta['sections']:
        assert item['offset'] % 8 == 0
        assert item['length'] == sections[item['name']].nbytes


def test_multiligand_asm1_fixture_normalizes_without_legacy_sections():
    bundle = read_bundle(MULTILIGAND_FIXTURE.read_bytes())
    meta = bundle.meta
    assert meta['format'] == 'asm2'
    ligands = meta['model']['ligands']
    assert [(entry['name'], entry['role']) for entry in ligands] == [
        ('X77', '配体'), ('SPH', '辅因子')]
    for index, entry in enumerate(ligands):
        assert entry['geometry']['pos'] == f'lig{index}_pos'
        assert entry['geometry']['idx'] == f'lig{index}_idx'
    assert len(meta['analysis']['alignments']) == 2
    assert all(item['found'] for item in meta['analysis']['alignments'])
    assert len(meta['analysis']['fits']) == 2
    assert meta['analysis']['sdf']['receptor']['section'] == 'rec_sdf'
    assert [item['section'] for item in meta['analysis']['sdf']['ligands']] == [
        'lig0_sdf', 'lig1_sdf']
    for preset in meta['analysis']['split_presets']:
        assert set(preset) == {'n', 'd', 'worst', 'fracA', 'feasible',
                               'cut', 'blocked', 'worst_all'}
    expected_sections = ['rec_pos', 'rec_idx', 'rec_sdf',
                         'lig0_pos', 'lig0_idx', 'lig0_sdf',
                         'lig1_pos', 'lig1_idx', 'lig1_sdf']
    assert list(bundle.sections) == expected_sections
    assert [item['name'] for item in meta['sections']] == expected_sections
    for legacy in ('lig_pos', 'lig_idx', 'sdf_lig', 'sdf_ligand'):
        assert legacy not in bundle.sections
    for key in LEGACY_META_KEYS:
        assert key not in meta


def test_fixture_round_trip_is_deterministic_asm2(fixture_bundle):
    original = FIXTURE.read_bytes()
    rebuilt = write_bundle(fixture_bundle.meta, fixture_bundle.sections)
    assert rebuilt == write_bundle(fixture_bundle.meta, fixture_bundle.sections)
    assert rebuilt != original
    raw = gzip.decompress(rebuilt)
    assert raw[:4] == b'ASM2'
    json_len = struct.unpack_from('<I', raw, 4)[0]
    assert json_len % 8 == 0
    meta = json.loads(raw[8:8 + json_len].decode('utf-8'))
    assert meta['format'] == 'asm2' and meta['version'] == 2
    assert meta['sections'] == fixture_bundle.meta['sections']
    base = 8 + json_len
    for item in meta['sections']:
        assert item['offset'] % 8 == 0
        assert base + item['offset'] + item['length'] <= len(raw)
    decoded = read_bundle(rebuilt)
    assert decoded.meta == fixture_bundle.meta
    assert list(decoded.sections) == list(fixture_bundle.sections)
    for name, array in fixture_bundle.sections.items():
        assert decoded.sections[name].dtype == array.dtype
        assert np.array_equal(decoded.sections[name], array)
    assert write_bundle(decoded.meta, decoded.sections) == rebuilt


def test_gzip_header_has_zero_mtime(fixture_bundle):
    rebuilt = write_bundle(fixture_bundle.meta, fixture_bundle.sections)
    assert rebuilt[:2] == b'\x1f\x8b'
    assert rebuilt[4:8] == b'\x00\x00\x00\x00'


def test_write_bundle_round_trip_with_fresh_canonical_sections():
    meta = tiny_meta()
    sections = tiny_sections()
    blob = write_bundle(meta, sections)
    bundle = read_bundle(blob)
    assert bundle.meta['format'] == 'asm2'
    assert bundle.meta['version'] == 2
    assert list(bundle.sections) == ['rec_pos', 'rec_idx', 'rec_sdf',
                                     'lig0_pos', 'lig0_idx', 'lig0_sdf']
    for name, array in sections.items():
        assert bundle.sections[name].dtype == array.dtype
        assert np.array_equal(bundle.sections[name], array)
    assert bundle.meta['model']['receptor']['name'] == 'REC'
    assert bundle.meta['analysis']['fits'] == [None]
    assert write_bundle(meta, sections) == blob


def test_write_bundle_drops_unreferenced_legacy_sections():
    meta = tiny_meta()
    sections = tiny_sections()
    sections['lig_pos'] = sections['lig0_pos']
    sections['sdf_lig'] = sections['lig0_sdf']
    blob = write_bundle(meta, sections)
    decoded = read_bundle(blob)
    assert list(decoded.sections) == ['rec_pos', 'rec_idx', 'rec_sdf',
                                      'lig0_pos', 'lig0_idx', 'lig0_sdf']
    assert b'lig_pos' not in gzip.decompress(blob)


def test_write_bundle_accepts_legacy_asm1_meta_and_normalizes_sections():
    stats = geometry_stats()
    alignment = {'found': False, 'R': [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
                 't': [0.0, 0.0, 0.0], 'rmsd': None, 'rotation_deg': 0.0}
    fit = {'ligand_min_clearance': -0.5, 'ligand_p5': 0.0, 'ligand_median': 0.1,
           'interference_area_frac': 0.1, 'tight_area_frac_0.5': 0.2,
           'buried_area_frac_2.0': 0.3, 'pocket_verts': 4,
           'pocket_min_clearance': -0.5, 'target_clearance': 0.2,
           'suggest_ligand_scale': 0.9, 'suggest_pocket_offset': 0.7}
    meta = {
        'format': 'asm1',
        'units': 'angstrom',
        'sections': [],
        'receptor': {**stats, 'name': 'REC', 'pos': 'rec_pos', 'idx': 'rec_idx'},
        'ligand': {**stats, 'name': 'LIG', 'pos': 'lig_pos', 'idx': 'lig_idx'},
        'cavity': None,
        'extra': [],
        'alignment': alignment,
        'fit': fit,
        'licorice': {'legacy': True},
        'sdf': {
            'receptor': {'origin': [0.0, 0.0, 0.0], 'h': 0.5, 'dims': [1, 1, 1],
                         'range': 8.0, 'section': 'sdf_rec'},
            'ligand': {'origin': [0.0, 0.0, 0.0], 'h': 0.5, 'dims': [1, 1, 1],
                       'range': 8.0, 'section': 'sdf_ligand'},
        },
        'split_presets': [{'n': [1.0, 0.0, 0.0], 'd': 0.0, 'worst': -0.4,
                           'fracA': 0.5, 'feasible': True}],
    }
    base_sections = tiny_sections()
    sections = {
        'rec_pos': base_sections['rec_pos'],
        'rec_idx': base_sections['rec_idx'],
        'sdf_rec': base_sections['rec_sdf'],
        'lig_pos': base_sections['lig0_pos'],
        'lig_idx': base_sections['lig0_idx'],
        'sdf_ligand': base_sections['lig0_sdf'],
    }
    blob = write_bundle(meta, sections)
    decoded = read_bundle(blob)
    out = decoded.meta
    assert out['format'] == 'asm2' and out['version'] == 2
    assert 'licorice' not in out
    assert out['model']['ligands'][0]['name'] == 'LIG'
    assert out['model']['ligands'][0]['role'] == ''
    assert list(decoded.sections) == ['rec_pos', 'rec_idx', 'rec_sdf',
                                      'lig0_pos', 'lig0_idx', 'lig0_sdf']
    assert out['analysis']['sdf']['ligands'][0]['section'] == 'lig0_sdf'
    assert out['analysis']['alignments'][0] == alignment
    assert out['analysis']['fits'][0] == fit
    preset = out['analysis']['split_presets'][0]
    assert preset['cut'] == [] and preset['blocked'] == []
    assert preset['worst_all'] == pytest.approx(-0.4)


def test_schema_validation_errors():
    good_meta = tiny_meta()
    good_sections = tiny_sections()

    with pytest.raises(ValueError, match='format'):
        schema.normalize_bundle({'format': 'asm9'}, good_sections)
    with pytest.raises(ValueError, match='version'):
        bad = copy.deepcopy(good_meta)
        bad['version'] = 1
        schema.normalize_bundle(bad, good_sections)
    with pytest.raises(ValueError, match='model'):
        schema.normalize_bundle({'format': 'asm2', 'version': 2}, good_sections)
    with pytest.raises(ValueError, match='pos'):
        bad = copy.deepcopy(good_meta)
        bad['model']['receptor']['geometry']['pos'] = 'wrong_pos'
        schema.normalize_bundle(bad, good_sections)
    with pytest.raises(ValueError, match='missing the section'):
        missing = dict(good_sections)
        del missing['rec_sdf']
        schema.normalize_bundle(good_meta, missing)
    with pytest.raises(ValueError, match='nVerts'):
        bad = copy.deepcopy(good_meta)
        bad['model']['receptor']['geometry']['nVerts'] = 4
        schema.normalize_bundle(bad, good_sections)
    with pytest.raises(TypeError):
        schema.normalize_bundle(good_meta, {'rec_pos': 'not an array'})
    with pytest.raises(ValueError):
        write_bundle(good_meta, {**good_sections,
                                 'rec_pos': good_sections['rec_pos'].astype(np.int64)})
    with pytest.raises(ValueError):
        write_bundle({'sections': []}, {'a': np.zeros(3, dtype=np.int64)})


def test_not_gzip():
    with pytest.raises(ValueError):
        read_bundle(b'definitely not gzip')


def test_too_short_after_gunzip():
    with pytest.raises(ValueError):
        read_bundle(gzip.compress(b'ASM2'))


def test_bad_magic():
    blob = gzip.compress(b'ASM3' + struct.pack('<I', 4) + b'    ')
    with pytest.raises(ValueError):
        read_bundle(blob)


def test_magic_format_mismatch():
    meta = {'format': 'asm1', 'sections': []}
    with pytest.raises(ValueError):
        read_bundle(pack(meta, magic=b'ASM2'))
    meta = {'format': 'asm2', 'sections': []}
    with pytest.raises(ValueError):
        read_bundle(pack(meta, magic=b'ASM1'))


def test_metadata_length_past_end():
    blob = gzip.compress(b'ASM2' + struct.pack('<I', 999) + b'    ')
    with pytest.raises(ValueError):
        read_bundle(blob)


def test_invalid_json_metadata():
    with pytest.raises(ValueError):
        read_bundle(pack({}, json_bytes=b'{not json'))


def test_metadata_must_be_object():
    with pytest.raises(ValueError):
        read_bundle(pack([], json_bytes=b'[]'))


def test_missing_sections_list():
    with pytest.raises(ValueError):
        read_bundle(pack({'format': 'asm2'}))


def test_unsupported_section_dtype():
    meta = {'format': 'asm2', 'version': 2, 'sections': [descriptor(dtype='float32')]}
    with pytest.raises(ValueError):
        read_bundle(pack(meta, b'\x00' * 12))


def test_invalid_shape():
    meta = {'format': 'asm2', 'version': 2, 'sections': [descriptor(shape='three')]}
    with pytest.raises(ValueError):
        read_bundle(pack(meta, b'\x00' * 12))


def test_misaligned_offset():
    meta = {'format': 'asm2', 'version': 2, 'sections': [descriptor(offset=4)]}
    with pytest.raises(ValueError):
        read_bundle(pack(meta, b'\x00' * 16))


def test_length_mismatch():
    meta = {'format': 'asm2', 'version': 2, 'sections': [descriptor(length=8)]}
    with pytest.raises(ValueError):
        read_bundle(pack(meta, b'\x00' * 12))


def test_section_runs_past_binary_part():
    meta = {'format': 'asm2', 'version': 2, 'sections': [descriptor(offset=16)]}
    with pytest.raises(ValueError):
        read_bundle(pack(meta, b'\x00' * 12))


def test_duplicate_section_name():
    entry = [descriptor(name='a', offset=0), descriptor(name='a', offset=12)]
    meta = {'format': 'asm2', 'version': 2, 'sections': entry}
    with pytest.raises(ValueError):
        read_bundle(pack(meta, b'\x00' * 24))


def test_non_object_section_descriptor():
    meta = {'format': 'asm2', 'version': 2, 'sections': ['nope']}
    with pytest.raises(ValueError):
        read_bundle(pack(meta))

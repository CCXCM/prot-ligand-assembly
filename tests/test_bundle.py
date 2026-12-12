"""Tests for the ASM1 bundle reader / writer."""
from __future__ import annotations

import gzip
import json
import struct

import numpy as np
import pytest

from asmfit.bundle import read_bundle, write_bundle
from conftest import FIXTURE


def pack(meta, binary: bytes = b'', json_bytes: bytes | None = None) -> bytes:
    payload = json.dumps(meta, separators=(',', ':')).encode() if json_bytes is None else json_bytes
    payload += b' ' * ((8 - len(payload) % 8) % 8)
    return gzip.compress(b'ASM1' + struct.pack('<I', len(payload)) + payload + binary,
                         compresslevel=9, mtime=0)


def descriptor(**overrides):
    base = {'name': 'a', 'offset': 0, 'length': 12, 'dtype': 'uint32', 'shape': [3]}
    base.update(overrides)
    return base


def test_fixture_round_trip_is_byte_identical(fixture_bundle):
    original = FIXTURE.read_bytes()
    rebuilt = write_bundle(fixture_bundle.meta, fixture_bundle.sections)
    assert rebuilt == original


def test_gzip_header_has_zero_mtime(fixture_bundle):
    rebuilt = write_bundle(fixture_bundle.meta, fixture_bundle.sections)
    assert rebuilt[:2] == b'\x1f\x8b'
    assert rebuilt[4:8] == b'\x00\x00\x00\x00'


def test_read_bundle_exposes_meta_and_sections(fixture_bundle):
    meta = fixture_bundle.meta
    sections = fixture_bundle.sections
    assert meta['format'] == 'asm1'
    assert meta['units'] == 'angstrom'
    assert sections['rec_pos'].dtype == np.uint16
    assert sections['rec_pos'].shape == (74153, 3)
    assert sections['rec_idx'].dtype == np.uint32
    assert sections['sdf_rec'].dtype == np.int8
    assert int(sections['rec_idx'].min()) >= 0
    assert int(sections['rec_idx'].max()) < 74153


def test_write_bundle_round_trip_with_fresh_sections():
    sections = {
        'pos': np.arange(6, dtype=np.uint16).reshape(2, 3),
        'idx': np.array([[0, 1, 0]], dtype=np.uint32),
        'sdf': np.array([-127, 0, 127], dtype=np.int8),
    }
    meta = {'format': 'asm1', 'units': 'angstrom', 'sections': []}
    bundle = read_bundle(write_bundle(meta, sections))
    assert list(bundle.sections) == ['pos', 'idx', 'sdf']
    for name, array in sections.items():
        assert bundle.sections[name].dtype == array.dtype
        assert np.array_equal(bundle.sections[name], array)


def test_write_bundle_rejects_unsupported_dtype():
    with pytest.raises(ValueError):
        write_bundle({'sections': []}, {'a': np.zeros(3, dtype=np.int64)})


def test_not_gzip():
    with pytest.raises(ValueError):
        read_bundle(b'definitely not gzip')


def test_too_short_after_gunzip():
    with pytest.raises(ValueError):
        read_bundle(gzip.compress(b'ASM1'))


def test_bad_magic():
    blob = gzip.compress(b'ASM2' + struct.pack('<I', 4) + b'    ')
    with pytest.raises(ValueError):
        read_bundle(blob)


def test_metadata_length_past_end():
    blob = gzip.compress(b'ASM1' + struct.pack('<I', 999) + b'    ')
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
        read_bundle(pack({'format': 'asm1'}))


def test_unsupported_section_dtype():
    with pytest.raises(ValueError):
        read_bundle(pack({'sections': [descriptor(dtype='float32')]}, b'\x00' * 12))


def test_invalid_shape():
    with pytest.raises(ValueError):
        read_bundle(pack({'sections': [descriptor(shape='three')]}, b'\x00' * 12))


def test_misaligned_offset():
    with pytest.raises(ValueError):
        read_bundle(pack({'sections': [descriptor(offset=4)]}, b'\x00' * 16))


def test_length_mismatch():
    with pytest.raises(ValueError):
        read_bundle(pack({'sections': [descriptor(length=8)]}, b'\x00' * 12))


def test_section_runs_past_binary_part():
    with pytest.raises(ValueError):
        read_bundle(pack({'sections': [descriptor(offset=16)]}, b'\x00' * 12))


def test_duplicate_section_name():
    entry = [descriptor(name='a', offset=0), descriptor(name='a', offset=12)]
    with pytest.raises(ValueError):
        read_bundle(pack({'sections': entry}, b'\x00' * 24))


def test_non_object_section_descriptor():
    with pytest.raises(ValueError):
        read_bundle(pack({'sections': ['nope']}))

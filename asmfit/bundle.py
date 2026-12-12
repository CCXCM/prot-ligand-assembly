"""ASM1 data bundle: meta JSON + 8-byte aligned binary sections.

Layout: gzip( b'ASM1' | uint32 LE jsonLen | JSON meta padded with spaces to
8 bytes | binary sections ).  Each section starts on an 8-byte boundary
counted from the start of the binary part; meta.sections lists
{name, offset, length, dtype, shape} with offset relative to that start.
"""
from __future__ import annotations

import gzip
import json
import struct
from dataclasses import dataclass

import numpy as np

MAGIC = b'ASM1'
ALIGNMENT = 8
ALLOWED_DTYPES = ('uint16', 'uint32', 'int8')


@dataclass
class Bundle:
    """Decoded ASM1 bundle: the JSON metadata and the section arrays."""

    meta: dict
    sections: dict[str, np.ndarray]


def _dtype(name) -> np.dtype:
    if not isinstance(name, str) or name not in ALLOWED_DTYPES:
        raise ValueError(
            f'unsupported section dtype {name!r}; expected one of {", ".join(ALLOWED_DTYPES)}')
    return np.dtype(name)


def _metadata(payload: bytes) -> tuple[dict, bytes]:
    if not isinstance(payload, (bytes, bytearray, memoryview)):
        raise TypeError('bundle data must be bytes')
    payload = bytes(payload)
    if not payload:
        raise ValueError('bundle is empty')
    try:
        raw = gzip.decompress(payload)
    except (OSError, EOFError) as exc:
        raise ValueError(f'bundle is not valid gzip data: {exc}') from exc
    if len(raw) < 8:
        raise ValueError('bundle is too short: missing magic or metadata length')
    if raw[:4] != MAGIC:
        raise ValueError(f'bad bundle magic {raw[:4]!r}; expected {MAGIC!r}')
    json_len = struct.unpack_from('<I', raw, 4)[0]
    if json_len == 0:
        raise ValueError('bundle metadata length is zero')
    end = 8 + json_len
    if end > len(raw):
        raise ValueError(
            f'bundle metadata length {json_len} exceeds the {len(raw) - 8} available bytes')
    try:
        meta = json.loads(raw[8:end].decode('utf-8'))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError(f'bundle metadata is not valid UTF-8 JSON: {exc}') from exc
    if not isinstance(meta, dict):
        raise ValueError('bundle metadata must be a JSON object')
    return meta, raw[end:]


def read_bundle(data: bytes) -> Bundle:
    """Decode bundle bytes; malformed input raises ValueError."""
    meta, binary = _metadata(data)

    descriptors = meta.get('sections')
    if not isinstance(descriptors, list):
        raise ValueError('bundle metadata has no sections list')

    sections: dict[str, np.ndarray] = {}
    for position, descriptor in enumerate(descriptors):
        if not isinstance(descriptor, dict):
            raise ValueError(f'section {position} descriptor is not an object')
        name = descriptor.get('name')
        if not isinstance(name, str) or not name:
            raise ValueError(f'section {position} has no name')
        if name in sections:
            raise ValueError(f'duplicate section name {name!r}')
        try:
            dtype = _dtype(descriptor.get('dtype'))
        except ValueError as exc:
            raise ValueError(f'section {name!r}: {exc}') from exc

        shape = descriptor.get('shape')
        if not isinstance(shape, list) or any(
                not isinstance(dim, int) or isinstance(dim, bool) or dim < 0 for dim in shape):
            raise ValueError(f'section {name!r} has an invalid shape {shape!r}')
        count = 1
        for dim in shape:
            count *= dim

        offset = descriptor.get('offset')
        length = descriptor.get('length')
        for key, value in (('offset', offset), ('length', length)):
            if not isinstance(value, int) or isinstance(value, bool) or value < 0:
                raise ValueError(f'section {name!r} has an invalid {key} {value!r}')
        if offset % ALIGNMENT:
            raise ValueError(
                f'section {name!r} offset {offset} is not {ALIGNMENT}-byte aligned')
        if length != count * dtype.itemsize:
            raise ValueError(
                f'section {name!r} length {length} does not match shape {shape} '
                f'and dtype {dtype.name} ({count * dtype.itemsize} bytes)')
        if offset + length > len(binary):
            raise ValueError(
                f'section {name!r} runs past the end of the binary part '
                f'({offset + length} > {len(binary)})')
        array = np.frombuffer(binary, dtype=dtype, count=count, offset=offset)
        sections[name] = array.reshape(shape).copy()
    return Bundle(meta=meta, sections=sections)


def _descriptor_order(meta: dict, sections: dict[str, np.ndarray]) -> list[str]:
    order: list[str] = []
    descriptors = meta.get('sections')
    if isinstance(descriptors, list):
        for descriptor in descriptors:
            if isinstance(descriptor, dict):
                name = descriptor.get('name')
                if isinstance(name, str) and name in sections and name not in order:
                    order.append(name)
    for name in sections:
        if name not in order:
            order.append(name)
    return order


def write_bundle(meta: dict, sections: dict[str, np.ndarray]) -> bytes:
    """Encode metadata and section arrays into deterministic bundle bytes.

    Sections keep the order declared in meta['sections'] (any extra arrays are
    appended in mapping order); every section is padded to an 8-byte boundary.
    """
    if not isinstance(meta, dict):
        raise TypeError('meta must be a dict')
    if not isinstance(sections, dict):
        raise TypeError('sections must be a dict')

    blob = bytearray()
    descriptors = []
    for name in _descriptor_order(meta, sections):
        if not isinstance(name, str) or not name:
            raise ValueError(f'invalid section name {name!r}')
        array = sections[name]
        if not isinstance(array, np.ndarray):
            raise TypeError(f'section {name!r} must be a numpy array, not {type(array).__name__}')
        if array.dtype.name not in ALLOWED_DTYPES:
            raise ValueError(
                f'section {name!r} has unsupported dtype {array.dtype.name!r}; '
                f'expected one of {", ".join(ALLOWED_DTYPES)}')
        array = np.ascontiguousarray(array, dtype=np.dtype(array.dtype.name))
        blob.extend(b'\0' * ((ALIGNMENT - len(blob) % ALIGNMENT) % ALIGNMENT))
        raw = array.tobytes()
        descriptors.append({
            'name': name,
            'offset': len(blob),
            'length': len(raw),
            'dtype': array.dtype.name,
            'shape': list(array.shape),
        })
        blob.extend(raw)

    output_meta = dict(meta)
    output_meta['sections'] = descriptors
    js = json.dumps(output_meta, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    js += b' ' * ((ALIGNMENT - len(js) % ALIGNMENT) % ALIGNMENT)
    return gzip.compress(MAGIC + struct.pack('<I', len(js)) + js + bytes(blob),
                         compresslevel=9, mtime=0)

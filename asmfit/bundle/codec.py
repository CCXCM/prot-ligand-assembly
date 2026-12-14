"""ASM2 container codec: gzip + magic + aligned JSON metadata + binary sections."""
from __future__ import annotations

import gzip
import json
import struct

import numpy as np

MAGIC_ASM1 = b'ASM1'
MAGIC_ASM2 = b'ASM2'
MAGIC = MAGIC_ASM2
ALIGNMENT = 8
ALLOWED_DTYPES = ('uint16', 'uint32', 'int8')


def _dtype(name) -> np.dtype:
    if not isinstance(name, str) or name not in ALLOWED_DTYPES:
        raise ValueError(
            f'unsupported section dtype {name!r}; expected one of {", ".join(ALLOWED_DTYPES)}')
    return np.dtype(name)


def _metadata(payload) -> tuple[bytes, dict, bytes]:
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
    magic = raw[:4]
    if magic not in (MAGIC_ASM1, MAGIC_ASM2):
        raise ValueError(
            f'bad bundle magic {magic!r}; expected {MAGIC_ASM1!r} or {MAGIC_ASM2!r}')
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
    expected_format = 'asm1' if magic == MAGIC_ASM1 else 'asm2'
    bundle_format = meta.get('format')
    if bundle_format not in ('asm1', 'asm2'):
        raise ValueError(
            f'unsupported bundle format {bundle_format!r}; expected "asm1" or "asm2"')
    if bundle_format != expected_format:
        raise ValueError(
            f'bundle magic {magic!r} does not match metadata format {bundle_format!r}')
    return magic, meta, raw[end:]


def decode(data) -> tuple[dict, dict[str, np.ndarray]]:
    """Decode ASM1 or ASM2 bundle bytes into raw (meta, sections) without schema normalization."""
    _, meta, binary = _metadata(data)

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
    return meta, sections


def _section_arrays(sections: dict):
    arrays = []
    for name, array in sections.items():
        if not isinstance(name, str) or not name:
            raise ValueError(f'invalid section name {name!r}')
        if not isinstance(array, np.ndarray):
            raise TypeError(f'section {name!r} must be a numpy array, not {type(array).__name__}')
        if array.dtype.name not in ALLOWED_DTYPES:
            raise ValueError(
                f'section {name!r} has unsupported dtype {array.dtype.name!r}; '
                f'expected one of {", ".join(ALLOWED_DTYPES)}')
        arrays.append((name, np.ascontiguousarray(array, dtype=np.dtype(array.dtype.name))))
    return arrays


def describe(sections: dict) -> list[dict]:
    """Build canonical section descriptors for the packed 8-byte aligned layout."""
    descriptors = []
    offset = 0
    for name, array in _section_arrays(sections):
        offset += (ALIGNMENT - offset % ALIGNMENT) % ALIGNMENT
        length = int(array.nbytes)
        descriptors.append({
            'name': name,
            'offset': offset,
            'length': length,
            'dtype': array.dtype.name,
            'shape': list(array.shape),
        })
        offset += length
    return descriptors


def encode(meta: dict, sections: dict[str, np.ndarray]) -> bytes:
    """Encode canonical metadata and section arrays as deterministic ASM2 bytes."""
    if not isinstance(meta, dict):
        raise TypeError('meta must be a dict')
    if not isinstance(sections, dict):
        raise TypeError('sections must be a dict')
    if meta.get('format') != 'asm2':
        raise ValueError(f"ASM2 writer requires meta format 'asm2', not {meta.get('format')!r}")
    if meta.get('version') != 2 or isinstance(meta.get('version'), bool):
        raise ValueError(f"ASM2 writer requires meta version 2, not {meta.get('version')!r}")

    blob = bytearray()
    descriptors = []
    for name, array in _section_arrays(sections):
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
    return gzip.compress(MAGIC_ASM2 + struct.pack('<I', len(js)) + js + bytes(blob),
                         compresslevel=9, mtime=0)

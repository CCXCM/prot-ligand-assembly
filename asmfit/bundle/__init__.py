"""ASM2 bundle: canonical Bundle, ASM1/ASM2 reader and deterministic ASM2 writer."""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from . import codec, schema


@dataclass
class Bundle:
    """Decoded bundle normalized to the canonical ASM2 metadata schema."""

    meta: dict
    sections: dict[str, np.ndarray]


def read_bundle(data) -> Bundle:
    """Decode an ASM1 or ASM2 bundle; malformed input raises ValueError."""
    raw_meta, raw_sections = codec.decode(data)
    canonical_meta, canonical_sections, _ = schema.normalize_bundle(
        raw_meta, raw_sections)
    canonical_meta['sections'] = codec.describe(canonical_sections)
    return Bundle(meta=canonical_meta, sections=canonical_sections)


def write_bundle(meta: dict, sections: dict[str, np.ndarray]) -> bytes:
    """Encode canonical metadata and section arrays into deterministic ASM2 bytes."""
    if not isinstance(meta, dict):
        raise TypeError('meta must be a dict')
    if not isinstance(sections, dict):
        raise TypeError('sections must be a dict')
    canonical_meta, canonical_sections, _ = schema.normalize_bundle(meta, sections)
    return codec.encode(canonical_meta, canonical_sections)

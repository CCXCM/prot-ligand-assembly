"""Shared fixtures and geometry helpers for the asmfit test suite."""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
import pytest

FIXTURE = Path(__file__).resolve().parent / 'fixtures' / '6w63-x77.blob'


@pytest.fixture(scope='session')
def fixture_bundle():
    """The fixture bundle, decoded once per test session."""
    from asmfit.bundle import read_bundle
    return read_bundle(FIXTURE.read_bytes())


def part_entry(bundle, key):
    """Resolve a canonical model part by key ('receptor', 'cavity', 'ligand', index or entry)."""
    if isinstance(key, dict):
        return key
    meta = bundle.meta
    if key == 'receptor':
        return meta['model']['receptor']
    if key == 'cavity':
        return meta['model']['cavity']
    if key == 'ligand':
        return meta['model']['ligands'][0]
    if isinstance(key, str) and key.startswith('ligand'):
        suffix = key[len('ligand'):]
        if suffix.isdigit():
            return meta['model']['ligands'][int(suffix)]
    if isinstance(key, int):
        return meta['model']['ligands'][key]
    raise KeyError(key)


def part_geometry(part: dict) -> dict:
    geometry = part.get('geometry')
    return geometry if isinstance(geometry, dict) else part


def part_mesh(bundle, part):
    """Decode a quantised bundle part back to float64 vertices and int64 triangles."""
    part = part_entry(bundle, part)
    geometry = part_geometry(part)
    lo, hi = (np.asarray(bound, dtype=np.float64) for bound in geometry['bbox'])
    quantised = bundle.sections[geometry['pos']].astype(np.float64)
    vertices = quantised / 65535.0 * (hi - lo) + lo
    return vertices, bundle.sections[geometry['idx']].astype(np.int64)


def rotation_matrix(axis, angle: float) -> np.ndarray:
    axis = np.asarray(axis, dtype=np.float64)
    axis = axis / np.linalg.norm(axis)
    x, y, z = axis
    c, s = math.cos(angle), math.sin(angle)
    return np.array([
        [c + x * x * (1 - c), x * y * (1 - c) - z * s, x * z * (1 - c) + y * s],
        [y * x * (1 - c) + z * s, c + y * y * (1 - c), y * z * (1 - c) - x * s],
        [z * x * (1 - c) - y * s, z * y * (1 - c) + x * s, c + z * z * (1 - c)],
    ])


def icosphere(radius: float = 1.0, subdiv: int = 1, center=(0.0, 0.0, 0.0),
              reverse: bool = False):
    """Small closed sphere mesh; reverse=True flips the winding (negative volume)."""
    from asmfit.geometry.mesh import mesh_volume
    phi = (1 + 5 ** 0.5) / 2
    vertices = [
        (-1, phi, 0), (1, phi, 0), (-1, -phi, 0), (1, -phi, 0),
        (0, -1, phi), (0, 1, phi), (0, -1, -phi), (0, 1, -phi),
        (phi, 0, -1), (phi, 0, 1), (-phi, 0, -1), (-phi, 0, 1),
    ]
    vertices = [np.asarray(v, dtype=np.float64) / np.linalg.norm(v) for v in vertices]
    faces = [
        (0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11),
        (1, 5, 9), (5, 11, 4), (11, 10, 2), (10, 7, 6), (7, 1, 8),
        (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8), (3, 8, 9),
        (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1),
    ]
    for _ in range(subdiv):
        cache: dict[tuple[int, int], int] = {}
        new_faces = []

        def midpoint(a: int, b: int) -> int:
            key = (min(a, b), max(a, b))
            if key not in cache:
                point = vertices[a] + vertices[b]
                cache[key] = len(vertices)
                vertices.append(point / np.linalg.norm(point))
            return cache[key]

        for a, b, c in faces:
            ab, bc, ca = midpoint(a, b), midpoint(b, c), midpoint(c, a)
            new_faces.extend([(a, ab, ca), (b, bc, ab), (c, ca, bc), (ab, bc, ca)])
        faces = new_faces
    points = np.array(vertices) * radius + np.asarray(center, dtype=np.float64)
    triangles = np.array(faces, dtype=np.int64)
    if (mesh_volume(points, triangles) > 0) == reverse:
        triangles = triangles[:, ::-1]
    return points, triangles


def fan(indices):
    return [(indices[0], indices[k], indices[k + 1]) for k in range(1, len(indices) - 1)]

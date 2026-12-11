"""Tests for the mesh / primitive readers."""
from __future__ import annotations

import struct

import numpy as np
import pytest

from asmfit import formats
from asmfit import meshlib as ml


def write_binary_stl(path, vertices, faces):
    ml.write_stl(str(path), np.asarray(vertices, dtype=np.float64),
                 np.asarray(faces, dtype=np.int64))


def write_ascii_stl(path, vertices, faces):
    lines = ['solid ascii']
    for face in faces:
        points = np.asarray(vertices)[face]
        lines.append('facet normal 0 0 0')
        lines.append('  outer loop')
        for point in points:
            lines.append('    vertex %.9g %.9g %.9g' % tuple(point))
        lines.append('  endloop')
        lines.append('endfacet')
    lines.append('endsolid ascii')
    path.write_text('\n'.join(lines) + '\n')


def test_stl_binary_and_ascii(tmp_path):
    V = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]], dtype=np.float64)
    F = np.array([[0, 1, 2], [0, 1, 3]], dtype=np.int64)
    binary = tmp_path / 'mesh.stl'
    ascii_file = tmp_path / 'mesh_ascii.stl'
    write_binary_stl(binary, V, F)
    write_ascii_stl(ascii_file, V, F)
    Pb, Tb = formats.read_mesh(binary)
    Pa, Ta = formats.read_mesh(ascii_file)
    assert Pb.dtype == np.float64 and Tb.dtype == np.int64
    assert np.allclose(Pb, V[F].reshape(-1, 3))
    assert np.allclose(Pa, V[F].reshape(-1, 3))
    assert np.array_equal(Tb, Ta)


def test_obj_triangles_quads_ngons_and_negative_indices(tmp_path):
    path = tmp_path / 'mesh.obj'
    path.write_text(
        '# comment\n'
        'mtllib material.mtl\n'
        'o thing\n'
        'g group\n'
        'v 0 0 0\n'
        'v 1 0 0\n'
        'v 1 1 0\n'
        'v 0 1 0\n'
        'v -1 0 0\n'
        'vt 0 0\n'
        'vn 0 0 1\n'
        'usemtl material\n'
        'f 1/1/1 2/2/1 3/1/1\n'
        'f 1 2 3 4\n'
        'f 1 2 3 4 5\n'
        'f -5 -4 -3\n')
    points, triangles = formats.read_mesh(path)
    assert points.shape == (5, 3)
    expected = [[0, 1, 2], [0, 1, 2], [0, 2, 3], [0, 1, 2], [0, 2, 3], [0, 3, 4],
                [0, 1, 2]]
    assert triangles.tolist() == expected


def test_ply_ascii_and_binary(tmp_path):
    vertices = np.array([
        [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [-1, 0, 0],
    ], dtype=np.float64)
    faces = [[0, 1, 2, 3], [0, 1, 2, 3, 4]]
    expected = [[0, 1, 2], [0, 2, 3], [0, 1, 2], [0, 2, 3], [0, 3, 4]]

    ascii_file = tmp_path / 'mesh.ply'
    ascii_file.write_text(
        'ply\n'
        'format ascii 1.0\n'
        'comment written by hand\n'
        'element vertex 5\n'
        'property float x\n'
        'property float y\n'
        'property float z\n'
        'element face 2\n'
        'property list uchar int vertex_indices\n'
        'end_header\n'
        '0 0 0\n1 0 0\n1 1 0\n0 1 0\n-1 0 0\n'
        '4 0 1 2 3\n'
        '5 0 1 2 3 4\n')
    Pa, Ta = formats.read_mesh(ascii_file)

    binary_file = tmp_path / 'mesh_bin.ply'
    header = (
        b'ply\n'
        b'format binary_little_endian 1.0\n'
        b'element vertex 5\n'
        b'property float x\n'
        b'property float y\n'
        b'property float z\n'
        b'property float nx\n'
        b'property float ny\n'
        b'property float nz\n'
        b'element face 2\n'
        b'property list uchar int vertex_indices\n'
        b'end_header\n')
    block = np.hstack([vertices, np.tile([0.0, 0.0, 1.0], (5, 1))]).astype('<f4')
    body = block.tobytes()
    body += struct.pack('<B4i', 4, *faces[0])
    body += struct.pack('<B5i', 5, *faces[1])
    binary_file.write_bytes(header + body)
    Pb, Tb = formats.read_mesh(binary_file)

    assert np.allclose(Pa, vertices)
    assert np.allclose(Pb, vertices)
    assert Ta.tolist() == expected
    assert Tb.tolist() == expected


def test_vrml_two_shapes_nested_transform_and_quad(tmp_path):
    path = tmp_path / 'scene.wrl'
    path.write_text(
        '#VRML V2.0 utf8\n'
        'DEF first Shape {\n'
        '  appearance Appearance { material Material { diffuseColor 0.5 0.5 0.5 } }\n'
        '  geometry IndexedFaceSet {\n'
        '    coord Coordinate { point [ 0 0 0, 1 0 0, 1 1 0, 0 1 0 ] }\n'
        '    coordIndex [ 0, 1, 2, 3, -1 ]\n'
        '  }\n'
        '}\n'
        'Transform {\n'
        '  translation 10 0 0\n'
        '  rotation 0 0 1 1.5707963267948966\n'
        '  scale 2 2 2\n'
        '  children [\n'
        '    Shape { geometry IndexedFaceSet {\n'
        '      coord Coordinate { point [ 1 0 0, 2 0 0, 2 1 0 ] }\n'
        '      coordIndex [ 0, 1, 2, -1 ] } }\n'
        '  ]\n'
        '}\n'
        'Transform {\n'
        '  translation 0 5 0\n'
        '  children Transform {\n'
        '    scale 3 3 3\n'
        '    children Shape { geometry IndexedFaceSet {\n'
        '      coord Coordinate { point [ 1 0 0, 2 0 0, 2 1 0 ] }\n'
        '      coordIndex [ 0, 1, 2, -1 ] } }\n'
        '  }\n'
        '}\n'
        'USE first\n')
    points, triangles = formats.read_mesh(path)
    expected_points = np.array([
        [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
        [10, 2, 0], [10, 4, 0], [8, 4, 0],
        [3, 5, 0], [6, 5, 0], [6, 8, 0],
    ], dtype=np.float64)
    expected_triangles = [[0, 1, 2], [0, 2, 3], [4, 5, 6], [7, 8, 9]]
    assert np.allclose(points, expected_points, atol=1e-12)
    assert triangles.tolist() == expected_triangles


def test_vrml_group_children_are_traversed(tmp_path):
    path = tmp_path / 'group.wrl'
    path.write_text(
        '#VRML V2.0 utf8\n'
        'Group {\n'
        '  children [\n'
        '    Transform { translation 4 5 6 children Shape { geometry IndexedFaceSet {\n'
        '      coord Coordinate { point [ 0 0 0, 1 0 0, 0 1 0 ] }\n'
        '      coordIndex [ 0, 1, 2, -1 ] } } }\n'
        '    Shape { geometry IndexedFaceSet {\n'
        '      coord Coordinate { point [ 2 0 0, 3 0 0, 2 1 0 ] }\n'
        '      coordIndex [ 0, 1, 2, -1 ] } }\n'
        '  ]\n'
        '}\n')
    points, triangles = formats.read_mesh(path)
    expected_points = np.array([
        [4, 5, 6], [5, 5, 6], [4, 6, 6],
        [2, 0, 0], [3, 0, 0], [2, 1, 0],
    ], dtype=np.float64)
    assert np.allclose(points, expected_points, atol=1e-12)
    assert triangles.tolist() == [[0, 1, 2], [3, 4, 5]]


def test_new_vrml_reader_agrees_with_old_parser(tmp_path):
    path = tmp_path / 'single.wrl'
    path.write_text(
        '#VRML V2.0 utf8\n'
        'Shape { geometry IndexedFaceSet {\n'
        '  coord Coordinate { point [ 0 0 0, 1.5 0 0, 0 2.25 0, 0 0 3 ] }\n'
        '  coordIndex [ 0, 1, 2, -1, 0, 2, 3, -1 ] } }\n')
    old_points, old_triangles = ml.parse_surface(path)
    new_points, new_triangles = formats.read_mesh(path)
    assert np.array_equal(old_points, new_points)
    assert np.array_equal(old_triangles, new_triangles)


def test_licorice_matches_old_parser_and_skips_malformed_blocks(tmp_path):
    good = tmp_path / 'sticks.wrl'
    good.write_text(
        'Transform { translation 1 2 3 rotation 0 0 1 1.57 '
        'children [ Shape { geometry Cylinder { radius 0.2 height 1.5 } } ] }\n'
        'Transform { translation 4 5 6 '
        'children [ Shape { geometry Sphere { radius 0.5 } } ] }\n')
    expected = ml.parse_licorice(good)
    actual = formats.read_licorice(good)
    assert len(actual) == len(expected) == 2
    for got, want in zip(actual, expected):
        assert got.keys() == want.keys()
        assert got['type'] == want['type']
        assert np.allclose(got['c'], want['c'])
        assert got['r'] == want['r']
        assert np.allclose(got['color'], want['color'])
        if 'axis' in want:
            assert np.allclose(got['axis'], want['axis'])
            assert got['h'] == want['h']

    tolerant = tmp_path / 'tolerant.wrl'
    tolerant.write_text(good.read_text() + (
        'Transform { bogus }\n'
        'Transform { translation 7 8 9 children [ Shape { geometry Cylinder { height 1 } } ] }\n'))
    primitives = formats.read_licorice(tolerant)
    assert len(primitives) == 2


def test_sniff_format_by_extension(tmp_path):
    for suffix, expected in (('.wrl', 'wrl'), ('.STL', 'stl'), ('.obj', 'obj'), ('.ply', 'ply')):
        assert formats.sniff_format(tmp_path / ('mesh' + suffix)) == expected


def test_sniff_format_by_content(tmp_path):
    V = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0]], dtype=np.float64)
    F = np.array([[0, 1, 2]], dtype=np.int64)
    binary = tmp_path / 'binary'
    write_binary_stl(binary, V, F)
    ascii_file = tmp_path / 'ascii'
    write_ascii_stl(ascii_file, V, F)
    obj = tmp_path / 'obj'
    obj.write_text('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n')
    ply = tmp_path / 'ply'
    ply.write_text('ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\n'
                   'property float y\nproperty float z\nend_header\n0 0 0\n1 0 0\n0 1 0\n')
    wrl = tmp_path / 'wrl'
    wrl.write_text('#VRML V2.0 utf8\nShape { geometry IndexedFaceSet { coord '
                   'Coordinate { point [ 0 0 0, 1 0 0, 0 1 0 ] } coordIndex [ 0, 1, 2, -1 ] } }\n')
    assert formats.sniff_format(binary) == 'stl'
    assert formats.sniff_format(ascii_file) == 'stl'
    assert formats.sniff_format(obj) == 'obj'
    assert formats.sniff_format(ply) == 'ply'
    assert formats.sniff_format(wrl) == 'wrl'


def test_sniff_format_rejects_unknown_content(tmp_path):
    path = tmp_path / 'mystery.bin'
    path.write_bytes(b'\x00\x01\x02\x03' * 32)
    with pytest.raises(ValueError, match='cannot determine'):
        formats.sniff_format(path)


def test_read_mesh_missing_file_raises_value_error(tmp_path):
    with pytest.raises(ValueError, match='cannot read'):
        formats.read_mesh(tmp_path / 'missing.stl')


def test_default_units():
    assert formats.DEFAULT_UNITS == {
        'wrl': 'angstrom', 'ply': 'angstrom', 'stl': 'mm', 'obj': 'mm'}

"""Mesh and primitive readers for the assembly gauge.

Every mesh reader returns float64 points (N, 3) and int64 triangles (M, 3) in
the file's own units (see DEFAULT_UNITS).  Vertices are not welded here:
duplicated vertices are expected and preserved.

Supported formats: VRML2 (.wrl), STL (binary and ASCII), Wavefront OBJ and PLY
(ASCII and binary little endian).
"""
from __future__ import annotations

import math
import re
import struct
from pathlib import Path

import numpy as np

DEFAULT_UNITS = {'wrl': 'angstrom', 'ply': 'angstrom', 'stl': 'mm', 'obj': 'mm'}

_EXTENSIONS = {'.wrl': 'wrl', '.stl': 'stl', '.obj': 'obj', '.ply': 'ply'}


# ---------------------------------------------------------------------------
# helpers


def _read_bytes(path) -> bytes:
    try:
        with open(path, 'rb') as fh:
            return fh.read()
    except OSError as exc:
        reason = exc.strerror or str(exc)
        raise ValueError(f'cannot read {path!s}: {reason}') from exc


def _read_text(path) -> str:
    return _read_bytes(path).decode('utf-8', errors='replace')


def _looks_like_obj(head: bytes) -> bool:
    has_v = has_f = False
    for line in head.splitlines():
        line = line.strip()
        if line.startswith(b'v ') or line.startswith(b'v\t'):
            has_v = True
        elif line.startswith(b'f ') or line.startswith(b'f\t'):
            has_f = True
        if has_v and has_f:
            return True
    return False


def sniff_format(path) -> str:
    """Return 'wrl', 'stl', 'obj' or 'ply' for *path*.

    The file extension wins; when it is not one of the supported suffixes the
    first bytes are inspected instead.  Anything else raises ValueError.
    """
    suffix = Path(path).suffix.lower()
    if suffix in _EXTENSIONS:
        return _EXTENSIONS[suffix]

    data = _read_bytes(path)
    head = data[:4096]
    stripped = head.lstrip()
    if stripped.startswith(b'ply'):
        return 'ply'
    if stripped.startswith(b'#VRML') or b'IndexedFaceSet' in head or b'#VRML' in head[:64]:
        return 'wrl'
    if len(data) >= 84:
        count = struct.unpack_from('<I', data, 80)[0]
        if 84 + 50 * count <= len(data):
            return 'stl'
    low = head.lower()
    if stripped.lower().startswith(b'solid') and b'facet' in low:
        return 'stl'
    if _looks_like_obj(head):
        return 'obj'
    raise ValueError(
        f'cannot determine the mesh format of {path!s}: unknown extension and '
        f'unrecognised content; supported formats are .wrl, .stl, .obj and .ply')


# ---------------------------------------------------------------------------
# STL


def _read_stl(path) -> tuple[np.ndarray, np.ndarray]:
    data = _read_bytes(path)
    if len(data) >= 84:
        count = struct.unpack_from('<I', data, 80)[0]
        ascii_like = data[:5].lower() == b'solid' and b'facet' in data[:2048].lower()
        if not ascii_like and 84 + 50 * count <= len(data):
            return _read_stl_binary(data, count)
    return _read_stl_ascii(data, path)


def _read_stl_binary(data: bytes, count: int) -> tuple[np.ndarray, np.ndarray]:
    dtype = np.dtype([('normal', '<f4', (3,)), ('vertices', '<f4', (3, 3)), ('attr', '<u2')])
    records = np.frombuffer(data, dtype=dtype, count=count, offset=84)
    points = records['vertices'].reshape(-1, 3).astype(np.float64)
    tris = np.arange(3 * count, dtype=np.int64).reshape(count, 3)
    return points, tris


def _read_stl_ascii(data: bytes, path) -> tuple[np.ndarray, np.ndarray]:
    matches = re.findall(
        rb'vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)', data)
    if not matches:
        raise ValueError(f'{path!s}: STL file contains no triangles')
    points = np.array(matches, dtype=np.float64)
    count = len(points) // 3
    if count == 0:
        raise ValueError(f'{path!s}: STL file contains no triangles')
    points = points[:3 * count]
    return points, np.arange(3 * count, dtype=np.int64).reshape(count, 3)


# ---------------------------------------------------------------------------
# OBJ


def _read_obj(path) -> tuple[np.ndarray, np.ndarray]:
    points: list[list[float]] = []
    tris: list[tuple[int, int, int]] = []
    for number, raw in enumerate(_read_text(path).splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith('#'):
            continue
        parts = line.split()
        kind = parts[0]
        if kind == 'v':
            if len(parts) < 4:
                raise ValueError(f'{path!s}:{number}: vertex needs three coordinates')
            points.append([float(parts[1]), float(parts[2]), float(parts[3])])
        elif kind == 'f':
            if len(parts) < 4:
                raise ValueError(f'{path!s}:{number}: face needs at least three vertices')
            indices = []
            for token in parts[1:]:
                field = token.split('/', 1)[0]
                if not field:
                    raise ValueError(f'{path!s}:{number}: empty face index')
                value = int(field)
                if value > 0:
                    value -= 1
                elif value < 0:
                    value += len(points)
                else:
                    raise ValueError(f'{path!s}:{number}: face index 0 is invalid')
                if not 0 <= value < len(points):
                    raise ValueError(f'{path!s}:{number}: face index out of range')
                indices.append(value)
            for k in range(1, len(indices) - 1):
                tris.append((indices[0], indices[k], indices[k + 1]))
    if not points or not tris:
        raise ValueError(f'{path!s}: OBJ file contains no triangles')
    return np.array(points, dtype=np.float64), np.array(tris, dtype=np.int64)


# ---------------------------------------------------------------------------
# PLY

_PLY_TYPES = {
    'char': 'b', 'int8': 'b', 'uchar': 'B', 'uint8': 'B',
    'short': 'h', 'int16': 'h', 'ushort': 'H', 'uint16': 'H',
    'int': 'i', 'int32': 'i', 'uint': 'I', 'uint32': 'I',
    'float': 'f', 'float32': 'f', 'double': 'd', 'float64': 'd',
}


def _fan(indices):
    if len(indices) < 3:
        return
    first = indices[0]
    for k in range(1, len(indices) - 1):
        yield (first, indices[k], indices[k + 1])


def _ply_header(data: bytes, path):
    marker = data.find(b'end_header')
    if not data.startswith(b'ply') or marker < 0:
        raise ValueError(f'{path!s}: not a PLY file (missing ply header)')
    header = data[:marker].decode('ascii', errors='replace')
    newline = data.find(b'\n', marker)
    start = len(data) if newline < 0 else newline + 1
    fmt = None
    elements: list[dict] = []
    for raw in header.splitlines():
        line = raw.strip()
        if not line or line.startswith('comment') or line.startswith('obj_info'):
            continue
        parts = line.split()
        if parts[0] == 'format' and len(parts) >= 2:
            fmt = parts[1]
        elif parts[0] == 'element' and len(parts) >= 3:
            elements.append({'name': parts[1], 'count': int(parts[2]), 'props': []})
        elif parts[0] == 'property' and elements:
            if len(parts) >= 5 and parts[1] == 'list':
                elements[-1]['props'].append(
                    {'name': parts[4], 'list': parts[2], 'item': parts[3]})
            elif len(parts) >= 3:
                elements[-1]['props'].append({'name': parts[2], 'type': parts[1]})
    if fmt is None:
        raise ValueError(f'{path!s}: PLY header has no format line')
    for element in elements:
        for prop in element['props']:
            for key in ('type', 'list', 'item'):
                if key in prop and prop[key] not in _PLY_TYPES:
                    raise ValueError(f'{path!s}: unsupported PLY type {prop[key]!r}')
    return fmt, start, elements


def _read_ply(path) -> tuple[np.ndarray, np.ndarray]:
    data = _read_bytes(path)
    fmt, offset, elements = _ply_header(data, path)
    if fmt == 'ascii':
        return _read_ply_ascii(data[offset:], elements, path)
    if fmt == 'binary_little_endian':
        return _read_ply_binary(data, offset, elements, path)
    raise ValueError(f'{path!s}: unsupported PLY format {fmt!r}')


def _ply_collect(elements, rows):
    """Turn parsed element rows into (points, triangles)."""
    points: list[list[float]] = []
    tris: list[tuple[int, int, int]] = []
    for element, records in zip(elements, rows):
        if element['name'] == 'vertex':
            names = {prop['name'] for prop in element['props']}
            if not all(axis in names for axis in ('x', 'y', 'z')):
                raise ValueError('PLY vertex element needs x, y and z properties')
            for values in records:
                points.append([float(values['x']), float(values['y']), float(values['z'])])
        elif element['name'] == 'face':
            props = [prop for prop in element['props'] if 'list' in prop]
            if not props:
                continue
            name = props[0]['name']
            for values in records:
                raw = values[name]
                indices = []
                for index in raw:
                    index = int(index)
                    if not 0 <= index < len(points):
                        raise ValueError('PLY face index out of range')
                    indices.append(index)
                tris.extend(_fan(indices))
    if not points or not tris:
        raise ValueError('PLY file contains no triangles')
    return np.array(points, dtype=np.float64), np.array(tris, dtype=np.int64)


def _read_ply_ascii(blob: bytes, elements, path) -> tuple[np.ndarray, np.ndarray]:
    tokens = blob.split()
    position = 0
    rows = []
    try:
        for element in elements:
            records = []
            for _ in range(element['count']):
                values = {}
                for prop in element['props']:
                    if 'list' in prop:
                        count = int(tokens[position])
                        position += 1
                        values[prop['name']] = tokens[position:position + count]
                        position += count
                    else:
                        values[prop['name']] = tokens[position]
                        position += 1
                records.append(values)
            rows.append(records)
    except IndexError as exc:
        raise ValueError(f'{path!s}: truncated PLY data') from exc
    return _ply_collect(elements, rows)


def _read_ply_binary(data: bytes, offset: int, elements, path) -> tuple[np.ndarray, np.ndarray]:
    position = offset
    rows = []
    for element in elements:
        props = element['props']
        if all('list' not in prop for prop in props):
            dtype = np.dtype([(prop['name'], '<' + _PLY_TYPES[prop['type']]) for prop in props])
            needed = dtype.itemsize * element['count']
            if position + needed > len(data):
                raise ValueError(f'{path!s}: truncated PLY data')
            block = np.frombuffer(data, dtype=dtype, count=element['count'], offset=position)
            position += needed
            rows.append([{prop['name']: block[prop['name']][i] for prop in props}
                         for i in range(element['count'])])
            continue
        records = []
        for _ in range(element['count']):
            values = {}
            for prop in props:
                if 'list' in prop:
                    code = '<' + _PLY_TYPES[prop['list']]
                    if position + struct.calcsize(code) > len(data):
                        raise ValueError(f'{path!s}: truncated PLY data')
                    count = struct.unpack_from(code, data, position)[0]
                    position += struct.calcsize(code)
                    code = '<' + _PLY_TYPES[prop['item']] * int(count)
                    needed = struct.calcsize(code)
                    if position + needed > len(data):
                        raise ValueError(f'{path!s}: truncated PLY data')
                    values[prop['name']] = struct.unpack_from(code, data, position)
                    position += needed
                else:
                    code = '<' + _PLY_TYPES[prop['type']]
                    if position + struct.calcsize(code) > len(data):
                        raise ValueError(f'{path!s}: truncated PLY data')
                    values[prop['name']] = struct.unpack_from(code, data, position)[0]
                    position += struct.calcsize(code)
            records.append(values)
        rows.append(records)
    return _ply_collect(elements, rows)


# ---------------------------------------------------------------------------
# VRML2


class _VrmlError(ValueError):
    pass


def _tokenize_vrml(text: str) -> list[str]:
    tokens: list[str] = []
    i, n = 0, len(text)
    while i < n:
        char = text[i]
        if char in ' \t\r\n,':
            i += 1
            continue
        if char == '#':
            end = text.find('\n', i)
            i = n if end < 0 else end + 1
            continue
        if char in '{}[]':
            tokens.append(char)
            i += 1
            continue
        if char == '"':
            end = text.find('"', i + 1)
            if end < 0:
                raise _VrmlError('unterminated string')
            tokens.append(text[i:end + 1])
            i = end + 1
            continue
        end = i
        while end < n and text[end] not in ' \t\r\n,{}[]"#':
            end += 1
        tokens.append(text[i:end])
        i = end
    return tokens


def _rotation_matrix(axis, angle: float) -> np.ndarray:
    axis = np.asarray(axis, dtype=np.float64)
    length = float(np.linalg.norm(axis))
    if length < 1e-12:
        return np.eye(3)
    x, y, z = axis / length
    c, s = math.cos(angle), math.sin(angle)
    return np.array([
        [c + x * x * (1 - c), x * y * (1 - c) - z * s, x * z * (1 - c) + y * s],
        [y * x * (1 - c) + z * s, c + y * y * (1 - c), y * z * (1 - c) - x * s],
        [z * x * (1 - c) - y * s, z * y * (1 - c) + x * s, c + z * z * (1 - c)],
    ], dtype=np.float64)


def _transform_matrix(translation, axis, angle, scale, center) -> np.ndarray:
    translation = np.asarray(translation, dtype=np.float64)
    scale = np.asarray(scale, dtype=np.float64)
    center = np.asarray(center, dtype=np.float64)
    rotation = _rotation_matrix(axis, angle)
    matrix = np.eye(4)
    matrix[:3, :3] = rotation * scale[None, :]
    matrix[:3, 3] = translation + center - rotation @ (scale * center)
    return matrix


class _VrmlParser:
    def __init__(self, text: str, source: str):
        self.tokens = _tokenize_vrml(text)
        self.index = 0
        self.source = source
        self.meshes: list[tuple[np.ndarray, np.ndarray]] = []
        self.matrix = np.eye(4)

    # -- token helpers --------------------------------------------------
    def _peek(self, ahead: int = 0):
        position = self.index + ahead
        return self.tokens[position] if position < len(self.tokens) else None

    def _next(self) -> str:
        token = self._peek()
        if token is None:
            raise _VrmlError(f'{self.source}: unexpected end of file')
        self.index += 1
        return token

    def _expect(self, wanted: str) -> str:
        token = self._next()
        if token != wanted:
            raise _VrmlError(f'{self.source}: expected {wanted!r}, found {token!r}')
        return token

    @staticmethod
    def _is_number(token) -> bool:
        if token is None:
            return False
        try:
            float(token)
        except (TypeError, ValueError):
            return False
        return True

    def _read_vector(self, count: int) -> np.ndarray:
        values: list[float] = []
        while len(values) < count:
            token = self._peek()
            if token == ',':
                self.index += 1
                continue
            if token is None or not self._is_number(token):
                raise _VrmlError(f'{self.source}: expected {count} numbers, found {token!r}')
            values.append(float(self._next()))
        return np.array(values)

    def _read_list(self, converter, kind: str) -> list:
        self._expect('[')
        values = []
        while True:
            token = self._peek()
            if token is None:
                raise _VrmlError(f'{self.source}: unterminated {kind} list')
            if token == ']':
                self.index += 1
                return values
            if token == ',':
                self.index += 1
                continue
            if not self._is_number(token):
                raise _VrmlError(f'{self.source}: unexpected token {token!r} in {kind} list')
            values.append(converter(float(self._next())))

    # -- generic skipping / walking -------------------------------------
    def _skip_braced(self):
        depth = 1
        while depth:
            token = self._next()
            if token == '{':
                depth += 1
            elif token == '}':
                depth -= 1

    def _walk_list(self, parse_nodes: bool = True):
        depth = 1
        while depth:
            token = self._peek()
            if token is None:
                raise _VrmlError(f'{self.source}: unterminated list')
            if token == '[':
                depth += 1
                self.index += 1
            elif token == ']':
                depth -= 1
                self.index += 1
            elif token == ',':
                self.index += 1
            elif token == '{':
                self.index += 1
                self._skip_braced()
            elif token in ('DEF', 'USE'):
                if parse_nodes:
                    self._parse_node_or_def()
                else:
                    self._skip_value_balanced()
            elif self._peek(1) == '{':
                if parse_nodes:
                    self._parse_node(self._next())
                else:
                    self._next()
                    self._expect('{')
                    self._skip_braced()
            else:
                self.index += 1

    def _skip_value_balanced(self):
        token = self._peek()
        if token is None:
            raise _VrmlError(f'{self.source}: unexpected end of file')
        if token == '[':
            self.index += 1
            self._walk_list(parse_nodes=False)
        elif token in ('DEF', 'USE'):
            self._next()
            self._next()
            if token == 'DEF':
                self._skip_value_balanced()
        elif self._peek(1) == '{':
            self._next()
            self._expect('{')
            self._skip_braced()
        else:
            self.index += 1

    def _skip_value(self):
        token = self._peek()
        if token is None:
            raise _VrmlError(f'{self.source}: unexpected end of file')
        if token == '[':
            self.index += 1
            self._walk_list()
            return
        if token == '{':
            self.index += 1
            self._skip_braced()
            return
        if self._is_number(token):
            while self._is_number(self._peek()):
                self.index += 1
                if self._peek() == ',':
                    self.index += 1
            return
        if token == 'USE':
            self.index += 1
            self._next()
            return
        self._parse_node_or_def()

    def _skip_fields(self):
        while True:
            token = self._peek()
            if token is None:
                raise _VrmlError(f'{self.source}: unterminated node')
            if token == '}':
                self.index += 1
                return
            if token in '[]':
                self.index += 1
                continue
            self._next()
            self._skip_value()

    # -- node parsing ---------------------------------------------------
    def parse_document(self):
        while self._peek() is not None:
            token = self._peek()
            if token == 'ROUTE':
                self.index += 1
                for _ in range(3):
                    self._next()
            elif token in ('PROTO', 'EXTERNPROTO'):
                self.index += 1
                while self._peek() not in (None, '}'):
                    self.index += 1
                if self._peek() == '}':
                    self.index += 1
            else:
                self._parse_node_or_def()
        return self.meshes

    def _parse_node_or_def(self):
        token = self._next()
        while token == 'DEF':
            self._next()
            token = self._next()
        if token == 'USE':
            self._next()
            return None
        if self._peek() != '{':
            return None
        return self._parse_node(token)

    def _parse_node(self, name: str):
        self._expect('{')
        if name == 'Transform':
            return self._parse_transform()
        if name == 'IndexedFaceSet':
            return self._parse_indexed_face_set()
        if name == 'Coordinate':
            return self._parse_coordinate()
        self._skip_fields()
        return None

    def _parse_coordinate(self):
        points = None
        while True:
            token = self._peek()
            if token is None:
                raise _VrmlError(f'{self.source}: unterminated Coordinate')
            if token == '}':
                self.index += 1
                break
            if token in '[]':
                self.index += 1
                continue
            field = self._next()
            if field == 'point':
                points = np.array(self._read_list(float, 'point'), dtype=np.float64)
            else:
                self._skip_value()
        if points is None:
            return None
        if points.size % 3:
            raise _VrmlError(f'{self.source}: point list length is not a multiple of 3')
        return points.reshape(-1, 3)

    def _parse_indexed_face_set(self):
        points = None
        indices = None
        while True:
            token = self._peek()
            if token is None:
                raise _VrmlError(f'{self.source}: unterminated IndexedFaceSet')
            if token == '}':
                self.index += 1
                break
            if token in '[]':
                self.index += 1
                continue
            field = self._next()
            if field == 'coord':
                value = self._parse_node_or_def()
                if isinstance(value, np.ndarray):
                    points = value
            elif field == 'coordIndex':
                indices = self._read_list(int, 'coordIndex')
            else:
                self._skip_value()
        if points is None or indices is None or not len(points):
            return None
        polygons: list[list[int]] = []
        current: list[int] = []
        for value in indices:
            if value == -1:
                if len(current) >= 3:
                    polygons.append(current)
                current = []
                continue
            if not 0 <= value < len(points):
                raise _VrmlError(f'{self.source}: coordIndex {value} out of range')
            current.append(value)
        if len(current) >= 3:
            polygons.append(current)
        tris = []
        for polygon in polygons:
            for k in range(1, len(polygon) - 1):
                tris.append((polygon[0], polygon[k], polygon[k + 1]))
        if not tris:
            return None
        local = np.array(tris, dtype=np.int64)
        world = points @ self.matrix[:3, :3].T + self.matrix[:3, 3]
        self.meshes.append((world, local))
        return None

    def _parse_children(self):
        token = self._peek()
        if token == '[':
            self.index += 1
            while True:
                token = self._peek()
                if token is None:
                    raise _VrmlError(f'{self.source}: unterminated children list')
                if token == ']':
                    self.index += 1
                    return
                if token == ',':
                    self.index += 1
                    continue
                self._parse_node_or_def()
        else:
            self._parse_node_or_def()

    def _parse_transform(self):
        translation = np.zeros(3)
        axis = np.array([0.0, 1.0, 0.0])
        angle = 0.0
        scale = np.ones(3)
        center = np.zeros(3)
        child_ranges: list[tuple[int, int]] = []
        while True:
            token = self._peek()
            if token is None:
                raise _VrmlError(f'{self.source}: unterminated Transform')
            if token == '}':
                self.index += 1
                break
            if token in '[]':
                self.index += 1
                continue
            field = self._next()
            if field == 'translation':
                translation = self._read_vector(3)
            elif field == 'rotation':
                rotation = self._read_vector(4)
                axis, angle = rotation[:3], float(rotation[3])
            elif field == 'scale':
                scale = self._read_vector(3)
            elif field == 'center':
                center = self._read_vector(3)
            elif field == 'children':
                start = self.index
                self._skip_value_balanced()
                child_ranges.append((start, self.index))
            else:
                self._skip_value()
        parent = self.matrix
        self.matrix = parent @ _transform_matrix(translation, axis, angle, scale, center)
        end = self.index
        for start, stop in child_ranges:
            self.index = start
            self._parse_children()
            self.index = stop
        self.matrix = parent
        return None


def _read_wrl(path) -> tuple[np.ndarray, np.ndarray]:
    text = _read_text(path)
    try:
        meshes = _VrmlParser(text, str(path)).parse_document()
    except _VrmlError as exc:
        raise ValueError(str(exc)) from exc
    if not meshes:
        raise ValueError(f'{path!s}: VRML file contains no IndexedFaceSet geometry')
    points = np.concatenate([mesh[0] for mesh in meshes], axis=0)
    triangles = []
    offset = 0
    for mesh_points, mesh_tris in meshes:
        triangles.append(mesh_tris + offset)
        offset += len(mesh_points)
    return points, np.concatenate(triangles, axis=0)


# ---------------------------------------------------------------------------
# public API


def read_mesh(path) -> tuple[np.ndarray, np.ndarray]:
    """Read a receptor / ligand mesh -> (P (N,3) float64, T (M,3) int64)."""
    fmt = sniff_format(path)
    if fmt == 'wrl':
        points, tris = _read_wrl(path)
    elif fmt == 'stl':
        points, tris = _read_stl(path)
    elif fmt == 'obj':
        points, tris = _read_obj(path)
    else:
        points, tris = _read_ply(path)
    points = np.ascontiguousarray(points, dtype=np.float64).reshape(-1, 3)
    tris = np.ascontiguousarray(tris, dtype=np.int64).reshape(-1, 3)
    if len(points) == 0 or len(tris) == 0:
        raise ValueError(f'{path!s}: mesh contains no triangles')
    return points, tris


def _read_licorice_block(block: str) -> dict | None:
    match = re.search(r'translation\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)', block)
    if not match:
        return None
    center = np.array([float(match.group(k)) for k in (1, 2, 3)])
    match = re.search(r'rotation\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)', block)
    axis = np.array([float(match.group(k)) for k in (1, 2, 3)]) if match else np.array([0.0, 1.0, 0.0])
    angle = float(match.group(4)) if match else 0.0
    axis = axis / max(np.linalg.norm(axis), 1e-12)
    kind = 'sphere' if re.search(r'geometry\s+Sphere', block) else 'cylinder'
    match = re.search(r'radius\s+([-\d.eE+]+)', block)
    if not match:
        return None
    radius = float(match.group(1))
    match = re.search(r'height\s+([-\d.eE+]+)', block)
    height = float(match.group(1)) if match else 0.0
    match = re.search(r'diffuseColor\s+([-\d.eE+]+)\s+([-\d.eE+]+)\s+([-\d.eE+]+)', block)
    color = [float(match.group(k)) for k in (1, 2, 3)] if match else [0.8, 0.8, 0.8]
    y = np.array([0.0, 1.0, 0.0])
    direction = (y * np.cos(angle) + np.cross(axis, y) * np.sin(angle)
                 + axis * np.dot(axis, y) * (1 - np.cos(angle)))
    prim = {'type': kind, 'c': center, 'r': radius, 'color': color}
    if kind == 'cylinder':
        prim['h'] = height
        prim['axis'] = direction / max(np.linalg.norm(direction), 1e-12)
    return prim


def read_licorice(path) -> list[dict]:
    """Read PyMOL licorice VRML (Transform + Cylinder / Sphere) primitives.

    Malformed blocks are skipped instead of raising.  The output matches the
    historical meshlib.parse_licorice: type, c, r, color plus h and axis for
    cylinders; coordinates are not transformed.
    """
    text = _read_text(path)
    primitives = []
    for block in text.split('Transform {')[1:]:
        try:
            primitive = _read_licorice_block(block)
        except (AttributeError, ValueError, FloatingPointError):
            continue
        if primitive is not None:
            primitives.append(primitive)
    return primitives

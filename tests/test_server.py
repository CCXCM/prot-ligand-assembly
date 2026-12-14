"""Tests for the local HTTP server and its prepare API."""
from __future__ import annotations

import inspect
import json
import re
import shutil
import threading
import urllib.error
import urllib.parse
import urllib.request
from contextlib import contextmanager
from pathlib import Path

import pytest

import asmfit
from asmfit.bundle import read_bundle
from asmfit.geometry.mesh import write_stl
from asmfit.server import (DEFAULT_HTML, _Handler, _blob_filename, create_server,
                           serve)
from conftest import icosphere

MARKER = '<script>window.__ASM_SERVER__ = true;</script>'
ID_PATTERN = re.compile(r'^[0-9a-f]{16}$')


@contextmanager
def run_server(html_path, log=None, **kwargs):
    server = create_server('127.0.0.1', 0, html=str(html_path),
                           log=log if log is not None else (lambda message: None),
                           **kwargs)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
        shutil.rmtree(server.state.temp_dir, ignore_errors=True)


@pytest.fixture(scope='module')
def html_file(tmp_path_factory):
    path = tmp_path_factory.mktemp('html') / 'viewer.html'
    path.write_text(
        '<!doctype html>\n<html><body><h1>asmfit viewer</h1>'
        '<p>original markup</p></body></html>\n', encoding='utf-8')
    return path


@pytest.fixture(scope='module')
def meshes(tmp_path_factory):
    directory = tmp_path_factory.mktemp('meshes')
    receptor_vertices, receptor_faces = icosphere(2.0, 1)
    ligand_vertices, ligand_faces = icosphere(0.8, 1, center=(0.5, 0.5, 0.0))
    receptor = directory / 'receptor.stl'
    ligand = directory / 'ligand.stl'
    write_stl(str(receptor), receptor_vertices, receptor_faces)
    write_stl(str(ligand), ligand_vertices, ligand_faces)
    return receptor, ligand


@pytest.fixture(scope='module')
def server(html_file):
    with run_server(html_file) as created:
        yield created


def call(server, method, path, body=None, headers=None, timeout=60):
    port = server.server_address[1]
    request = urllib.request.Request(
        f'http://127.0.0.1:{port}{path}', data=body, method=method,
        headers=headers or {})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, dict(response.headers), response.read()
    except urllib.error.HTTPError as exc:
        return exc.code, dict(exc.headers), exc.read()


def upload(server, path, name):
    query = urllib.parse.quote(name, safe='')
    status, headers, body = call(server, 'POST', f'/api/upload?name={query}',
                                 Path(path).read_bytes())
    assert headers['Content-Type'] == 'application/json; charset=utf-8'
    return status, json.loads(body)


def assert_part_summary(part, name):
    assert set(part) == {'name', 'nVerts', 'nTris', 'size'}
    assert part['name'] == name
    assert isinstance(part['nVerts'], int) and not isinstance(part['nVerts'], bool)
    assert isinstance(part['nTris'], int) and not isinstance(part['nTris'], bool)
    assert isinstance(part['size'], list) and len(part['size']) == 3
    assert all(isinstance(value, float) for value in part['size'])


def test_version_and_default_html_paths():
    assert asmfit.__version__ == '0.4.0'
    assert _Handler.server_version == f'asmfit/{asmfit.__version__}'
    assert DEFAULT_HTML == 'dist/assembly-viewer.html'
    assert inspect.signature(create_server).parameters['html'].default == DEFAULT_HTML
    assert inspect.signature(serve).parameters['html'].default == DEFAULT_HTML
    pyproject = (Path(__file__).resolve().parent.parent / 'pyproject.toml').read_text(
        encoding='utf-8')
    match = re.search(r'^version\s*=\s*"([^"]+)"', pyproject, re.MULTILINE)
    assert match is not None and match.group(1) == asmfit.__version__


def test_blob_filename_is_header_safe():
    assert _blob_filename('6W63') == 'model-data-6W63.blob'
    assert _blob_filename('DHFR / MTX') == 'model-data-DHFR_MTX.blob'
    assert _blob_filename('中文受体') == 'model-data.blob'
    assert _blob_filename('') == 'model-data.blob'
    assert _blob_filename(None) == 'model-data.blob'
    long = _blob_filename('x' * 400)
    assert len(long) <= 120 and long.startswith('model-data-x') and long.endswith('.blob')
    assert '\n' not in long and '"' not in long


def test_health(server):
    status, headers, body = call(server, 'GET', '/api/health')
    assert status == 200
    assert headers['Content-Type'] == 'application/json; charset=utf-8'
    assert json.loads(body) == {'ok': True}


def test_index_injects_server_flag_once(server):
    for _ in range(2):
        status, headers, body = call(server, 'GET', '/')
        text = body.decode('utf-8')
        assert status == 200
        assert headers['Content-Type'] == 'text/html; charset=utf-8'
        assert text.count(MARKER) == 1
        assert text.index(MARKER) < text.index('</body>')
        assert '<h1>asmfit viewer</h1>' in text
        assert '<p>original markup</p>' in text


def test_upload_keeps_plain_name_and_stores_sanitised(server, meshes):
    receptor_path, _ = meshes
    data = receptor_path.read_bytes()

    status, payload = upload(server, receptor_path, '中文 受体.stl')
    assert status == 200
    assert payload['name'] == '中文 受体.stl'
    assert payload['size'] == len(data)
    assert ID_PATTERN.fullmatch(payload['id'])
    stored = Path(server.state.temp_dir) / f"{payload['id']}_中文 受体.stl"
    assert stored.is_file()
    assert stored.read_bytes() == data

    status, payload = upload(server, receptor_path, '../../etc/passwd')
    assert status == 200
    assert payload['name'] == '../../etc/passwd'
    assert payload['size'] == len(data)
    assert ID_PATTERN.fullmatch(payload['id'])
    matches = [entry for entry in Path(server.state.temp_dir).iterdir()
               if entry.name.startswith(payload['id'] + '_')]
    assert len(matches) == 1
    assert matches[0].name == payload['id'] + '_passwd'
    assert matches[0].parent == Path(server.state.temp_dir)
    assert '/' not in matches[0].name and '..' not in matches[0].name


def test_prepare_returns_summary_and_blob(server, meshes, tmp_path):
    receptor_path, ligand_path = meshes
    receptor_status, receptor = upload(server, receptor_path, 'receptor.stl')
    ligand_status, ligand = upload(server, ligand_path, 'ligand.stl')
    assert receptor_status == ligand_status == 200
    legacy_licorice = tmp_path / 'sticks.wrl'
    legacy_licorice.write_text('legacy stick model, ignored by the server\n')
    _, licorice = upload(server, legacy_licorice, 'sticks.wrl')

    request = {
        'receptor': receptor['id'],
        'ligand': ligand['id'],
        'licorice': licorice['id'],
        'receptor_name': '6W63',
        'ligand_name': 'X77',
        'units': 'angstrom',
        'h': 1.0,
        'clearance': 0.2,
    }
    status, headers, body = call(server, 'POST', '/api/prepare',
                                 json.dumps(request).encode('utf-8'),
                                 {'Content-Type': 'application/json'})
    assert status == 200
    assert headers['Content-Type'] == 'application/json; charset=utf-8'
    payload = json.loads(body)
    assert payload['ok'] is True
    assert payload['blob'].startswith('/api/blob/')
    summary = payload['summary']
    assert set(summary) == {'receptor', 'ligand', 'alignment_found',
                            'min_clearance', 'split_presets', 'ligands'}
    assert_part_summary(summary['receptor'], '6W63')
    assert_part_summary(summary['ligand'], 'X77')
    assert len(summary['ligands']) == 1
    entry = summary['ligands'][0]
    assert set(entry) == {'name', 'role', 'nVerts', 'nTris', 'size',
                          'alignment_found', 'min_clearance'}
    assert entry['name'] == 'X77'
    assert entry['role'] == ''
    assert isinstance(entry['alignment_found'], bool)
    assert isinstance(entry['min_clearance'], float)
    assert summary['receptor']['nVerts'] == 42
    assert summary['receptor']['nTris'] == 80
    assert isinstance(summary['alignment_found'], bool)
    assert isinstance(summary['min_clearance'], float)
    assert not isinstance(summary['min_clearance'], bool)
    assert type(summary['split_presets']) is int
    assert summary['split_presets'] == 4
    assert 'licorice' not in summary
    assert all('licorice' not in item for item in summary['ligands'])

    status, headers, blob = call(server, 'GET', payload['blob'])
    assert status == 200
    assert headers['Content-Type'] == 'application/octet-stream'
    assert headers['Content-Disposition'] == 'attachment; filename="model-data-6W63.blob"'
    assert payload['filename'] == 'model-data-6W63.blob'
    assert payload['size'] == len(blob)
    bundle = read_bundle(blob)
    assert bundle.meta['model']['receptor']['name'] == '6W63'
    assert bundle.meta['model']['ligands'][0]['name'] == 'X77'
    assert bundle.meta['format'] == 'asm2'
    assert bundle.meta['version'] == 2
    assert 'licorice' not in bundle.meta
    assert 'ligand' not in bundle.meta


def test_prepare_with_ligands_array(server, meshes, tmp_path):
    receptor_path, ligand_path = meshes
    _, receptor = upload(server, receptor_path, 'receptor.stl')
    _, first = upload(server, ligand_path, 'first.stl')
    second_path = tmp_path / 'second.stl'
    second_vertices, second_faces = icosphere(0.7, 1, center=(0.2, 0.4, 0.1))
    write_stl(str(second_path), second_vertices, second_faces)
    _, second = upload(server, second_path, 'second.stl')
    legacy_licorice = tmp_path / 'sticks.wrl'
    legacy_licorice.write_text('legacy stick model, ignored by the server\n')
    _, licorice = upload(server, legacy_licorice, 'sticks.wrl')

    request = {
        'receptor': receptor['id'],
        'ligands': [
            {'file': first['id'], 'name': 'A', 'role': 'drug', 'licorice': None},
            {'file': second['id'], 'name': 'B', 'role': 'cofactor',
             'licorice': [licorice['id']]},
        ],
        'receptor_name': 'REC',
        'units': 'angstrom',
        'h': 1.0,
        'clearance': 0.2,
    }
    status, _, body = call(server, 'POST', '/api/prepare',
                           json.dumps(request).encode('utf-8'),
                           {'Content-Type': 'application/json'})
    assert status == 200
    payload = json.loads(body)
    assert payload['ok'] is True
    summary = payload['summary']
    assert [entry['name'] for entry in summary['ligands']] == ['A', 'B']
    assert [entry['role'] for entry in summary['ligands']] == ['drug', 'cofactor']
    assert summary['ligand']['name'] == 'A'
    assert payload['filename'] == 'model-data-REC.blob'
    assert 'licorice' not in summary
    assert all('licorice' not in item for item in summary['ligands'])
    for entry in summary['ligands']:
        assert isinstance(entry['nVerts'], int)
        assert isinstance(entry['nTris'], int)
        assert isinstance(entry['size'], list) and len(entry['size']) == 3
        assert isinstance(entry['alignment_found'], bool)
        assert isinstance(entry['min_clearance'], float)

    status, headers, blob = call(server, 'GET', payload['blob'])
    assert status == 200
    assert headers['Content-Type'] == 'application/octet-stream'
    meta = read_bundle(blob).meta
    assert meta['format'] == 'asm2'
    ligands = meta['model']['ligands']
    assert [entry['name'] for entry in ligands] == ['A', 'B']
    assert [entry['role'] for entry in ligands] == ['drug', 'cofactor']
    assert ligands[0]['name'] == 'A'
    assert 'licorice' not in meta
    assert 'ligand' not in meta
    assert all('licorice' not in entry for entry in ligands)


def test_prepare_unknown_upload_id_is_ok_false(server, meshes):
    receptor_path, ligand_path = meshes
    _, receptor = upload(server, receptor_path, 'receptor.stl')
    _, ligand = upload(server, ligand_path, 'ligand.stl')
    request = {'receptor': receptor['id'], 'ligand': '0' * 16,
               'units': 'angstrom', 'h': 1.0}
    status, _, body = call(server, 'POST', '/api/prepare',
                           json.dumps(request).encode('utf-8'),
                           {'Content-Type': 'application/json'})
    assert status == 200
    payload = json.loads(body)
    assert payload['ok'] is False
    assert isinstance(payload['error'], str) and payload['error']
    assert 'blob' not in payload

    request = {'receptor': receptor['id'],
               'ligands': [{'file': ligand['id']},
                           {'file': '0' * 16}]}
    status, _, body = call(server, 'POST', '/api/prepare',
                           json.dumps(request).encode('utf-8'),
                           {'Content-Type': 'application/json'})
    assert status == 200
    payload = json.loads(body)
    assert payload['ok'] is False
    assert 'blob' not in payload

    # A malformed id is treated as not uploaded, still HTTP 200 ok=false.
    request = {'receptor': 'not-an-id', 'ligand': ligand['id']}
    status, _, body = call(server, 'POST', '/api/prepare',
                           json.dumps(request).encode('utf-8'),
                           {'Content-Type': 'application/json'})
    assert status == 200
    assert json.loads(body)['ok'] is False


def test_prepare_failure_reports_error_without_blob(server, meshes, tmp_path):
    receptor_path, _ = meshes
    _, receptor = upload(server, receptor_path, 'receptor.stl')
    broken = tmp_path / 'broken.stl'
    broken.write_text('this is definitely not an STL mesh', encoding='utf-8')
    status, broken_upload = upload(server, broken, 'broken.stl')
    assert status == 200

    request = {'receptor': receptor['id'], 'ligand': broken_upload['id'],
               'units': 'angstrom', 'h': 1.0}
    status, _, body = call(server, 'POST', '/api/prepare',
                           json.dumps(request).encode('utf-8'),
                           {'Content-Type': 'application/json'})
    assert status == 200
    payload = json.loads(body)
    assert payload['ok'] is False
    assert isinstance(payload['error'], str) and payload['error'].strip()
    assert 'blob' not in payload


def test_upload_too_large(html_file, meshes):
    _, ligand_path = meshes
    body = b'x' * 64
    with run_server(html_file, max_upload=16) as server:
        status, headers, response = call(
            server, 'POST', '/api/upload?name=big.stl', body)
        assert status == 413
        assert headers['Content-Type'] == 'application/json; charset=utf-8'
        payload = json.loads(response)
        assert payload['ok'] is False
        assert isinstance(payload['error'], str) and payload['error']
        assert not any(entry.name.endswith('big.stl')
                       for entry in Path(server.state.temp_dir).iterdir())


def test_unknown_path_and_wrong_method(server):
    for method, path in (('GET', '/unknown'), ('POST', '/unknown'), ('GET', '/api/nope')):
        status, headers, body = call(server, method, path)
        assert status == 404
        assert headers['Content-Type'] == 'application/json; charset=utf-8'
        assert json.loads(body)['ok'] is False

    for method, path in (('GET', '/api/upload'), ('GET', '/api/prepare'),
                         ('POST', '/api/health'), ('PUT', '/'),
                         ('PROPFIND', '/api/health'),
                         ('DELETE', '/api/blob/' + 'a' * 16)):
        status, headers, body = call(server, method, path)
        assert status == 405
        assert headers['Content-Type'] == 'application/json; charset=utf-8'
        assert json.loads(body)['ok'] is False

    status, _, body = call(server, 'PROPFIND', '/unknown')
    assert status == 404
    assert json.loads(body)['ok'] is False


def test_unknown_and_malformed_blob_id(server):
    for blob_id in ('a' * 16, 'not-a-valid-id', 'ABCDEF0123456789'):
        status, headers, body = call(server, 'GET', '/api/blob/' + blob_id)
        assert status == 404
        assert headers['Content-Type'] == 'application/json; charset=utf-8'
        assert json.loads(body)['ok'] is False


def test_missing_html_returns_503(html_file):
    missing = html_file.parent / 'does-not-exist.html'
    with run_server(missing) as server:
        status, headers, body = call(server, 'GET', '/')
        assert status == 503
        assert headers['Content-Type'] == 'application/json; charset=utf-8'
        payload = json.loads(body)
        assert payload['ok'] is False
        assert 'npm run build' in payload['error']
        assert str(missing) in payload['error']


def test_one_log_line_per_request(html_file, meshes):
    receptor_path, _ = meshes
    lines = []
    with run_server(html_file, log=lines.append) as server:
        call(server, 'GET', '/api/health')
        assert len(lines) == 1 and '200' in lines[0]
        call(server, 'GET', '/missing')
        assert len(lines) == 2 and '404' in lines[1]
        upload(server, receptor_path, 'receptor.stl')
        assert len(lines) == 3 and '200' in lines[2]
        call(server, 'GET', '/api/prepare')
        assert len(lines) == 4 and '405' in lines[3]

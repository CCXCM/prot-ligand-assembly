"""Local HTTP server for the assembly viewer and the prepare API.

Standard-library HTTP server (http.server) used by `python -m asmfit serve`.
It serves the built single-file viewer with window.__ASM_SERVER__ injected,
accepts receptor / ligand uploads, runs asmfit.pipeline.prepare.prepare and
returns the resulting ASM2 bundle.  Legacy licorice fields are accepted and ignored.

Uploads are capped at 256 MB, stored under a private temporary directory and
removed when the server exits (explicitly and via atexit).
"""
from __future__ import annotations

import atexit
import json
import os
import re
import secrets
import shutil
import tempfile
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import __version__
from .bundle import read_bundle
from .pipeline.prepare import prepare

DEFAULT_HTML = 'dist/assembly-viewer.html'
MAX_UPLOAD = 256 * 1024 * 1024
MAX_JSON_BODY = 1024 * 1024
ID_PATTERN = re.compile(r'^[0-9a-f]{16}$')
INJECT_SCRIPT = b'<script>window.__ASM_SERVER__ = true;</script>'
_BODY_CLOSE = re.compile(rb'</body\s*>', re.IGNORECASE)
_SAFE_NAME_MAX = 120


class _HttpError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def _safe_upload_name(name: str) -> str:
    """Basename only, no path separators or '..', at most 120 characters."""
    base = str(name).replace(chr(92), '/').rsplit('/', 1)[-1]
    base = ''.join(ch for ch in base
                   if ord(ch) >= 32 and ch not in ('/', chr(92)))
    base = base.replace('..', '_').strip()
    if not base or base in ('.', '..'):
        base = 'upload'
    if len(base) > _SAFE_NAME_MAX:
        stem, extension = os.path.splitext(base)
        extension = extension[:20]
        base = stem[:_SAFE_NAME_MAX - len(extension)] + extension
    return base


def _default_part_name(record: dict) -> str | None:
    stem = os.path.splitext(_safe_upload_name(record['name']))[0]
    return stem or None


def _blob_filename(receptor_name: str) -> str:
    """Suggested download name for a prepared bundle.

    The receptor name is part of the name when it is plain ASCII (DHFR -> model-data-DHFR.blob);
    anything else falls back to model-data.blob.  The result is safe to put in a header verbatim.
    """
    stem = re.sub(r'[^A-Za-z0-9._-]+', '_', str(receptor_name or '')).strip('._-')
    prefix, suffix = 'model-data-', '.blob'
    stem = stem[:_SAFE_NAME_MAX - len(prefix) - len(suffix)].rstrip('._-')
    return f'{prefix}{stem}{suffix}' if stem else 'model-data' + suffix


def _geometry_of(part: dict) -> dict:
    geometry = part.get('geometry')
    return geometry if isinstance(geometry, dict) else part


def _part_summary(part: dict) -> dict:
    geometry = _geometry_of(part)
    return {
        'name': str(part.get('name', '')),
        'nVerts': int(geometry['nVerts']),
        'nTris': int(geometry['nTris']),
        'size': [float(value) for value in geometry['size']],
    }


def _ligand_summary(part: dict, alignment: dict, fit: dict, role: str) -> dict:
    geometry = _geometry_of(part)
    return {
        'name': str(part.get('name', '')),
        'role': str(role or ''),
        'nVerts': int(geometry['nVerts']),
        'nTris': int(geometry['nTris']),
        'size': [float(value) for value in geometry['size']],
        'alignment_found': bool((alignment or {}).get('found')),
        'min_clearance': float((fit or {})['ligand_min_clearance']),
    }


def _summary(meta: dict, roles=None) -> dict:
    model = meta.get('model') or {}
    analysis = meta.get('analysis') or {}
    parts = model.get('ligands') or []
    alignments = analysis.get('alignments') or []
    fits = analysis.get('fits') or []
    entries = []
    for index, part in enumerate(parts):
        role = part.get('role') or ''
        if not role and roles and index < len(roles):
            role = roles[index] or ''
        alignment = alignments[index] if index < len(alignments) else {}
        fit = fits[index] if index < len(fits) else {}
        entries.append({'part': part, 'alignment': alignment,
                        'fit': fit, 'role': role})
    if not entries:
        raise ValueError('bundle metadata has no ligands')
    ligands = [_ligand_summary(entry['part'], entry['alignment'], entry['fit'],
                               entry['role']) for entry in entries]
    first = entries[0]
    return {
        'receptor': _part_summary(model.get('receptor') or {}),
        'ligand': _part_summary(first['part']),
        'alignment_found': bool((first['alignment'] or {}).get('found')),
        'min_clearance': float((first['fit'] or {})['ligand_min_clearance']),
        'split_presets': int(len(analysis.get('split_presets') or [])),
        'ligands': ligands,
    }


class _State:
    def __init__(self, html, log, max_upload):
        self.html = str(html)
        self.log = log
        self.max_upload = int(max_upload)
        self.temp_dir = tempfile.mkdtemp(prefix='asmfit-')
        self.lock = threading.Lock()
        self.uploads: dict[str, dict] = {}
        self.blobs: dict[str, bytes] = {}
        self.blob_names: dict[str, str] = {}


def _cleanup_temp(directory: str) -> None:
    shutil.rmtree(directory, ignore_errors=True)


class _Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, handler, state: _State):
        self.state = state
        super().__init__(address, handler)


class _Handler(BaseHTTPRequestHandler):
    server_version = f'asmfit/{__version__}'
    sys_version = ''
    protocol_version = 'HTTP/1.0'

    # -- plumbing -------------------------------------------------------
    def log_message(self, fmt, *args):
        # Request logging goes through the configured log callable exactly once.
        pass

    def do_GET(self):
        self._handle('GET')

    def do_POST(self):
        self._handle('POST')

    def do_HEAD(self):
        self._handle('HEAD')

    def do_PUT(self):
        self._handle('PUT')

    def do_PATCH(self):
        self._handle('PATCH')

    def do_DELETE(self):
        self._handle('DELETE')

    def do_OPTIONS(self):
        self._handle('OPTIONS')

    def do_TRACE(self):
        self._handle('TRACE')

    def do_CONNECT(self):
        self._handle('CONNECT')

    def __getattr__(self, name):
        # Route any other HTTP method through the same dispatcher so unknown
        # methods answer 405 JSON (known path) or 404 JSON (unknown path).
        if name.startswith('do_'):
            method = name[3:]
            return lambda: self._handle(method)
        raise AttributeError(name)

    def _handle(self, method: str) -> None:
        self._logged = False
        try:
            path, query = self._split_path()
            if method == 'GET':
                self._handle_get(path)
            elif method == 'POST':
                self._handle_post(path, query)
            elif self._is_known_path(path):
                self._send_json(405, {'ok': False, 'error': 'method not allowed'})
            else:
                self._not_found()
        except _HttpError as exc:
            self._send_json(exc.status, {'ok': False, 'error': exc.message})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as exc:
            try:
                self._send_json(500, {'ok': False, 'error': f'internal error: {exc}'})
            except (BrokenPipeError, ConnectionResetError):
                pass

    def _split_path(self):
        parts = urllib.parse.urlsplit(self.path)
        return parts.path, urllib.parse.parse_qs(parts.query, keep_blank_values=True)

    @staticmethod
    def _is_known_path(path: str) -> bool:
        return (path in ('/', '/api/health', '/api/upload', '/api/prepare')
                or path.startswith('/api/blob/'))

    def _not_found(self) -> None:
        self._send_json(404, {'ok': False, 'error': 'not found'})

    # -- responses ------------------------------------------------------
    def _log_request(self, status: int) -> None:
        if getattr(self, '_logged', False):
            return
        self._logged = True
        try:
            self.server.state.log(f'{self.command} {self.path} -> {status}')
        except Exception:
            pass

    def _send(self, status: int, body: bytes, content_type: str,
              extra_headers: dict | None = None) -> None:
        self._log_request(status)
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        for key, value in (extra_headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != 'HEAD' and body:
            self.wfile.write(body)

    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self._send(status, body, 'application/json; charset=utf-8')

    def _read_body(self, limit: int, label: str = 'request body') -> bytes:
        raw_length = self.headers.get('Content-Length')
        if raw_length is None:
            raise _HttpError(411, 'Content-Length required')
        try:
            length = int(raw_length)
        except (TypeError, ValueError):
            raise _HttpError(400, 'invalid Content-Length') from None
        if length < 0:
            raise _HttpError(400, 'invalid Content-Length')
        if length > limit:
            raise _HttpError(413, f'{label} too large (limit {limit} bytes)')
        data = self.rfile.read(length)
        if len(data) != length:
            raise _HttpError(400, 'truncated request body')
        return data

    # -- GET ------------------------------------------------------------
    def _handle_get(self, path: str) -> None:
        if path == '/':
            self._serve_html()
        elif path == '/api/health':
            self._send_json(200, {'ok': True})
        elif path.startswith('/api/blob/'):
            self._serve_blob(path[len('/api/blob/'):])
        elif self._is_known_path(path):
            self._send_json(405, {'ok': False, 'error': 'method not allowed'})
        else:
            self._not_found()

    def _serve_html(self) -> None:
        state = self.server.state
        try:
            with open(state.html, 'rb') as handle:
                html = handle.read()
        except OSError:
            self._send_json(503, {
                'ok': False,
                'error': (f'{state.html} not found; run "npm run build" '
                          'to build the viewer first'),
            })
            return
        if INJECT_SCRIPT not in html:
            match = _BODY_CLOSE.search(html)
            if match is None:
                html = html + INJECT_SCRIPT
            else:
                html = html[:match.start()] + INJECT_SCRIPT + html[match.start():]
        self._send(200, html, 'text/html; charset=utf-8')

    def _serve_blob(self, raw_id: str) -> None:
        blob_id = urllib.parse.unquote(raw_id)
        if not ID_PATTERN.fullmatch(blob_id):
            self._not_found()
            return
        state = self.server.state
        with state.lock:
            data = state.blobs.get(blob_id)
            name = state.blob_names.get(blob_id, 'model-data.blob')
        if data is None:
            self._send_json(404, {'ok': False, 'error': 'unknown blob'})
            return
        # The viewer fetches the same URL to load the model; the attachment name only matters when a
        # browser saves it.
        self._send(200, data, 'application/octet-stream',
                   {'Content-Disposition': f'attachment; filename="{name}"'})

    # -- POST -----------------------------------------------------------
    def _handle_post(self, path: str, query: dict) -> None:
        if path == '/api/upload':
            self._handle_upload(query)
        elif path == '/api/prepare':
            self._handle_prepare()
        elif self._is_known_path(path):
            self._send_json(405, {'ok': False, 'error': 'method not allowed'})
        else:
            self._not_found()

    def _handle_upload(self, query: dict) -> None:
        names = query.get('name') or []
        name = names[0] if names else ''
        if not name or not name.strip():
            self._send_json(400, {'ok': False, 'error': 'missing upload name'})
            return
        state = self.server.state
        data = self._read_body(state.max_upload, 'upload')
        upload_id = secrets.token_hex(8)
        stored_path = os.path.join(state.temp_dir, f'{upload_id}_{_safe_upload_name(name)}')
        try:
            with open(stored_path, 'wb') as handle:
                handle.write(data)
        except OSError as exc:
            self._send_json(500, {'ok': False, 'error': f'cannot store upload: {exc}'})
            return
        with state.lock:
            state.uploads[upload_id] = {
                'name': name, 'size': len(data), 'path': stored_path}
        self._send_json(200, {'id': upload_id, 'name': name, 'size': len(data)})

    def _handle_prepare(self) -> None:
        state = self.server.state
        try:
            raw = self._read_body(MAX_JSON_BODY, 'prepare request')
        except _HttpError as exc:
            self._send_json(200, {'ok': False, 'error': exc.message})
            return
        try:
            payload = json.loads(raw.decode('utf-8'))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            self._send_json(200, {'ok': False, 'error': f'invalid JSON body: {exc}'})
            return
        if not isinstance(payload, dict):
            self._send_json(200, {'ok': False, 'error': 'request body must be a JSON object'})
            return

        def fail(message: str) -> None:
            self._send_json(200, {'ok': False, 'error': message})

        receptor_id = payload.get('receptor')
        if not isinstance(receptor_id, str) or not ID_PATTERN.fullmatch(receptor_id):
            fail('invalid or missing receptor upload id')
            return

        specs = payload.get('ligands')
        if specs is not None and not isinstance(specs, list):
            fail('ligands must be a list')
            return
        requests = []
        if specs:
            for index, spec in enumerate(specs):
                if not isinstance(spec, dict):
                    fail(f'ligand {index + 1} must be an object')
                    return
                ligand_file = spec.get('file')
                if not isinstance(ligand_file, str) or not ID_PATTERN.fullmatch(ligand_file):
                    fail(f'invalid or missing upload id for ligand {index + 1}')
                    return
                name = spec.get('name')
                if name == '':
                    name = None
                if name is not None and not isinstance(name, str):
                    fail(f'ligand {index + 1} name must be a string or null')
                    return
                role = spec.get('role')
                if role is None:
                    role = ''
                if not isinstance(role, str):
                    fail(f'ligand {index + 1} role must be a string or null')
                    return
                # Older pages may still send a licorice upload id here; ignore it.
                requests.append({'id': ligand_file, 'name': name, 'role': role})
        else:
            ligand_id = payload.get('ligand')
            if not isinstance(ligand_id, str) or not ID_PATTERN.fullmatch(ligand_id):
                fail('invalid or missing ligand upload id')
                return
            name = payload.get('ligand_name')
            if name == '':
                name = None
            if name is not None and not isinstance(name, str):
                fail('ligand_name must be a string or null')
                return
            # Older pages may still send a licorice upload id; ignore it.
            requests.append({'id': ligand_id, 'name': name, 'role': ''})

        with state.lock:
            receptor = state.uploads.get(receptor_id)
            records = [state.uploads.get(request['id']) for request in requests]
        if receptor is None:
            fail(f'unknown receptor upload id {receptor_id}')
            return
        for index, (request, record) in enumerate(zip(requests, records)):
            if record is None:
                fail(f'unknown upload id {request["id"]} for ligand {index + 1}')
                return

        receptor_name = payload.get('receptor_name')
        if receptor_name == '':
            receptor_name = None
        if receptor_name is not None and not isinstance(receptor_name, str):
            fail('receptor_name must be a string or null')
            return
        if receptor_name is None:
            receptor_name = _default_part_name(receptor)

        ligand_names = []
        ligand_roles = []
        ligand_paths = []
        for request, record in zip(requests, records):
            name = request['name']
            if name is None:
                name = _default_part_name(record)
            ligand_names.append(name)
            ligand_roles.append(request['role'])
            ligand_paths.append(record['path'])

        units = payload.get('units')
        if units is None:
            units = 'auto'
        h = payload.get('h')
        if h is None:
            h = 0.5
        clearance = payload.get('clearance')
        if clearance is None:
            clearance = 0.2

        try:
            blob = prepare(
                receptor['path'], ligand_paths,
                receptor_name=receptor_name,
                ligand_names=ligand_names, ligand_roles=ligand_roles,
                units=units, h=h, clearance=clearance)
            summary = _summary(read_bundle(blob).meta, ligand_roles)
        except Exception as exc:
            fail(str(exc).strip() or type(exc).__name__)
            return

        filename = _blob_filename(summary['receptor']['name'])
        while True:
            blob_id = secrets.token_hex(8)
            with state.lock:
                if blob_id not in state.blobs and blob_id not in state.uploads:
                    state.blobs[blob_id] = blob
                    state.blob_names[blob_id] = filename
                    break
        self._send_json(200, {
            'ok': True,
            'blob': f'/api/blob/{blob_id}',
            'filename': filename,
            'size': len(blob),
            'summary': summary,
        })


def create_server(host: str = '127.0.0.1', port: int = 8765,
                  html: str = DEFAULT_HTML, log=print,
                  max_upload: int | None = None) -> _Server:
    """Create (but do not start) the HTTP server; useful for tests and serve()."""
    try:
        port = int(port)
    except (TypeError, ValueError):
        raise ValueError(f'invalid port {port!r}') from None
    if not 0 <= port <= 65535:
        raise ValueError(f'port must be between 0 and 65535, not {port}')
    if not callable(log):
        raise TypeError('log must be callable')
    state = _State(html, log, MAX_UPLOAD if max_upload is None else max_upload)
    try:
        server = _Server((host, port), _Handler, state)
    except Exception:
        _cleanup_temp(state.temp_dir)
        raise
    atexit.register(_cleanup_temp, state.temp_dir)
    return server


def serve(host: str = '127.0.0.1', port: int = 8765,
          html: str = DEFAULT_HTML, log=print) -> None:
    """Serve until interrupted, then remove the temporary upload directory."""
    server = create_server(host, port, html, log)
    state = server.state
    display_host = host or '127.0.0.1'
    actual_port = server.server_address[1]
    print(f'asmfit server listening on http://{display_host}:{actual_port}/', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        _cleanup_temp(state.temp_dir)

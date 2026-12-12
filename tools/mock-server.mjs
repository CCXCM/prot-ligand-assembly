#!/usr/bin/env node
// Minimal stand-in for `python -m asmfit serve`, used by the front-end tests.
//
//   node tools/mock-server.mjs <port> <html file> <blob file>
//
// It serves the built viewer with <script>window.__ASM_SERVER__ = true;</script> inserted before
// </body>, implements /api/health, /api/upload, /api/prepare and /api/blob/<id>, and rewrites the
// receptor / ligand names in the served bundle to the names of the prepare request (so the test can
// prove the names travel through the server). Test control: GET /api/mock/fail?on=1 makes
// /api/prepare answer {ok: false, error: ...}; GET /api/mock/align?on=0 reports
// summary.alignment_found = false (for the extra status line). /api/prepare takes ligands: [{file, name,
// role, licorice}] (or the single-ligand fields); names and roles are written into the served bundle.
import http from 'node:http';
import fs from 'node:fs/promises';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_BODY = 256 * 1024 * 1024;
const SERVER_FLAG = '<script>window.__ASM_SERVER__ = true;</script>';

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体超过上限'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, status, value) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

// Parse gzip(ASM1 | uint32 jsonLen | JSON meta | binary sections) without touching the sections.
function readBundle(buf) {
  let raw;
  try { raw = zlib.gunzipSync(buf); } catch (err) { return null; }
  if (raw.length < 8 || raw.toString('latin1', 0, 4) !== 'ASM1') return null;
  const jsonLen = raw.readUInt32LE(4);
  if (jsonLen < 2 || 8 + jsonLen > raw.length) return null;
  try {
    const meta = JSON.parse(raw.subarray(8, 8 + jsonLen).toString());
    return { meta, binary: raw.subarray(8 + jsonLen) };
  } catch (err) {
    return null;
  }
}

function sealBundle(meta, binary) {
  const json = Buffer.from(JSON.stringify(meta));
  const pad = (8 - (json.length % 8)) % 8;
  const metaPadded = Buffer.concat([json, Buffer.alloc(pad, 0x20)]);
  const prefix = Buffer.alloc(8);
  prefix.write('ASM1', 0, 'latin1');
  prefix.writeUInt32LE(metaPadded.length, 4);
  return zlib.gzipSync(Buffer.concat([prefix, metaPadded, binary]));
}

function blobFilename(receptorName) {
  const stem = String(receptorName || '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+|[._-]+$/g, '').slice(0, 96);
  return stem ? 'model-data-' + stem + '.blob' : 'model-data.blob';
}

export async function startMockServer({ port = 0, htmlPath, blobPath }) {
  const html = await fs.readFile(htmlPath, 'utf8');
  if (!html.includes('</body>')) throw new Error(htmlPath + ' has no </body>');
  const page = html.replace('</body>', SERVER_FLAG + '\n</body>');
  const blobBytes = await fs.readFile(blobPath);
  const base = readBundle(blobBytes);
  const meta = base ? base.meta : {};
  const uploads = new Map();
  const prepared = new Map();
  let failPrepare = false;
  let alignmentFound = null;
  let lastPrepare = null;

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;

      if (req.method === 'GET' && pathname === '/') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Length': Buffer.byteLength(page),
          'Cache-Control': 'no-store',
        });
        res.end(page);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { ok: true });
        return;
      }

      // Chromium asks for a favicon; answer quietly so the tests only see page errors.
      if (req.method === 'GET' && pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      // Test-only control (not part of the server contract).
      if (req.method === 'GET' && pathname === '/api/mock/fail') {
        failPrepare = url.searchParams.get('on') !== '0';
        sendJson(res, 200, { ok: true, fail_prepare: failPrepare });
        return;
      }
      if (req.method === 'GET' && pathname === '/api/mock/align') {
        const on = url.searchParams.get('on');
        alignmentFound = on === '0' ? false : on === '1' ? true : null;
        sendJson(res, 200, { ok: true, alignment_found: alignmentFound });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/upload') {
        const name = url.searchParams.get('name') || 'upload.bin';
        const data = await readBody(req);
        const id = crypto.randomBytes(8).toString('hex');
        uploads.set(id, { name, data });
        sendJson(res, 200, { id, name, size: data.length });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/prepare') {
        let body;
        try {
          body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        } catch (err) {
          sendJson(res, 200, { ok: false, error: '请求 JSON 无法解析' });
          return;
        }
        if (failPrepare) {
          sendJson(res, 200, { ok: false, error: '预处理失败（mock）：故意让 /api/prepare 失败' });
          return;
        }
        lastPrepare = body;
        const receptor = uploads.get(body.receptor);
        // ligands: [{file, name, role, licorice}] (one or more) or the single-ligand fields of the first version
        const wanted = Array.isArray(body.ligands) && body.ligands.length ? body.ligands
          : [{ file: body.ligand, name: body.ligand_name, role: null, licorice: body.licorice }];
        const files = wanted.map((l) => uploads.get(l && l.file));
        if (!receptor || files.some((x) => !x)) {
          sendJson(res, 200, { ok: false, error: '上传的模型文件不存在' });
          return;
        }
        // Names default to the uploaded file names, exactly as the real server is expected to do.
        const receptorName = body.receptor_name || receptor.name;
        const ligs = wanted.map((l, k) => ({ name: (l && l.name) || files[k].name, role: (l && l.role) || '', file: files[k] }));
        const parts = Array.isArray(meta.ligands) ? meta.ligands : [meta.ligand].filter(Boolean);
        const aligned = (k) => (alignmentFound === null ? !!(parts[k] && parts[k].alignment && parts[k].alignment.found) : alignmentFound);
        const clear = (k) => (parts[k] && parts[k].fit ? parts[k].fit.ligand_min_clearance : null);
        const out = Object.assign({}, meta, { receptor: Object.assign({}, meta.receptor, { name: receptorName }) });
        if (meta.ligand) out.ligand = Object.assign({}, meta.ligand, { name: ligs[0].name });
        if (Array.isArray(meta.ligands)) out.ligands = meta.ligands.map((p, k) => (ligs[k] ? Object.assign({}, p, { name: ligs[k].name, role: ligs[k].role || p.role || '' }) : p));
        const served = base ? sealBundle(out, base.binary) : blobBytes;
        const filename = blobFilename(receptorName);
        const blobId = crypto.randomBytes(8).toString('hex');
        prepared.set(blobId, { data: served, filename });
        sendJson(res, 200, {
          ok: true,
          blob: '/api/blob/' + blobId,
          filename,
          size: served.length,
          summary: {
            receptor: {
              name: receptorName,
              nVerts: meta.receptor ? meta.receptor.nVerts : null,
              nTris: meta.receptor ? meta.receptor.nTris : null,
              size: receptor.data.length,
            },
            ligand: {
              name: ligs[0].name,
              nVerts: parts[0] ? parts[0].nVerts : null,
              nTris: parts[0] ? parts[0].nTris : null,
              size: ligs[0].file.data.length,
            },
            alignment_found: aligned(0),
            min_clearance: clear(0),
            split_presets: Array.isArray(meta.split_presets) ? meta.split_presets.length : 0,
            ligands: ligs.map((l, k) => ({
              name: l.name, role: l.role,
              nVerts: parts[k] ? parts[k].nVerts : null, nTris: parts[k] ? parts[k].nTris : null,
              size: l.file.data.length, alignment_found: aligned(k), min_clearance: clear(k),
            })),
          },
        });
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/blob/')) {
        const record = prepared.get(pathname.slice('/api/blob/'.length));
        if (!record) {
          sendJson(res, 404, { ok: false, error: 'blob 不存在' });
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': record.data.length,
          'Cache-Control': 'no-store',
          'Content-Disposition': 'attachment; filename="' + record.filename + '"',
        });
        res.end(record.data);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'not found' });
    } catch (err) {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: err && err.message ? err.message : String(err) });
      else res.end();
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = server.address();
  return {
    server,
    port: address.port,
    url: 'http://127.0.0.1:' + address.port + '/',
    setFailPrepare(value) { failPrepare = !!value; },
    setAlignmentFound(value) { alignmentFound = value === null ? null : !!value; },
    lastPrepare() { return lastPrepare; },          // the body of the most recent /api/prepare request
    close() { return new Promise((resolve) => server.close(resolve)); },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [portArg, htmlArg, blobArg] = process.argv.slice(2);
  if (!portArg || !htmlArg || !blobArg) {
    console.error('usage: node tools/mock-server.mjs <port> <html file> <blob file>');
    process.exit(1);
  }
  const mock = await startMockServer({ port: Number(portArg), htmlPath: htmlArg, blobPath: blobArg });
  console.log('mock server listening on ' + mock.url);
}

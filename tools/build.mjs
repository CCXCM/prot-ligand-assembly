#!/usr/bin/env node
// Bundle web/ into the single-file viewer.
//
//   node tools/build.mjs [--blob PATH] [--out PATH]
//
// esbuild bundles web/src/main.js (iife, minified, target es2020, everything inlined). The fonts
// (base64 @font-face), web/styles.css, the bundle and the model data (base64) are substituted into
// the placeholders of web/index.html. Python is not involved.
import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FONTS = [
  ['big-shoulders-display-latin-700-normal.woff2', 'ASM Display', 700],
  ['big-shoulders-display-latin-900-normal.woff2', 'ASM Display', 900],
  ['martian-mono-latin-400-normal.woff2', 'ASM Mono', 400],
  ['martian-mono-latin-600-normal.woff2', 'ASM Mono', 600],
];

function usage() {
  return 'usage: node tools/build.mjs [--blob PATH] [--out PATH]\n' +
    '  --blob PATH  model bundle (default: out/model-data.blob; a missing default builds without data)\n' +
    '  --out PATH   output file (default: assembly-viewer.html)';
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') { console.log(usage()); process.exit(0); }
    if (arg !== '--blob' && arg !== '--out') throw new Error('unknown argument: ' + arg + '\n' + usage());
    const value = argv[++i];
    if (!value) throw new Error(arg + ' needs a value');
    args[arg.slice(2)] = value;
  }
  return args;
}

const b64 = (buf) => Buffer.from(buf).toString('base64');
const escapeScript = (text) => text.replace(/<\/script/gi, '<\\/script');

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outFile = args.out ? path.resolve(process.cwd(), args.out) : path.join(ROOT, 'assembly-viewer.html');
  const blobFile = args.blob ? path.resolve(process.cwd(), args.blob) : path.join(ROOT, 'out', 'model-data.blob');

  const template = await fs.readFile(path.join(ROOT, 'web', 'index.html'), 'utf8');
  const css = await fs.readFile(path.join(ROOT, 'web', 'styles.css'), 'utf8');

  const faces = [];
  for (const [name, family, weight] of FONTS) {
    const data = b64(await fs.readFile(path.join(ROOT, 'web', 'fonts', name)));
    faces.push("@font-face{font-family:'" + family + "';font-style:normal;font-weight:" + weight +
      ";font-display:swap;src:url(data:font/woff2;base64," + data + ") format('woff2');}");
  }

  let blob = '';
  try {
    blob = b64(await fs.readFile(blobFile));
  } catch (err) {
    if (args.blob) throw new Error('model bundle not found: ' + blobFile);
    console.warn('warning: ' + path.relative(ROOT, blobFile) + ' not found; building without embedded model data');
  }

  const result = await build({
    absWorkingDir: ROOT,
    entryPoints: [path.join(ROOT, 'web', 'src', 'main.js')],
    bundle: true,
    format: 'iife',
    minify: true,
    target: 'es2020',
    platform: 'browser',
    charset: 'utf8',
    legalComments: 'none',
    write: false,
    logLevel: 'warning',
  });
  const js = escapeScript(result.outputFiles[0].text);

  const parts = [
    ['/*__FONTS__*/', faces.join('\n')],
    ['/*__CSS__*/', escapeScript(css)],
    ['__DATA__', blob],
    ['/*__APP__*/', js],
  ];
  let html = template;
  for (const [marker, content] of parts) {
    if (html.split(marker).length !== 2) throw new Error('template marker ' + marker + ' must appear exactly once');
    html = html.replace(marker, () => content);
  }

  await fs.mkdir(path.dirname(outFile), { recursive: true });
  await fs.writeFile(outFile, html);
  console.log('wrote ' + path.relative(ROOT, outFile) + ' (' + (html.length / 1e6).toFixed(2) + ' MB; bundle ' +
    (js.length / 1024).toFixed(0) + ' kB' + (blob ? ', model data ' + (blob.length / 1e6).toFixed(2) + ' MB base64' : ', no model data') + ')');
}

main().catch((err) => {
  console.error(err && err.message ? err.message : err);
  process.exit(1);
});

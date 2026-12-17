#!/usr/bin/env node
// Bundle web/ into the model-free single-file viewer.
//
//   node tools/build.mjs [--out PATH]
//
// esbuild bundles web/src/main.js (iife, minified, target es2020, everything inlined). The fonts
// (base64 @font-face), web/styles.css and the bundle are substituted into the placeholders of
// web/index.html. No model data is embedded: open the result and import a .blob (or drag it in),
// or use `python3 -m asmfit serve` which serves the same build.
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
  return 'usage: node tools/build.mjs [--out PATH]\n' +
    '  --out PATH   output file (default: dist/assembly-viewer.html)';
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') { console.log(usage()); process.exit(0); }
    if (arg !== '--out') throw new Error('unknown argument: ' + arg + '\n' + usage());
    const value = argv[++i];
    if (!value) throw new Error(arg + ' needs a value');
    args.out = value;
  }
  return args;
}

const b64 = (buf) => Buffer.from(buf).toString('base64');
const escapeScript = (text) => text.replace(/<\/script/gi, '<\\/script');

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const outFile = args.out ? path.resolve(process.cwd(), args.out) : path.join(ROOT, 'dist', 'assembly-viewer.html');

  const template = await fs.readFile(path.join(ROOT, 'web', 'index.html'), 'utf8');
  const css = await fs.readFile(path.join(ROOT, 'web', 'styles.css'), 'utf8');
  const logo = await fs.readFile(path.join(ROOT, 'web', 'logo.svg'));
  const favicon = 'data:image/svg+xml;base64,' + b64(logo);

  const faces = [];
  for (const [name, family, weight] of FONTS) {
    const data = b64(await fs.readFile(path.join(ROOT, 'web', 'fonts', name)));
    faces.push("@font-face{font-family:'" + family + "';font-style:normal;font-weight:" + weight +
      ";font-display:swap;src:url(data:font/woff2;base64," + data + ") format('woff2');}");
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
    ['__FAVICON__', favicon],
    ['/*__FONTS__*/', faces.join('\n')],
    ['/*__CSS__*/', escapeScript(css)],
    ['/*__APP__*/', js],
  ];
  if (template.includes('__DATA__') || /id=["']asm-data["']/.test(template)) {
    throw new Error('template still contains embedded model data; the viewer no longer embeds a model');
  }
  let html = template;
  for (const [marker, content] of parts) {
    if (html.split(marker).length !== 2) throw new Error('template marker ' + marker + ' must appear exactly once');
    html = html.replace(marker, () => content);
  }

  await fs.mkdir(path.dirname(outFile), { recursive: true });
  await fs.writeFile(outFile, html);
  console.log('wrote ' + path.relative(ROOT, outFile) + ' (' + (html.length / 1e6).toFixed(2) + ' MB; bundle ' +
    (js.length / 1024).toFixed(0) + ' kB; model-free viewer)');
}

main().catch((err) => {
  console.error(err && err.message ? err.message : err);
  process.exit(1);
});

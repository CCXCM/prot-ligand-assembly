#!/usr/bin/env python3
"""Assemble the single-file viewer.

    python3 build_viewer.py

Reads  src/index.template.html, src/style.css, src/fonts/*.woff2, src/vendor/three.bundle.min.js,
       src/app.js and out/model-data.blob (written by prepare_models.py)
Writes assembly-viewer.html  (self-contained, opens from file:// with a double click)
"""
import base64
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, 'src')
FONTS = [
    ('big-shoulders-display-latin-700-normal.woff2', 'ASM Display', 700),
    ('big-shoulders-display-latin-900-normal.woff2', 'ASM Display', 900),
    ('martian-mono-latin-400-normal.woff2', 'ASM Mono', 400),
    ('martian-mono-latin-600-normal.woff2', 'ASM Mono', 600),
]


def b64(path):
    with open(path, 'rb') as f:
        return base64.b64encode(f.read()).decode('ascii')


def data_b64(here, out_html):
    """Model data for the viewer.

    Normally it comes from prepare_models.py (out/model-data.blob). When that file is missing
    (the PyMOL exports are not in the repo), reuse the data already embedded in the previous
    single-file build so the viewer can still be rebuilt from src/."""
    blob = os.path.join(here, 'out', 'model-data.blob')
    if os.path.exists(blob):
        return b64(blob)
    if os.path.exists(out_html):
        with open(out_html, encoding='utf-8') as f:
            old = f.read()
        m = re.search(r'<script id="asm-data"[^>]*>(.*?)</script>', old, re.S)
        if m:
            print('reusing model data from the previous build (out/model-data.blob not found)')
            return m.group(1)
    raise SystemExit('no model data: run prepare_models.py first, or keep a previous assembly-viewer.html')


def main():
    out = os.path.join(HERE, 'assembly-viewer.html')
    with open(os.path.join(SRC, 'index.template.html'), encoding='utf-8') as f:
        html = f.read()
    faces = []
    for name, family, weight in FONTS:
        faces.append("@font-face{font-family:'%s';font-style:normal;font-weight:%d;font-display:swap;"
                     'src:url(data:font/woff2;base64,%s) format(\'woff2\');}' % (family, weight, b64(os.path.join(SRC, 'fonts', name))))
    parts = [
        ('/*__FONTS__*/', '\n'.join(faces)),
        ('/*__CSS__*/', open(os.path.join(SRC, 'style.css'), encoding='utf-8').read()),
        ('__DATA__', data_b64(HERE, out)),
        ('/*__VENDOR__*/', open(os.path.join(SRC, 'vendor', 'three.bundle.min.js'), encoding='utf-8').read()),
        ('/*__APP__*/', open(os.path.join(SRC, 'app.js'), encoding='utf-8').read()),
    ]
    for marker, content in parts:
        if html.count(marker) != 1:
            raise SystemExit('template marker %s must appear exactly once' % marker)
        if '</script' in content.lower():
            content = content.replace('</script', '<\\/script').replace('</SCRIPT', '<\\/SCRIPT')
        html = html.replace(marker, content)
    with open(out, 'w', encoding='utf-8') as f:
        f.write(html)
    print('wrote %s (%.2f MB)' % (out, os.path.getsize(out) / 1e6))


if __name__ == '__main__':
    main()
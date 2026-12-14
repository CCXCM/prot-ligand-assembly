"""Command line interface: asmfit prepare / asmfit inspect / asmfit serve."""
from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

from .bundle import read_bundle
from .pipeline.prepare import prepare
from .report import ligand_entries
from .server import DEFAULT_HTML, serve


def _fmt(values, digits: int = 2) -> str:
    return ', '.join(f'{float(value):.{digits}f}' for value in values)


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog='asmfit',
        description='Prepare receptor / ligand 3D-print models for the assembly viewer.')
    commands = parser.add_subparsers(dest='command', metavar='{prepare,inspect,serve}')
    commands.required = True

    prep = commands.add_parser(
        'prepare', help='build an ASM2 bundle from a receptor and one or more ligand meshes')
    prep.add_argument('receptor', help='receptor mesh (.wrl, .stl, .obj or .ply)')
    prep.add_argument('ligands', nargs='+', metavar='LIGAND',
                      help='one or more ligand meshes (.wrl, .stl, .obj or .ply)')
    prep.add_argument('--ligand-role', action='append', default=None, metavar='ROLE',
                      help='free-text role label; repeat once per ligand')
    prep.add_argument('-o', '--out-dir', default=None,
                      help='also write model-data.blob, STL exports and reports here')
    prep.add_argument('--receptor-name', default=None,
                      help='display name for the receptor (default: upper-case file stem)')
    prep.add_argument('--ligand-name', action='append', default=None, metavar='NAME',
                      help='display name; repeat once per ligand '
                           '(default: upper-case file stem)')
    prep.add_argument('--units', choices=('auto', 'angstrom', 'mm'), default='auto',
                      help='input units; auto uses 1 per format (wrl/ply angstrom, stl/obj mm)')
    prep.add_argument('--h', type=float, default=0.5,
                      help='signed distance field grid spacing in angstrom (default 0.5)')
    prep.add_argument('--clearance', type=float, default=0.2,
                      help='target fit clearance in angstrom (default 0.2)')

    insp = commands.add_parser('inspect', help='summarise an ASM1 or ASM2 bundle')
    insp.add_argument('blob', help='bundle file (model-data.blob)')

    serving = commands.add_parser(
        'serve', help='serve the built viewer and the local prepare API')
    serving.add_argument('--host', default='127.0.0.1',
                         help='interface to bind (default 127.0.0.1)')
    serving.add_argument('--port', type=int, default=8765,
                         help='port to listen on (default 8765; 0 picks a free port)')
    serving.add_argument('--html', default=DEFAULT_HTML,
                         help=f'built viewer HTML file (default {DEFAULT_HTML})')
    return parser


def _run_prepare(args) -> int:
    started = time.time()

    def log(message: str) -> None:
        print(message, flush=True)

    blob = prepare(
        args.receptor, args.ligands,
        receptor_name=args.receptor_name,
        ligand_names=args.ligand_name,
        ligand_roles=args.ligand_role,
        units=args.units,
        h=args.h,
        clearance=args.clearance,
        out_dir=args.out_dir,
        log=log)
    elapsed = time.time() - started
    print(f'asmfit: bundle ready: {len(blob)} bytes in {elapsed:.1f}s')
    if args.out_dir:
        print(f'asmfit: exports written to {args.out_dir}')
    return 0


def _run_serve(args) -> int:
    serve(host=args.host, port=args.port, html=args.html)
    return 0


def _print_part(label: str, part: dict) -> None:
    lo, hi = part['bbox']
    print(f"  {label:10s} {str(part.get('name', '')):16s} "
          f"verts={part['nVerts']:8d}  tris={part['nTris']:8d}  "
          f"volume={part['volume']:12.2f}  "
          f"bbox=[{_fmt(lo, 3)}] .. [{_fmt(hi, 3)}]")


def _part_view(part: dict) -> dict:
    if isinstance(part.get('geometry'), dict):
        view = dict(part['geometry'])
        view['name'] = part.get('name') or ''
        return view
    return part


def _run_inspect(args) -> int:
    bundle = read_bundle(Path(args.blob).read_bytes())
    meta = bundle.meta
    model = meta.get('model') or {}
    analysis = meta.get('analysis') or {}
    print(f"bundle: {args.blob}")
    print(f"format: {meta.get('format')}  units: {meta.get('units')}")
    print('parts:')
    receptor = model.get('receptor')
    if receptor:
        _print_part('receptor', _part_view(receptor))
    cavity = model.get('cavity')
    if cavity:
        _print_part('cavity', _part_view(cavity))
    for index, part in enumerate(analysis.get('extra') or [], 1):
        _print_part(f'extra {index}', part)

    entries = ligand_entries(meta)
    print(f'ligands ({len(entries)}):')
    for entry in entries:
        part = entry['part']
        alignment = entry['alignment']
        fit = entry['fit']
        role = entry['role'] or '-'
        print(f"  [{entry['index']}] name={str(part.get('name', ''))!r} role={role!r} "
              f"verts={part['nVerts']} tris={part['nTris']} size=[{_fmt(part['size'])}] "
              f"centroid=[{_fmt(part.get('centroid', [0.0, 0.0, 0.0]), 3)}]")
        if alignment.get('found'):
            print(f"      alignment: found=True rotation={alignment['rotation_deg']:.3f} deg "
                  f"rmsd={alignment['rmsd']:.2e} t=[{_fmt(alignment['t'], 3)}]")
        else:
            print('      alignment: found=False (coordinates unchanged)')
        if fit:
            print(f"      fit: min={fit['ligand_min_clearance']:.4f} p5={fit['ligand_p5']:.4f} "
                  f"median={fit['ligand_median']:.4f} "
                  f"interference={fit['interference_area_frac']:.4f} "
                  f"tight={fit['tight_area_frac_0.5']:.4f} "
                  f"buried={fit['buried_area_frac_2.0']:.4f} "
                  f"pocket={fit['pocket_verts']} "
                  f"suggest_scale={fit['suggest_ligand_scale']:.4f} "
                  f"suggest_offset={fit['suggest_pocket_offset']:.4f}")

    presets = analysis.get('split_presets') or []
    print(f'split presets ({len(presets)}):')
    for index, preset in enumerate(presets, 1):
        line = (f"  {index}: n=({_fmt(preset['n'], 4)})  d={preset['d']:.4f}  "
                f"worst={preset['worst']:.4f}  fracA={preset['fracA']:.4f}  "
                f"feasible={bool(preset['feasible'])}")
        if len(entries) > 1 and 'cut' in preset:
            line += (f"  cut={preset['cut']}  blocked={preset['blocked']}  "
                     f"worst_all={preset['worst_all']:.4f}")
        print(line)

    print('sections:')
    print(f"  {'name':10s} {'dtype':8s} {'shape':18s} {'offset':>10s} {'length':>10s}")
    for section in meta.get('sections') or []:
        shape = 'x'.join(str(dim) for dim in section.get('shape', []))
        print(f"  {section.get('name', ''):10s} {section.get('dtype', ''):8s} "
              f"{shape:18s} {section.get('offset', 0):10d} {section.get('length', 0):10d}")
    return 0


def main(argv=None) -> int:
    """Run the CLI; returns the process exit code."""
    parser = _build_parser()
    args = parser.parse_args(argv)
    try:
        if args.command == 'prepare':
            return _run_prepare(args)
        if args.command == 'serve':
            return _run_serve(args)
        return _run_inspect(args)
    except (ValueError, OSError) as exc:
        print(f'asmfit: error: {exc}', file=sys.stderr)
        return 1

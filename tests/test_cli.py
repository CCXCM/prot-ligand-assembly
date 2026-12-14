"""Tests for the asmfit CLI (inspect on ASM1 fixtures and prepared ASM2 bundles)."""
from __future__ import annotations

import pytest

from asmfit import prepare, read_bundle
from asmfit.cli import main
from asmfit.geometry.mesh import write_stl
from asmfit.server import DEFAULT_HTML
from conftest import FIXTURE, icosphere


def test_cli_serve_default_html_is_dist_viewer():
    from asmfit.cli import _build_parser

    args = _build_parser().parse_args(['serve'])
    assert args.html == DEFAULT_HTML == 'dist/assembly-viewer.html'


def test_cli_serve_help_shows_dist_default(capsys):
    with pytest.raises(SystemExit) as info:
        main(['serve', '--help'])
    assert info.value.code == 0
    output = capsys.readouterr().out
    assert 'dist/assembly-viewer.html' in output


def test_cli_inspect_reads_asm1_fixture(capsys):
    code = main(['inspect', str(FIXTURE)])
    captured = capsys.readouterr()
    out = captured.out
    assert code == 0
    assert 'format: asm2  units: angstrom' in out
    assert "name='X77'" in out
    assert 'split presets (4):' in out
    assert 'rec_sdf' in out and 'lig0_sdf' in out
    assert 'sdf_lig' not in out
    assert 'cavity' in out


def test_cli_inspect_reads_newly_prepared_asm2(tmp_path, capsys):
    outer, outer_faces = icosphere(4.0, 1)
    ligand, ligand_faces = icosphere(0.5, 1, center=(0.0, 6.0, 0.0))
    receptor = tmp_path / 'receptor.stl'
    ligand_path = tmp_path / 'ligand.stl'
    write_stl(str(receptor), outer, outer_faces)
    write_stl(str(ligand_path), ligand, ligand_faces)
    out_dir = tmp_path / 'out'
    blob = prepare(str(receptor), str(ligand_path), units='angstrom', h=1.0,
                   receptor_name='REC', ligand_names=['LIG'], out_dir=str(out_dir))
    blob_path = out_dir / 'model-data.blob'
    assert blob_path.read_bytes() == blob
    assert read_bundle(blob).meta['format'] == 'asm2'
    code = main(['inspect', str(blob_path)])
    captured = capsys.readouterr()
    out = captured.out
    assert code == 0
    assert 'format: asm2  units: angstrom' in out
    assert "name='LIG'" in out
    assert 'rec_pos' in out and 'lig0_pos' in out and 'lig0_sdf' in out
    assert 'sdf_lig' not in out
    assert 'lig_pos' not in out

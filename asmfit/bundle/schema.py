"""Canonical ASM2 schema: ASM1 -> ASM2 normalization and validation."""
from __future__ import annotations

import math

import numpy as np

ASM2_FORMAT = 'asm2'
ASM2_VERSION = 2

_FIT_KEYS = (
    'ligand_min_clearance',
    'ligand_p5',
    'ligand_median',
    'interference_area_frac',
    'tight_area_frac_0.5',
    'buried_area_frac_2.0',
    'pocket_verts',
    'pocket_min_clearance',
    'target_clearance',
    'suggest_ligand_scale',
    'suggest_pocket_offset',
)

_ALIGNMENT_KEYS = ('found', 'R', 't', 'rmsd', 'rotation_deg')


def _is_bool(value) -> bool:
    return isinstance(value, (bool, np.bool_))


def _number(value, label: str) -> float:
    if _is_bool(value) or not isinstance(value, (int, float, np.integer, np.floating)):
        raise ValueError(f'{label} must be a number, not {value!r}')
    result = float(value)
    if not math.isfinite(result):
        raise ValueError(f'{label} must be finite, not {value!r}')
    return result


def _integer(value, label: str) -> int:
    if _is_bool(value) or not isinstance(value, (int, np.integer)):
        raise ValueError(f'{label} must be an integer, not {value!r}')
    return int(value)


def _nonneg_integer(value, label: str) -> int:
    result = _integer(value, label)
    if result < 0:
        raise ValueError(f'{label} must be non-negative, not {result}')
    return result


def _positive_integer(value, label: str) -> int:
    result = _integer(value, label)
    if result <= 0:
        raise ValueError(f'{label} must be positive, not {result}')
    return result


def _sequence(value, label: str):
    if isinstance(value, np.ndarray):
        if value.ndim != 1:
            raise ValueError(f'{label} must be a one-dimensional list')
        return value.tolist()
    if not isinstance(value, (list, tuple)):
        raise ValueError(f'{label} must be a list, not {value!r}')
    return value


def _number_vector(value, length: int, label: str) -> list[float]:
    values = _sequence(value, label)
    if len(values) != length:
        raise ValueError(f'{label} must have {length} entries, not {len(values)}')
    return [_number(item, f'{label}[{index}]') for index, item in enumerate(values)]


def _integer_vector(value, length: int, label: str, *, positive: bool = False) -> list[int]:
    values = _sequence(value, label)
    if len(values) != length:
        raise ValueError(f'{label} must have {length} entries, not {len(values)}')
    convert = _positive_integer if positive else _nonneg_integer
    return [convert(item, f'{label}[{index}]') for index, item in enumerate(values)]


def _canonical_edges(edges, label: str) -> dict:
    if not isinstance(edges, dict):
        raise ValueError(f'{label} must be an object, not {edges!r}')
    if 'open' in edges or 'nonManifold' in edges:
        open_value = edges.get('open', 0)
        nonmanifold_value = edges.get('nonManifold', 0)
    else:
        open_value = edges.get('boundary', 0)
        nonmanifold_value = edges.get('nonmanifold', 0)
    return {
        'open': _nonneg_integer(open_value, f'{label}.open'),
        'nonManifold': _nonneg_integer(nonmanifold_value, f'{label}.nonManifold'),
    }


def _canonical_geometry(source: dict, pos: str, idx: str, label: str) -> dict:
    if not isinstance(source, dict):
        raise ValueError(f'{label} geometry must be an object, not {source!r}')
    required = ('bbox', 'nVerts', 'nTris', 'size', 'centroid', 'volume', 'area', 'edges')
    for key in required:
        if key not in source:
            raise ValueError(f'{label} geometry is missing {key!r}')
    bbox = _sequence(source['bbox'], f'{label}.bbox')
    if len(bbox) != 2:
        raise ValueError(f'{label}.bbox must contain two corners, not {len(bbox)}')
    corners = [_number_vector(bbox[index], 3, f'{label}.bbox[{index}]')
               for index in range(2)]
    return {
        'pos': pos,
        'idx': idx,
        'bbox': corners,
        'nVerts': _nonneg_integer(source['nVerts'], f'{label}.nVerts'),
        'nTris': _nonneg_integer(source['nTris'], f'{label}.nTris'),
        'size': _number_vector(source['size'], 3, f'{label}.size'),
        'centroid': _number_vector(source['centroid'], 3, f'{label}.centroid'),
        'volume': _number(source['volume'], f'{label}.volume'),
        'area': _number(source['area'], f'{label}.area'),
        'edges': _canonical_edges(source['edges'], f'{label}.edges'),
    }


def _canonical_sdf(descriptor, section: str, label: str) -> dict:
    if not isinstance(descriptor, dict):
        raise ValueError(f'{label} SDF descriptor must be an object, not {descriptor!r}')
    for key in ('origin', 'h', 'dims', 'range'):
        if key not in descriptor:
            raise ValueError(f'{label} SDF descriptor is missing {key!r}')
    h = _number(descriptor['h'], f'{label}.h')
    if h <= 0:
        raise ValueError(f'{label}.h must be positive, not {h}')
    range_ = _number(descriptor['range'], f'{label}.range')
    if range_ <= 0:
        raise ValueError(f'{label}.range must be positive, not {range_}')
    result = {
        'origin': _number_vector(descriptor['origin'], 3, f'{label}.origin'),
        'h': h,
        'dims': _integer_vector(descriptor['dims'], 3, f'{label}.dims', positive=True),
        'range': range_,
        'section': section,
    }
    for key, value in descriptor.items():
        if key not in result:
            result[key] = value
    return result


def _canonical_alignment(alignment, label: str) -> dict:
    if alignment is None:
        alignment = {}
    if not isinstance(alignment, dict):
        raise ValueError(f'{label} must be an object, not {alignment!r}')
    result = {}
    for key in _ALIGNMENT_KEYS:
        if key in alignment:
            result[key] = alignment[key]
    if 'found' not in result:
        result = {'found': False, **result}
    for key, value in alignment.items():
        if key not in result:
            result[key] = value
    return result


def _canonical_fit(fit, label: str):
    if fit is None:
        return None
    if not isinstance(fit, dict):
        raise ValueError(f'{label} must be an object or null, not {fit!r}')
    result = {}
    for key in _FIT_KEYS:
        if key in fit:
            result[key] = fit[key]
    for key, value in fit.items():
        if key not in result:
            result[key] = value
    return result


def _canonical_presets(presets, label: str) -> list[dict]:
    if not isinstance(presets, list):
        raise ValueError(f'{label} must be a list, not {type(presets).__name__}')
    result = []
    for index, preset in enumerate(presets):
        item_label = f'{label}[{index}]'
        if not isinstance(preset, dict):
            raise ValueError(f'{item_label} must be an object')
        for key in ('n', 'd', 'worst', 'fracA', 'feasible'):
            if key not in preset:
                raise ValueError(f'{item_label} is missing {key!r}')
        feasible = preset['feasible']
        if not isinstance(feasible, (bool, np.bool_)):
            raise ValueError(f'{item_label}.feasible must be a boolean, not {feasible!r}')
        for key in ('cut', 'blocked'):
            raw = preset.get(key, [])
            if not isinstance(raw, (list, tuple)):
                raise ValueError(f'{item_label}.{key} must be a list')
            for entry in raw:
                if _is_bool(entry) or not isinstance(entry, (int, np.integer)):
                    raise ValueError(f'{item_label}.{key} must contain ligand indices')
        worst = _number(preset['worst'], f'{item_label}.worst')
        worst_all = _number(preset['worst_all'], f'{item_label}.worst_all') \
            if 'worst_all' in preset else worst
        result.append({
            'n': _number_vector(preset['n'], 3, f'{item_label}.n'),
            'd': _number(preset['d'], f'{item_label}.d'),
            'worst': worst,
            'fracA': _number(preset['fracA'], f'{item_label}.fracA'),
            'feasible': bool(feasible),
            'cut': [int(entry) for entry in preset.get('cut', [])],
            'blocked': [int(entry) for entry in preset.get('blocked', [])],
            'worst_all': worst_all,
        })
    return result


def _canonical_extra(extra, label: str) -> list:
    if extra is None:
        return []
    if not isinstance(extra, list):
        raise ValueError(f'{label} must be a list')
    result = []
    for index, entry in enumerate(extra):
        if not isinstance(entry, dict):
            raise ValueError(f'{label}[{index}] must be an object')
        result.append(dict(entry))
    return result


def _name(value, label: str, *, default: str = '') -> str:
    if value is None:
        return default
    if not isinstance(value, str):
        raise ValueError(f'{label} must be a string, not {value!r}')
    return value


def _pick_section(sections: dict, canonical: str, candidates, label: str):
    tried = []
    for name in candidates:
        if not isinstance(name, str) or not name or name in tried:
            continue
        tried.append(name)
        if name in sections:
            array = sections[name]
            if not isinstance(array, np.ndarray):
                raise TypeError(
                    f'section {name!r} must be a numpy array, not {type(array).__name__}')
            return array, name
    raise ValueError(
        f'bundle is missing the section {canonical!r} for {label} '
        f'(tried {", ".join(tried) if tried else "nothing"})')


def _default_alignment() -> dict:
    return {
        'found': False,
        'R': [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
        't': [0.0, 0.0, 0.0],
        'rmsd': None,
        'rotation_deg': 0.0,
    }


def _assemble_meta(units, receptor_name, receptor_geometry, cavity_entry,
                   ligands, receptor_sdf, ligand_sdfs, alignments, fits,
                   split_presets, extra):
    return {
        'format': ASM2_FORMAT,
        'version': ASM2_VERSION,
        'units': units,
        'sections': [],
        'model': {
            'receptor': {'name': receptor_name, 'geometry': receptor_geometry},
            'cavity': cavity_entry,
            'ligands': ligands,
        },
        'analysis': {
            'sdf': {
                'receptor': receptor_sdf,
                'ligands': ligand_sdfs,
            },
            'alignments': alignments,
            'fits': fits,
            'split_presets': split_presets,
            'extra': extra,
        },
    }


def _from_asm1(meta: dict, sections: dict):
    old_rec = meta.get('receptor')
    if not isinstance(old_rec, dict):
        raise ValueError('bundle metadata has no receptor part')
    name = _name(old_rec.get('name'), 'receptor.name')
    rec_pos = _pick_section(sections, 'rec_pos',
                            [old_rec.get('pos'), 'rec_pos'], 'receptor geometry')
    rec_idx = _pick_section(sections, 'rec_idx',
                            [old_rec.get('idx'), 'rec_idx'], 'receptor geometry')
    receptor_geometry = _canonical_geometry(old_rec, 'rec_pos', 'rec_idx', 'receptor')

    sdf_meta = meta.get('sdf')
    if not isinstance(sdf_meta, dict):
        raise ValueError('bundle metadata has no sdf descriptors')
    old_rec_sdf = sdf_meta.get('receptor')
    if not isinstance(old_rec_sdf, dict):
        raise ValueError('bundle metadata has no receptor sdf descriptor')
    rec_sdf_array = _pick_section(
        sections, 'rec_sdf',
        [old_rec_sdf.get('section'), 'sdf_rec', 'rec_sdf'], 'receptor SDF')
    receptor_sdf = _canonical_sdf(old_rec_sdf, 'rec_sdf', 'receptor')

    old_cav = meta.get('cavity')
    cavity_entry = None
    cav_pos = cav_idx = None
    if old_cav is not None:
        if not isinstance(old_cav, dict):
            raise ValueError('cavity descriptor must be an object or null')
        cav_name = _name(old_cav.get('name'), 'cavity.name', default='cavity')
        if not cav_name:
            cav_name = 'cavity'
        cav_pos = _pick_section(sections, 'cav_pos',
                                [old_cav.get('pos'), 'cav_pos'], 'cavity geometry')
        cav_idx = _pick_section(sections, 'cav_idx',
                                [old_cav.get('idx'), 'cav_idx'], 'cavity geometry')
        cav_geometry = _canonical_geometry(old_cav, 'cav_pos', 'cav_idx', 'cavity')
        cavity_entry = {'name': cav_name, 'geometry': cav_geometry}

    old_ligands = meta.get('ligands')
    if isinstance(old_ligands, list) and old_ligands:
        entries = old_ligands
    else:
        old_ligand = meta.get('ligand')
        if not isinstance(old_ligand, dict):
            raise ValueError('bundle metadata has no ligand part')
        entries = [{
            **old_ligand,
            'alignment': old_ligand.get('alignment', meta.get('alignment')),
            'fit': old_ligand.get('fit', meta.get('fit')),
            'sdf': old_ligand.get('sdf', (sdf_meta.get('ligand')
                                           if isinstance(sdf_meta, dict) else None)),
        }]

    ligands = []
    ligand_sdfs = []
    alignments = []
    fits = []
    ligand_arrays = []
    for index, entry in enumerate(entries):
        if not isinstance(entry, dict):
            raise ValueError(f'ligand {index} descriptor must be an object')
        lig_name = _name(entry.get('name'), f'ligand {index} name')
        lig_role = _name(entry.get('role'), f'ligand {index} role')
        candidates_pos = [entry.get('pos'), f'lig{index}_pos']
        if index == 0:
            candidates_pos.extend(['lig_pos', 'lig0_pos'])
        candidates_idx = [entry.get('idx'), f'lig{index}_idx']
        if index == 0:
            candidates_idx.extend(['lig_idx', 'lig0_idx'])
        pos_array = _pick_section(sections, f'lig{index}_pos', candidates_pos,
                                  f'ligand {index} geometry')
        idx_array = _pick_section(sections, f'lig{index}_idx', candidates_idx,
                                  f'ligand {index} geometry')
        geometry = _canonical_geometry(entry, f'lig{index}_pos', f'lig{index}_idx',
                                       f'ligand {index}')

        sdf_desc = entry.get('sdf')
        if not isinstance(sdf_desc, dict):
            fallback = sdf_meta.get('ligands')
            if index == 0 and isinstance(sdf_meta.get('ligand'), dict):
                sdf_desc = sdf_meta['ligand']
            elif isinstance(fallback, list) and index < len(fallback):
                sdf_desc = fallback[index]
        if not isinstance(sdf_desc, dict):
            raise ValueError(f'ligand {index} has no SDF descriptor')
        candidates_sdf = [sdf_desc.get('section'), f'lig{index}_sdf', f'sdf_lig{index}']
        if index == 0:
            candidates_sdf.extend(['sdf_lig', 'sdf_ligand'])
        sdf_array = _pick_section(sections, f'lig{index}_sdf', candidates_sdf,
                                  f'ligand {index} SDF')
        ligand_sdf = _canonical_sdf(sdf_desc, f'lig{index}_sdf', f'ligand {index}')

        alignment = entry.get('alignment')
        if alignment is None and index == 0:
            alignment = meta.get('alignment')
        if alignment is None:
            alignment = _default_alignment()
        fit = entry.get('fit')
        if fit is None and index == 0:
            fit = meta.get('fit')

        ligands.append({'name': lig_name, 'role': lig_role, 'geometry': geometry})
        ligand_sdfs.append(ligand_sdf)
        alignments.append(_canonical_alignment(alignment, f'ligand {index} alignment'))
        fits.append(_canonical_fit(fit, f'ligand {index} fit'))
        ligand_arrays.append((pos_array, idx_array, sdf_array))

    units = meta.get('units')
    if units is None:
        units = 'angstrom'
    if not isinstance(units, str):
        raise ValueError('bundle units must be a string')
    presets = _canonical_presets(meta.get('split_presets') or [], 'split_presets')
    extra = _canonical_extra(meta.get('extra'), 'extra')

    canonical_meta = _assemble_meta(
        units, name, receptor_geometry, cavity_entry, ligands, receptor_sdf,
        ligand_sdfs, alignments, fits, presets, extra)
    canonical_sections = {}
    provenance = {}

    def add(canonical_name, source_name, array):
        canonical_sections[canonical_name] = array
        provenance[canonical_name] = source_name

    add('rec_pos', rec_pos[1], rec_pos[0])
    add('rec_idx', rec_idx[1], rec_idx[0])
    add('rec_sdf', rec_sdf_array[1], rec_sdf_array[0])
    if cavity_entry is not None:
        add('cav_pos', cav_pos[1], cav_pos[0])
        add('cav_idx', cav_idx[1], cav_idx[0])
    for index, (pos_array, idx_array, sdf_array) in enumerate(ligand_arrays):
        add(f'lig{index}_pos', pos_array[1], pos_array[0])
        add(f'lig{index}_idx', idx_array[1], idx_array[0])
        add(f'lig{index}_sdf', sdf_array[1], sdf_array[0])
    return canonical_meta, canonical_sections, provenance


def _asm2_geometry(part, pos: str, idx: str, label: str) -> dict:
    if not isinstance(part, dict):
        raise ValueError(f'{label} descriptor must be an object')
    geometry = part.get('geometry')
    if not isinstance(geometry, dict):
        raise ValueError(f'{label} has no geometry object')
    if geometry.get('pos') != pos:
        raise ValueError(
            f'{label} geometry pos must be {pos!r}, not {geometry.get("pos")!r}')
    if geometry.get('idx') != idx:
        raise ValueError(
            f'{label} geometry idx must be {idx!r}, not {geometry.get("idx")!r}')
    return _canonical_geometry(geometry, pos, idx, label)


def _from_asm2(meta: dict, sections: dict):
    version = meta.get('version')
    if _is_bool(version) or version != ASM2_VERSION:
        raise ValueError(
            f'unsupported ASM2 bundle version {version!r}; expected {ASM2_VERSION}')
    model = meta.get('model')
    if not isinstance(model, dict):
        raise ValueError('ASM2 bundle metadata has no model object')
    analysis = meta.get('analysis')
    if not isinstance(analysis, dict):
        raise ValueError('ASM2 bundle metadata has no analysis object')

    receptor = model.get('receptor')
    if not isinstance(receptor, dict):
        raise ValueError('ASM2 bundle metadata has no receptor')
    receptor_name = _name(receptor.get('name'), 'receptor.name')
    receptor_geometry = _asm2_geometry(receptor, 'rec_pos', 'rec_idx', 'receptor')

    cavity_entry = None
    cavity = model.get('cavity')
    if cavity is not None:
        if not isinstance(cavity, dict):
            raise ValueError('cavity descriptor must be an object or null')
        cavity_name = _name(cavity.get('name'), 'cavity.name', default='cavity')
        if not cavity_name:
            cavity_name = 'cavity'
        cavity_entry = {
            'name': cavity_name,
            'geometry': _asm2_geometry(cavity, 'cav_pos', 'cav_idx', 'cavity'),
        }

    raw_ligands = model.get('ligands')
    if not isinstance(raw_ligands, list) or not raw_ligands:
        raise ValueError('ASM2 bundle metadata must contain at least one ligand')
    ligands = []
    for index, entry in enumerate(raw_ligands):
        if not isinstance(entry, dict):
            raise ValueError(f'ligand {index} descriptor must be an object')
        ligands.append({
            'name': _name(entry.get('name'), f'ligand {index} name'),
            'role': _name(entry.get('role'), f'ligand {index} role'),
            'geometry': _asm2_geometry(
                entry, f'lig{index}_pos', f'lig{index}_idx', f'ligand {index}'),
        })

    sdf = analysis.get('sdf')
    if not isinstance(sdf, dict):
        raise ValueError('ASM2 bundle metadata has no analysis.sdf object')
    raw_rec_sdf = sdf.get('receptor')
    if not isinstance(raw_rec_sdf, dict):
        raise ValueError('ASM2 bundle metadata has no receptor SDF descriptor')
    if raw_rec_sdf.get('section') != 'rec_sdf':
        raise ValueError(
            f"receptor SDF section must be 'rec_sdf', not {raw_rec_sdf.get('section')!r}")
    receptor_sdf = _canonical_sdf(raw_rec_sdf, 'rec_sdf', 'receptor')

    raw_ligand_sdfs = sdf.get('ligands')
    if not isinstance(raw_ligand_sdfs, list) or len(raw_ligand_sdfs) != len(ligands):
        raise ValueError(
            'analysis.sdf.ligands must list one SDF descriptor per ligand')
    ligand_sdfs = []
    for index, descriptor in enumerate(raw_ligand_sdfs):
        expected = f'lig{index}_sdf'
        if not isinstance(descriptor, dict):
            raise ValueError(f'ligand {index} SDF descriptor must be an object')
        if descriptor.get('section') != expected:
            raise ValueError(
                f'ligand {index} SDF section must be {expected!r}, '
                f'not {descriptor.get("section")!r}')
        ligand_sdfs.append(_canonical_sdf(descriptor, expected, f'ligand {index}'))

    raw_alignments = analysis.get('alignments')
    if not isinstance(raw_alignments, list) or len(raw_alignments) != len(ligands):
        raise ValueError('analysis.alignments must list one entry per ligand')
    alignments = [
        _canonical_alignment(alignment, f'ligand {index} alignment')
        for index, alignment in enumerate(raw_alignments)
    ]
    raw_fits = analysis.get('fits')
    if not isinstance(raw_fits, list) or len(raw_fits) != len(ligands):
        raise ValueError('analysis.fits must list one entry per ligand')
    fits = [_canonical_fit(fit, f'ligand {index} fit')
            for index, fit in enumerate(raw_fits)]

    presets = _canonical_presets(analysis.get('split_presets') or [],
                                 'analysis.split_presets')
    extra = _canonical_extra(analysis.get('extra'), 'analysis.extra')
    units = meta.get('units')
    if units is None:
        units = 'angstrom'
    if not isinstance(units, str):
        raise ValueError('bundle units must be a string')

    canonical_meta = _assemble_meta(
        units, receptor_name, receptor_geometry, cavity_entry, ligands,
        receptor_sdf, ligand_sdfs, alignments, fits, presets, extra)
    canonical_sections = {}
    provenance = {}
    names = ['rec_pos', 'rec_idx', 'rec_sdf']
    if cavity_entry is not None:
        names.extend(['cav_pos', 'cav_idx'])
    for index in range(len(ligands)):
        names.extend([f'lig{index}_pos', f'lig{index}_idx', f'lig{index}_sdf'])
    for name in names:
        array, source = _pick_section(sections, name, [name], f'section {name}')
        canonical_sections[name] = array
        provenance[name] = source
    return canonical_meta, canonical_sections, provenance


def _validate_canonical_sections(meta: dict, sections: dict) -> None:
    model = meta['model']
    parts = [('receptor', model['receptor']['geometry'])]
    if model['cavity'] is not None:
        parts.append(('cavity', model['cavity']['geometry']))
    for index, ligand in enumerate(model['ligands']):
        parts.append((f'ligand {index}', ligand['geometry']))
    for label, geometry in parts:
        pos = geometry['pos']
        idx = geometry['idx']
        pos_array = sections[pos]
        idx_array = sections[idx]
        if pos_array.dtype.name != 'uint16':
            raise ValueError(
                f'section {pos!r} must have dtype uint16, not {pos_array.dtype.name}')
        if idx_array.dtype.name != 'uint32':
            raise ValueError(
                f'section {idx!r} must have dtype uint32, not {idx_array.dtype.name}')
        if pos_array.ndim != 2 or pos_array.shape[1] != 3 or pos_array.shape[0] != geometry['nVerts']:
            raise ValueError(
                f'section {pos!r} shape {list(pos_array.shape)} does not match '
                f'nVerts {geometry["nVerts"]}')
        if idx_array.ndim != 2 or idx_array.shape[1] != 3 or idx_array.shape[0] != geometry['nTris']:
            raise ValueError(
                f'section {idx!r} shape {list(idx_array.shape)} does not match '
                f'nTris {geometry["nTris"]}')
        if idx_array.size:
            if int(idx_array.min()) < 0 or int(idx_array.max()) >= geometry['nVerts']:
                raise ValueError(
                    f'section {idx!r} contains vertex indices outside '
                    f'0..{geometry["nVerts"] - 1}')

    sdf_block = meta['analysis']['sdf']
    descriptors = [('receptor', sdf_block['receptor'])]
    descriptors.extend(
        (f'ligand {index}', descriptor)
        for index, descriptor in enumerate(sdf_block['ligands']))
    for label, descriptor in descriptors:
        name = descriptor['section']
        array = sections[name]
        if array.dtype.name != 'int8':
            raise ValueError(
                f'section {name!r} must have dtype int8, not {array.dtype.name}')
        expected = int(np.prod(descriptor['dims']))
        if array.size != expected:
            raise ValueError(
                f'section {name!r} has {array.size} values, expected {expected} '
                f'from dims {descriptor["dims"]}')


def normalize_bundle(meta: dict, sections: dict):
    """Normalize an ASM1 or ASM2 bundle into canonical ASM2 meta + sections.

    Returns (canonical_meta, canonical_sections, provenance) where provenance
    maps each canonical section name to the source section name.
    """
    if not isinstance(meta, dict):
        raise TypeError('meta must be a dict')
    if not isinstance(sections, dict):
        raise TypeError('sections must be a dict')
    bundle_format = meta.get('format')
    if bundle_format == 'asm1':
        canonical_meta, canonical_sections, provenance = _from_asm1(meta, sections)
    elif bundle_format == ASM2_FORMAT:
        canonical_meta, canonical_sections, provenance = _from_asm2(meta, sections)
    else:
        raise ValueError(
            f'unsupported bundle format {bundle_format!r}; expected "asm1" or "asm2"')
    _validate_canonical_sections(canonical_meta, canonical_sections)
    return canonical_meta, canonical_sections, provenance

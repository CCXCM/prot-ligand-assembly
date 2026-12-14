"""Human-readable report generation for prepared assembly bundles."""
from __future__ import annotations


def _fmt(values, digits: int = 2) -> str:
    return ', '.join(f'{float(value):.{digits}f}' for value in values)


def _edge_counts(stats: dict) -> tuple[int, int]:
    edges = (stats or {}).get('edges') or {}
    if 'open' in edges or 'nonManifold' in edges:
        return int(edges.get('open', 0)), int(edges.get('nonManifold', 0))
    return int(edges.get('boundary', 0)), int(edges.get('nonmanifold', 0))


def _receptor_stats(meta: dict) -> dict:
    model = meta.get('model')
    if isinstance(model, dict):
        receptor = model.get('receptor') or {}
        stats = dict(receptor.get('geometry') or {})
        stats['name'] = receptor.get('name') or ''
        return stats
    return meta.get('receptor') or {}


def _cavity_stats(meta: dict):
    model = meta.get('model')
    if isinstance(model, dict):
        cavity = model.get('cavity')
        if cavity is None:
            return None
        stats = dict(cavity.get('geometry') or {})
        stats['name'] = cavity.get('name') or ''
        return stats
    return meta.get('cavity')


def ligand_entries(meta: dict) -> list[dict]:
    """One entry per ligand, normalising both canonical ASM2 and legacy ASM1 layouts."""
    model = meta.get('model')
    if isinstance(model, dict):
        analysis = meta.get('analysis') or {}
        parts = model.get('ligands') or []
        alignments = analysis.get('alignments') or []
        fits = analysis.get('fits') or []
        entries = []
        for index, part in enumerate(parts):
            part = part or {}
            geometry = dict(part.get('geometry') or {})
            geometry['name'] = part.get('name') or ''
            alignment = alignments[index] if index < len(alignments) else {}
            fit = fits[index] if index < len(fits) else {}
            entries.append({
                'index': index,
                'name': part.get('name') or f'配体 {index + 1}',
                'role': part.get('role') or '',
                'part': geometry,
                'alignment': alignment if isinstance(alignment, dict) else {},
                'fit': fit if isinstance(fit, dict) else {},
            })
        return entries
    ligands = meta.get('ligands')
    if ligands:
        return [{'index': index, 'name': part.get('name') or f'配体 {index + 1}',
                 'role': part.get('role') or '', 'part': part,
                 'alignment': part.get('alignment') or {},
                 'fit': part.get('fit') or {}}
                for index, part in enumerate(ligands)]
    return [{'index': 0, 'name': (meta.get('ligand') or {}).get('name') or '配体',
             'role': '', 'part': meta.get('ligand') or {},
             'alignment': meta.get('alignment') or {},
             'fit': meta.get('fit') or {}}]


def report_dict(meta: dict) -> dict:
    """Collect the report fields derived from a bundle metadata dict."""
    receptor = _receptor_stats(meta)
    entries = ligand_entries(meta)
    canonical_sdf = None
    if isinstance(meta.get('model'), dict):
        analysis = meta.get('analysis') or {}
        canonical_sdf = (analysis.get('sdf') or {}).get('receptor')
    if canonical_sdf is not None:
        sdf = canonical_sdf
        split_presets = (meta.get('analysis') or {}).get('split_presets') or []
        cavity = _cavity_stats(meta)
    else:
        sdf = ((meta.get('sdf') or {}).get('receptor') or {})
        split_presets = meta.get('split_presets', [])
        cavity = meta.get('cavity')
    sdf_report = {'dims': sdf.get('dims', []), 'h': sdf.get('h')}
    if 'volume_grid' in sdf:
        sdf_report['volume_grid'] = sdf['volume_grid']
    sdf_report['volume_mesh'] = receptor.get('volume')
    first_part = entries[0]['part'] if entries else {}
    return {
        'receptor': receptor,
        'ligand': first_part,
        'ligands': [{
            'name': entry['name'],
            'role': entry['role'],
            'nVerts': int(entry['part']['nVerts']),
            'nTris': int(entry['part']['nTris']),
            'size': [float(value) for value in entry['part']['size']],
            'alignment': entry['alignment'],
            'fit': entry['fit'],
        } for entry in entries],
        'cavity': cavity,
        'alignment': entries[0]['alignment'] if entries else {},
        'fit': entries[0]['fit'] if entries else {},
        'split_presets': split_presets,
        'sdf_receptor': sdf_report,
    }


def render_report(meta: dict) -> str:
    """Render the Chinese markdown report for a bundle metadata dict."""
    receptor = _receptor_stats(meta)
    cavity = _cavity_stats(meta)
    if isinstance(meta.get('model'), dict):
        picks = (meta.get('analysis') or {}).get('split_presets') or []
    else:
        picks = meta.get('split_presets', [])
    entries = ligand_entries(meta)
    receptor_name = receptor.get('name') or '受体'
    ligand_name = entries[0]['name']
    multiple = len(entries) > 1
    lines: list[str] = []

    lines.append(f'# {receptor_name} – {ligand_name} 装配模型数据报告')
    lines.append('')
    lines.append('由 asmfit prepare 自动生成；坐标单位 Å（1 Å = 1 mm 时即 3D 打印尺寸）。')
    lines.append('')
    lines.append('## 部件')
    lines.append('')
    lines.append('| 部件 | 顶点 | 三角形 | 包围盒尺寸 (Å) | 体积 (Å³) | 开放边 | 非流形边 |')
    lines.append('|---|---:|---:|---|---:|---:|---:|')
    rows = [(f'受体 {receptor_name}（主体）', receptor)]
    for entry in entries:
        suffix = f'（{entry["role"]}）' if entry['role'] else ''
        prefix = f'配体 {entry["index"] + 1}：' if multiple else '配体 '
        rows.append((f'{prefix}{entry["name"]}{suffix}', entry['part']))
    if cavity is not None:
        cavity_name = cavity.get('name') or ''
        rows.append((f'受体内部空腔 {cavity_name}'.strip(), cavity))
    for title, stats in rows:
        open_edges, nonmanifold_edges = _edge_counts(stats)
        lines.append(
            f"| {title} | {stats['nVerts']} | {stats['nTris']} | {_fmt(stats['size'])} | "
            f"{stats['volume']:.0f} | {open_edges} | {nonmanifold_edges} |")
    lines.append('')
    if cavity is not None:
        lines.append(
            f"- 内部空腔：封闭在受体内部的小空腔（体积 {cavity['volume']:.0f} Å³），"
            f"打印时建议直接删掉。")
    _, rec_nonmanifold = _edge_counts(receptor)
    if rec_nonmanifold:
        lines.append(
            f"- 受体有 {rec_nonmanifold} 条非流形边（两张表面共用一条边），"
            f"对切片无影响。")
    lines.append('')
    lines.append('## 配体与口袋的配合（原始模型，未做任何调整）')
    lines.append('')
    for entry in entries:
        heading = f'### 配体 {entry["index"] + 1}：{entry["name"]}'
        if entry['role']:
            heading += f'（{entry["role"]}）'
        lines.append(heading)
        lines.append('')
        alignment = entry['alignment']
        fit = entry['fit']
        if alignment.get('found'):
            lines.append(
                f"- 配体文件与受体文件中的配体拷贝是同一张表面，坐标系不同：需旋转 "
                f"{alignment['rotation_deg']:.2f}° 并平移 ({_fmt(alignment['t'], 3)}) Å "
                f"才能放回口袋（拟合残差 {alignment['rmsd']:.1e} Å）。查看器已自动完成这一步。")
        else:
            lines.append('- 受体文件中没有检测到该配体的拷贝：两个文件按同一坐标系直接使用，未做对齐。')
        lines.append(
            f"- 最小间隙（配体表面到受体表面，有符号）："
            f"**{fit['ligand_min_clearance']:.2f} Å**，"
            f"即最多互相嵌入 {abs(fit['ligand_min_clearance']):.2f} Å。")
        lines.append(
            f"- 配体表面有 {100 * fit['interference_area_frac']:.1f}% 的面积与受体互相嵌入，"
            f"{100 * fit['tight_area_frac_0.5']:.1f}% 间隙不足 0.5 Å，"
            f"{100 * fit['buried_area_frac_2.0']:.1f}% 距受体不到 2 Å（深埋口袋）。")
        lines.append(
            f"- 要留出 {fit['target_clearance']:.2f} Å 间隙，可把配体整体缩小到 "
            f"**{100 * fit['suggest_ligand_scale']:.1f}%**，或把受体表面沿法线内缩 "
            f"**{fit['suggest_pocket_offset']:.2f} Å**，或两者搭配（查看器里可实时调）。")
        lines.append('')
    lines.append('## 拆分方向建议（平面过配体 1 的中心）')
    lines.append('')
    if multiple:
        lines.append('| # | 法向 (x, y, z) | 平面位置 d (Å) | 配体 1 最差间隙 (Å) | A 半体积占比 | '
                     '切开的配体 | 沿法向受阻挡的配体 | 全部配体最差间隙 (Å) |')
        lines.append('|---:|---|---:|---:|---:|---|---|---:|')
    else:
        lines.append('| # | 法向 (x, y, z) | 平面位置 d (Å) | 抽出过程最差间隙 (Å) | A 半体积占比 |')
        lines.append('|---:|---|---:|---:|---:|')
    for number, preset in enumerate(picks, 1):
        base_row = (f"| {number} | ({_fmt(preset['n'], 3)}) | {preset['d']:.2f} | "
                    f"{preset['worst']:.2f} | {preset['fracA']:.2f} |")
        if multiple:
            def names(indices):
                return ', '.join(str(index + 1) for index in indices) or '—'
            base_row += (f" {names(preset.get('cut', []))} | "
                         f"{names(preset.get('blocked', []))} | "
                         f"{preset.get('worst_all', preset['worst']):.2f} |")
        else:
            base_row += ' |'
        lines.append(base_row)
    lines.append('')
    if multiple:
        lines.append('这些方向优先按两半体积平衡排序，其次按配体 1 沿法向从 A 半抽出时的自由程度'
                     '（raw surfaces 上的最差间隙）和其他配体是否沿各自法向受阻挡排序；'
                     '这只是排序启发式，不表示配体一定能装入。')
        lines.append('“切开的配体”指有顶点落在平面两侧的配体；“沿法向受阻挡的配体”只表示'
                     '沿该方向抽出时会比静止姿态产生更多干涉，不代表最终不能装入。')
    else:
        lines.append('这些方向优先按两半体积平衡排序，其次按配体 1 沿法向从 A 半抽出时的自由程度'
                     '（raw surfaces 上的最差间隙）排序；这只是排序启发式，不表示配体一定能装入。')
    lines.append('')
    return '\n'.join(lines)

"""PyMOL helper: split a loaded complex into receptor / ligand objects and export their surfaces.

Typical use in the PyMOL GUI (after loading the complex and setting the surface quality):

    run /path/to/export-parts.py
    split_parts()                  # creates receptor / ligand_* objects, prints the plan
    export_parts("/path/to/out")   # writes receptor.wrl + ligand_*.wrl

Only mechanical steps: remove waters, split by chain/connectivity, show one surface at a time and
save one .wrl per part. It never moves an object (moving a ligand before exporting is what puts the
parts in different frames), and it does not change the surface quality unless you ask for it.
"""

import os
import json
from pymol import cmd


def _find_root(parent, i):
    while parent[i] != i:
        parent[i] = parent[parent[i]]
        i = parent[i]
    return i


def _ligand_components(sel):
    """Group the ligand residues in *sel* into connected components (bonds), like a real ligand."""
    m = cmd.get_model(sel)
    if not m.atom:
        return []
    keys = [(a.chain, a.resn, a.resi) for a in m.atom]
    uniq = list(dict.fromkeys(keys))
    index = {k: i for i, k in enumerate(uniq)}
    parent = list(range(len(uniq)))
    for b in m.bond:
        ij = getattr(b, 'index', None)
        if ij is None or len(ij) < 2:
            continue
        a, b2 = int(ij[0]), int(ij[1])
        ra, rb = _find_root(parent, index[keys[a]]), _find_root(parent, index[keys[b2]])
        if ra != rb:
            parent[rb] = ra
    groups = {}
    for i, k in enumerate(uniq):
        groups.setdefault(_find_root(parent, i), []).append(k)
    out = []
    for members in groups.values():
        resn = members[0][1]
        name = "ligand_" + "".join(ch if ch.isalnum() else "_" for ch in resn)
        sub = " or ".join('(chain "%s" and resn "%s" and resi %s)' % (c, r, i) for c, r, i in members)
        out.append((name, members, "(%s) and (%s)" % (sel, sub)))
    # make names unique
    seen = {}
    final = []
    for name, members, sub in out:
        seen[name] = seen.get(name, 0) + 1
        final.append((name if seen[name] == 1 else "%s_%d" % (name, seen[name]), members, sub))
    return final


def _replace(name):
    if name in cmd.get_names("objects"):
        cmd.delete(name)


def split_parts(source=None, keep_chains=None, include_ions=False, quiet=False):
    """Create receptor and ligand objects from the loaded complex; return the plan."""
    if source is None:
        objects = cmd.get_names("objects")
        source = max(objects, key=lambda o: cmd.count_atoms(o))
    cmd.remove("(%s) and solvent" % source)
    rec_sel = "(%s) and polymer" % source
    if keep_chains:
        rec_sel = "(%s) and (%s)" % (rec_sel, " or ".join("chain %s" % c for c in keep_chains))
    _replace("receptor")
    cmd.create("receptor", rec_sel)
    lig_sel = "(%s) and organic and not polymer and not solvent" % source
    plan = [{"name": "receptor", "kind": "receptor", "atoms": cmd.count_atoms("receptor")}]
    for name, members, sub in _ligand_components(lig_sel):
        _replace(name)
        cmd.create(name, sub)
        plan.append({"name": name, "kind": "ligand", "atoms": cmd.count_atoms(name),
                     "residues": ["%s %s %s" % m for m in members]})
    if include_ions:
        ions = "(%s) and inorganic and not solvent" % source
        if cmd.count_atoms(ions):
            _replace("ion")
            cmd.create("ion", ions)
            plan.append({"name": "ion", "kind": "ion", "atoms": cmd.count_atoms("ion")})
    if not quiet:
        chains = cmd.get_chains("receptor")
        print("chains in receptor:", chains)
        for p in plan:
            print("  %-24s %-8s %6d atoms %s" % (p["name"], p["kind"], p["atoms"], p.get("residues", "")))
        if len(chains) > 1 and not keep_chains:
            print("note: %d chains; use keep_chains=[...] or split manually if you only want some" % len(chains))
    return plan


def export_parts(outdir, quality=None, solvent_radius=None, source=None, keep_chains=None,
                 include_ions=False, dry_run=False):
    """Split (if needed) and write <outdir>/receptor.wrl + <outdir>/ligand_*.wrl."""
    if quality is not None:
        cmd.set("surface_quality", quality)
    if solvent_radius is not None:
        cmd.set("solvent_radius", solvent_radius)
    cmd.set("surface_solvent", 0)
    plan = split_parts(source=source, keep_chains=keep_chains, include_ions=include_ions)
    if dry_run:
        print("dry run: nothing exported; call export_parts(outdir) to write the files")
        return plan
    os.makedirs(outdir, exist_ok=True)
    for p in plan:
        name = p["name"]
        cmd.disable("all")
        cmd.enable(name)
        cmd.hide("everything", name)
        cmd.show("surface", name)
        path = os.path.join(outdir, name + ".wrl")
        cmd.save(path)
        cmd.hide("surface", name)
        p["file"] = path
        print("wrote", path)
    cmd.enable("all")
    with open(os.path.join(outdir, "parts.json"), "w") as fh:
        json.dump({"parts": plan}, fh, indent=1)
    print("run: python3 -m asmfit prepare %s %s -o <out>" % (
          os.path.join(outdir, "receptor.wrl"), " ".join(p["file"] for p in plan if p["kind"] == "ligand")))
    return plan


print("export-parts.py loaded; call split_parts() to inspect the plan, or export_parts('/path/to/out') to write the surfaces")
# Frontend domain / app API notes (v2 refactor)

Pure domain modules live in `web/src/domain/` (no DOM, no scene, no globals). The app layer
lives in `web/src/app/` (state, store, runtime, derive, project, actions, composition).
All old numerical algorithms were ported 1:1 from `web/src/core/`.

## Domain modules

- `domain/units.js` — `DEG, clamp, smooth, num, sgn, slug, V3, AX, mm(a, scale), aa(m, scale), toVector3, toArray3, normalizeArray3`.
- `domain/palette.js` — `COLORS` (receptor/ligand clearance ramp and ligand tints), `FRAGMENT_COLOR = '#ff7a45'`.
- `domain/model/bundle.js` — `async decodeBundle(input)` accepts base64 string / ArrayBuffer / TypedArray,
  handles ASM1 and ASM2, returns `{ model, sections }`. `model` is flattened:
  `{ format:'asm1'|'asm2', units:'angstrom', receptor, ligands[], cavity, splitPresets[], extra }`; part fields:
  `{ name, pos, idx, bbox, nVerts, nTris, size, centroid, volume, area, edges, sdf, alignment, fit }`
  (receptor has `name` instead of `role/alignment/fit`; cavity has no sdf/alignment/fit). Section names are
  canonical (`rec_pos/rec_idx/rec_sdf/cav_pos/cav_idx/lig{k}_pos/lig{k}_idx/lig{k}_sdf`).
  Structural validation matches `asmfit/bundle/codec.py` + `asmfit/bundle/schema.py` (Chinese errors):
  section descriptors must be objects with non-empty unique names, one of uint16/uint32/int8, non-negative
  integer shape/offset/length, 8-byte aligned offset, length == product(shape)*itemsize and in bounds;
  magic/meta format must agree and units must be `angstrom`; ASM2 requires version exactly 2, `model`,
  `analysis`, `analysis.sdf`, one alignment and fit entry per ligand, canonical ASM2 geometry and SDF section
  names (`rec_pos`/`rec_idx`/`rec_sdf`, `cav_pos`/`cav_idx`, `lig{k}_pos`/`lig{k}_idx`/`lig{k}_sdf`),
  required geometry keys/types/edges normalization, positive SDF h/range/dims/origin, role dtypes
  (pos uint16, idx uint32, sdf int8), shape checks vs `nVerts`/`nTris`, triangle indices in `[0, nVerts)`,
  SDF length == `dims[0]*dims[1]*dims[2]`, and validated split presets/extra. ASM1 legacy input follows the
  Python `_from_asm1` candidate/fallback normalization (legacy section names, alignment/fit defaults,
  canonical edge counts and `worstAll = worst` when `worst_all` is absent).
- `domain/model/sdf.js` — `class SDF { at(x,y,z), grad(x,y,z,out) }`.
- `domain/model/geometry.js` — `geometryFrom(quantized, bbox, idx)` -> indexed `THREE.BufferGeometry`.
- `domain/fit/fit.js` — `ligSdfAt(lig, ligState, scale, x,y,z)`, `updatePose(lig, ligState, scale)`,
  `fitLigand(...)`, `colorLigand(...)`, `updateFit(runtime, state)` -> fit stats,
  `solveFitPlan(runtime, state, mode)` (does not mutate state; returns final offsets/stats).
- `domain/split/split.js` — `splitN(split)`, `splitCenter(runtime, selectedLigand)`, `splitAnchor(split, center)`,
  `splitD(split, center, scale)`, `planeBasis(n)`, `volumeFraction(insideSamples, n, d)`,
  `normalAngles(n)` / `setSplitNormal(n)` -> `{az, el}`,
  `effectiveHalfVisibility(state)` -> `{ splitOn, showA, showB }` (shared by scene views and picking:
  split disabled -> whole model; `view.viewMode` halfA/halfB -> only that half; assembly -> `showA/showB`).
- `domain/fit/manipulation.js` — `GIZMO_STEPS = { translate:{fine:0.1,coarse:1.0}, rotate:{fine:1,coarse:15} }`,
  `translatePose(pose, axis, deltaMm)` and `rotatePose(pose, axis, angleDeg)` (world-space pre-multiplied
  `R1 = Q(axis, angle) * R0`, translation fixed, converted back to Euler XYZ degrees; returns a new pose).
- `domain/split/half.js` — `buildHalf(state, runtime, side, opts)` (old result fields: tris, ids, cutPos, nV,
  holes, skipped, open, repaired, flipped, loops, capTris, segs, cutVerts) and
  `orientFaceDown(tris, side, splitOrNormal)` (mutates tris in Å, returns tris).
- `domain/split/fragments.js` — `halfFragments(state, runtime, side)`, `FRAG_MIN`. Keeps legacy summary
  fields (`pieces, frags, specks, maxFrac, maxVol, speckMax, loose, total`) and adds `components`
  (`{ volume, fraction, triangles, speck, main }` sorted by volume desc), `looseComponents`
  (`{ volume, fraction, triangles, speck }`, all but the largest) and `looseTriangles` (Float64Array
  triangle soup of every loose component in model coordinates, Å, 9 numbers per triangle).
- `domain/connectors/magnets.js` — magnet entity helpers (`hostLigand`, `magnetWorld`, `createMagnet`,
  `addMagnet`, `addPlanePair`, `removeMagnet`, `toggleMagnetPole`, `magnetUvAt`, `magnetDimensionsMm`),
  checks (`hostSdf`, `magnetSamples`, `checkMagnet`, `magnetStatus`, `checkMagnets`).
  Entity shape: `{ id, host, pos:[x,y,z], axis:[x,y,z], radius, height, pole, uv:[u,v], pair:id|null, outer }`
  (radius/height in Å; pos/axis host/base frame for rec/lig; uv plane basis Å for A/B).
  `toggleMagnetPole` keeps legacy UI semantics: paired magnets flip their partner's pole.
- `domain/connectors/dowel.js` — `dowelPlan(state, runtime)`, `dowelInfo(state, runtime, plan?)` (old `postInfo` shape;
  `volume` in cm³, plus `volumeMm3`), `dowelBaseTris`, `dowelPreviewTris`, `dowelHalfSdfTris(state, runtime, side, plan?)`,
  `dowelHalfTris`, `drillPostHole`, `buildBasePart`.
- `domain/stand/stand.js` — `standPlan(state, runtime)`, `standUp(stand)`, `standKey(state, runtime)`,
  `standMatrix(plan)`. Plan tris are already mm.
- `domain/manufacturing/printers.js` — `PRINTERS` (old map key -> [label, x,y,z]), `DEFAULT_PRINTER`, `NOZZLES`,
  `printerLabel`, `printerBed`, `printerKeyFromLabel`, `fitsBed(dims, bed)`.
- `domain/manufacturing/stl.js` — `encodeSTL(tris, k)` -> Uint8Array, `writeSTL(tris, k)` -> Blob,
  `trianglesFromGeometry(geo)` -> Float64Array.
- `domain/manufacturing/outputs.js` — `OUTPUT` ids are `receptor`, `ligand:0..n-1`, `ligands_all`, `halfA`, `halfB`,
  `stand`, `dowelBase`; exports `outputMetadata(state, runtime, ctx)` (derived output metadata),
  `exportOutput(id, state, runtime, ctx)` -> `{ id, filename, triangles: Float64Array mm, summary, warnings, info }`,
  `fitTag(scale)`, `ligandLabel`, `ligandDims`, `halfDims`.
- `domain/picking.js` — `visibleRec(state, runtime, x,y,z)`, `march(state, runtime, o, dir, which)`.
  With split enabled the receptor field models A clipped `s <= d` plus B clipped original `s >= d`
  translated by `e*n` (`e = aa(view.explode, scale)`): `min(max(sdf(x), s-d), max(sdf(x-e*n), d+e-s))`;
  world-space exploded B occupies `s >= d+e`, consistent with `visibleRec`/`effectiveHalfVisibility`, and
  hit normals come from the original SDF at `x` for A or `x-e*n` for translated B.

## App layer

- `app/state.js` — `createInitialState(nLigands=0)` (RFC section 5 defaults + Round-2 additions
  `view.highlightFragments=false`, `session.gizmoMode='translate'`, `session.showGizmo=true`),
  `defaultLigandFit()`, `PROJECT_FORMAT`, `PROJECT_VERSION`, `PROJECT_FILENAME`.
- `app/store.js` — `createStore(initial)` -> `{ getState, subscribe(fn -> state,changed), update(changed, mutator), replace(next, changed=['all']) }`.
- `app/runtime.js` — `createRuntime(model, sections)`: receptor/ligand `geo` (position/normal/color attributes + index),
  `base` original positions, `normals` original normals, `positions` same array as geo position, `colors` same as geo color,
  `clearance`, `sdf`, `lo/hi/center/radius`, ligand `c`, `poseR/poseT/poseQ`, `tint`, cavity, `insideSamples`.
- `app/derive.js` — `createDeriver()` with `reset(runtime)`, `update(state, changed)` -> derived snapshot,
  `fragments(state, side)` lazy and `ensureFragments(state)` (compute/refresh both sides, cached by key).
  Dependency-key caches: fit (fit slice + showColor), split, magnet checks (seated/check cached without
  view.explode; display world transform rebuilt each update), stand, dowel, outputs, lazy fragments.
  View-only changes (e.g. showBed) reuse cached plans/outputs. `derived.magnets[]` entries now include
  `seatedPos`/`seatedAxis` (no B explode) alongside display `worldPos`/`worldAxis`.
- `app/project.js` — `buildProjectDocument(state, runtime)` (magnet serialization uses seated world
  positions/axes), `applyProjectDocument(state, runtime, data)` (v2 or old `asm-config-1` migration;
  returns new state, validation throws Chinese Errors; v2 ligand entries are matched by name with consumed
  tracking, preferring entry k then first unused same-name entry, else unused entry k), `migrateConfigV1(cfg, model)`.
- `app/actions.js` — `createActions(app)`: `loadBundle(input)`, `selectLigand(k)`, `resetFit()`, `solveFit(mode)`,
  `setSplitPreset(name|x|y|z|flip)`, `flipSplit()`, `addPlanePair(point)`, `addSurfaceMagnet(hit)`, `removeMagnet(id)`,
  `toggleMagnetPole(id)`, `setMagnetPick(mode)` (toggle), `setPick(mode)` (raw set/null),
  `applyProjectDocument(data)`, `buildProjectDocument()`, `exportProject()` ->
  `{ filename:'asm-project.json', mime, json, document, blob }`, `importFiles(...files)` -> result array.
- `app/app.js` — `createApp()` returns `app` with getters `runtime, model, sections, state, derived, ready`,
  `store`, `actions`, `subscribe(fn(state, changed, derived))`, `emit(changed)`, `refresh()`,
  `getSplitPlane() -> {normal:Vector3, d, anchor:Vector3}`, `buildHalf(side, opts)`, `fragments(side)` (alias
  `halfFragments`), `ensureFragments()` (-> `{A,B}`, updates `derived.fragments`, notifies subscribers with
  `changed=['fragments']`), `standPlan()`, `standMatrix()`, `standUp()`, `dowelPlan()`, `dowelInfo()`, `dowelBaseTris()`,
  `dowelPreviewTris()`, `dowelHalfSdfTris(side)`, `exportData(id)`, `march(origin, dir, which)`, `visibleRec(x,y,z)`.

## Notes

- `app.exportData(id).triangles` is always a `Float64Array` in millimetres; pass it to `writeSTL(tris, 1)`.
  Filenames preserve legacy patterns (`receptor_<slug>_fit_<xx>mm-per-A.stl`, `ligand_<slug>_...`,
  `ligands_all_...`, `receptor_<slug>_halfA[_holes][_post][_facedown]_...`, `stand_fit_...`,
  `post_base_dia<d>_depth<d>_fit_...`).
- `loadBundle` resets project/session/view (printer/nozzle/bed preference is kept, like old resetState) and
  seeds split az/el from `model.splitPresets[0]` when present (old model.setModel parity).
- `applyProjectDocument` resets project slices, preserves non-serialized session/view fields (imports, panel,
  pickMode, opacity/visibility toggles), preserves per-entity magnet dimensions and ids, restores A/B pairs by uv
  matching (0.05 A), and treats the split plane as absolute `normal + d_mm` (offset relative to selected ligand).
- `derived.magnets` entries include `{ id, host, hostLigand, worldPos, worldAxis, seatedPos, seatedAxis, check, status, repel, pairId, pole, radius, height, outer }`;
  `worldPos/worldAxis` are the display transform (including B-half explode), `seatedPos/seatedAxis` the
  assembled/seated transform (no explode) used by project serialization and magnet JSON export;
  `status` is the individual magnet check status; UI can combine pair statuses/repel as before.
- `effectiveHalfVisibility(state)` is also exported from `domain/split/split.js` for scene adapters; picking
  (`domain/picking.js:visibleRec`, inherited by `march`) uses it so `view.viewMode` halfA/halfB restricts
  receptor and picking visibility consistently.
- Decoder validation failures and project apply failures throw Error with Chinese user-facing messages.
- `derived.outputs` entries: `{ id, label, kind, available, reason, dims:[x,y,z] mm, volume: mm^3, fitsBed }`.

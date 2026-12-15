# Frontend domain / app API notes (v2 refactor)

Pure domain modules live in `web/src/domain/` (no DOM, no scene, no globals). The app layer
lives in `web/src/app/` (state, store, runtime, derive, project, actions, composition).
All old numerical algorithms were ported 1:1 from `web/src/core/`.

## Domain modules

- `domain/units.js` — `DEG, clamp, smooth, num, sgn, slug, V3, AX, mm(a, scale), aa(m, scale), toVector3, toArray3, normalizeArray3`.
- `domain/palette.js` — `COLORS` (receptor/ligand clearance ramp, ligand tints and `COLORS.mono` neutral
  sculpt colour for the `mono` view colour mode), `FRAGMENT_COLOR = '#ff7a45'`.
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
  `fitLigand(...)`, `resolveColorMode(view)` (`clearance`/`part`/`mono` from `view.colorMode`; invalid or
  missing defaults to `clearance`; `showColor` is ignored completely), `colorLigand(lig, receptor, scale, target,
  pocketOffset, colorMode, clearanceOverride?)` (colorMode string only; override is an adjusted signed clearance
  array in Å), `updateFit(runtime, state)` -> `{ minClear, tight, contact, buried, ligands, trim }`,
  `solveFitPlan(runtime, state, mode)` (does not mutate state; deep-copies per-ligand trim; the trim-mode
  branch is selected by the selected ligand's `trim.enabled`, otherwise the normal fit loop runs even if
  other ligands are trimmed; returns final offsets/stats).
  With no enabled ligand trim `updateFit` runs the exact legacy pipeline (bit-identical
  positions/normals/colors/stats), cancels `runtime.trimCorrection` (sets null) and restores receptor normals
  after a previous trim pass.
  Color modes: `clearance` heat-map, `part` receptor neutral + ligand tint, `mono` both `COLORS.mono`.
- `domain/fit/trim.js` — local trim deformation. Constants: `TRIM_DEFAULTS={enabled:false,receptorShare:0.5,fillet:1.5}`,
  `TRIM_FILTER_ITERATIONS_CAP=12`, `TRIM_SAFETY_MM=0.12`, `TRIM_STATS_MARGIN_MM=0.10` (receptor colour margin). Exports
  `buildAdjacency(geo)` (CSR unique mesh edges + `avgEdge`), `getAdjacency(entity)` (cached on
  `entity.trimAdjacency` keyed by geometry), `smoothingIterations(filletMm, avgEdgeMm)`, `diffuseField(raw,
  adjacency, iterations)` (graph diffusion with obstacle `u >= raw`), `trimCorrectionAt(runtime,x,y,z)` and
  `applyTrim(runtime, state, ligSdfAt?)` -> `{ active, receptorVertices, ligandVertices, maxReceptorMm,
  maxLigandMm, ligands, receptorClearance, ligandClearance }` where each `ligands[k]` is
  `{ active, receptorShare, fillet, receptorVertices, ligandVertices, maxReceptorMm, maxLigandMm }`.
  Trim is per ligand: `fit.ligands[k].trim` (defaults `TRIM_DEFAULTS` if missing); only enabled ligands trim,
  each with its own `receptorShare`/`fillet`.
  Algorithm: computes fitted base positions/normals; `targetA = aa(fit.target, scale) +
  max(aa(TRIM_SAFETY_MM, scale), TRIM_SAFETY_MM)` (safety margin so real mesh clearance clears the target);
  for each enabled ligand, raw ligand displacement solves `rec.sdf(p - d*nL) + dR = clL +
  (1-share_k)*needL` along the inward fitted normal; its receptor raw displacement solves
  `ligSdfAt(ligand, fitState, scale, q - d*nR) = clR + share_k*needR` along the inward receptor normal
  (bisection with bracket expansion and linear fallback). Each enabled ligand's receptor raw field is
  smoothed separately with that ligand's fillet using receptor adjacency, and the final receptor displacement
  is the per-vertex max across enabled ligands (first enabled contribution copied exactly); ligand fields are
  smoothed per enabled ligand with their own fillet; disabled ligands get zero ligand displacement and
  contribute no receptor displacement. If no ligand is enabled, geometry is not mutated and the disabled
  summary is returned. Displacement is along inward normals, rendered vertex normals are recomputed from
  deformed triangles (base `normals` untouched).
  Receptor correction field: `runtime.trimCorrection = { origin:[x,y,z], h, dims:[nx,ny,nz], values:Float32Array }`
  aligned with `runtime.receptor.sdf` grid (`origin/h/dims` equal the receptor SDF origin/h/dims; values length
  `nx*ny*nz`, Å), built by trilinear splatting the receptor vertex displacements along each moved normal
  segment then local normalized diffusion; while any ligand trim is active it is always an object (all-zero
  values when enabled ligands have receptorShare 0 / no receptor vertex moves) and is `null` when trim is
  disabled/inactive and cleared on disable. `trimCorrectionAt(runtime,x,y,z)` trilinearly samples that grid and
  returns a non-negative Å correction to add to the original receptor SDF: effective trimmed receptor SDF =
  `runtime.receptor.sdf.at(x,y,z) + aa(fit.pocketOffset, scale) + trimCorrectionAt(runtime,x,y,z)` (the pocket
  offset is still added separately, as before); it returns 0 when inactive/disabled, outside the grid, or when
  there is no correction. For dowel SDF export, use the same additive correction with the raw receptor SDF
  value and pocket offset.
  Conservative stats/colours: a per-ligand internal correction field is built analogously on the ligand SDF
  grid. For each ligand vertex, `approx = rec.sdf.at(trimmedLigandPos) + dR + trimCorrectionAt(runtime,
  trimmedLigandPos)`. If the vertex is trim-affected (`uL > 0 || trimCorrectionAt > 0`), reported clearance is
  `min(approx, fit.target/scale)`: when the approximation exceeds the fit target it is capped at the target in
  Å, otherwise the conservative approximation is kept. Unaffected vertices keep `approx` as the raw clearance
  unchanged (so non-interfering ligands keep their exact raw stats); non-trimmed ligands near another
  ligand's receptor trim use the combined correction field as usual. `TRIM_STATS_MARGIN_MM` (0.10) is still
  used for receptor clearance colours, which remain conservative: effective trimmed-ligand SDF
  (`evalEffectiveLigSdf` = original `ligSdfAt` at the trimmed receptor vertex + scale * ligand correction
  field) minus `max(aa(TRIM_STATS_MARGIN_MM, scale), TRIM_STATS_MARGIN_MM)`. `derived.fit.trim` summary shape:
  `{ active, receptorVertices, ligandVertices, maxReceptorMm, maxLigandMm, ligands:[{ active, receptorShare,
  fillet, receptorVertices, ligandVertices, maxReceptorMm, maxLigandMm }] }` (top-level fields aggregate:
  combined `uR > 1e-4 Å` count, sum of ligand counts, combined receptor max, max ligand max; per-ligand
  `receptorVertices`/`maxReceptorMm` are that ligand's own contribution and zero when inactive).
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

- `app/state.js` — `createInitialState(nLigands=0)` (RFC v2/round2 defaults + Round-3 additions:
  per-ligand `fit.ligands[k].trim={enabled:false,receptorShare:0.5,fillet:1.5}` with no top-level
  `fit.trim`, `connectors.dowel` adds
  `az:0, el:90, axis:'com', offU:0, offV:0`, `view.colorMode='clearance'` (`showColor` removed),
  `view.projection='perspective'`, `view.autoRotate=false`, `session.panel='import'`, plus Round-2
  `view.highlightFragments=false`, `session.gizmoMode='translate'`, `session.showGizmo=true`),
  `defaultLigandFit()` (includes `trim:{enabled:false,receptorShare:0.5,fillet:1.5}`), `PROJECT_FORMAT`,
  `PROJECT_VERSION`, `PROJECT_FILENAME`.
- `app/store.js` — `createStore(initial)` -> `{ getState, subscribe(fn -> state,changed), update(changed, mutator), replace(next, changed=['all']) }`.
- `app/runtime.js` — `createRuntime(model, sections)`: receptor/ligand `geo` (position/normal/color attributes + index),
  `base` original positions, `normals` original normals, `positions` same array as geo position, `colors` same as geo color,
  `clearance`, `sdf`, `lo/hi/center/radius`, ligand `c`, `poseR/poseT/poseQ`, `tint`, cavity, `insideSamples`.
  `runtime.trimCorrection` is created/updated by active per-ligand trim (`{origin,h,dims,values}` aligned with
  the receptor SDF grid, zero-valued when no enabled ligand contributes receptor displacement) and set to
  null when trim is disabled/inactive.
- `app/derive.js` — `createDeriver()` with `reset(runtime)`, `update(state, changed)` -> derived snapshot,
  `fragments(state, side)` lazy and `ensureFragments(state)` (compute/refresh both sides, cached by key).
  Dependency-key caches: fit (fit slice + each ligand's trim fields + `view.colorMode`; `showColor` ignored),
  split, magnet checks (seated/check cached without view.explode; display world transform rebuilt each
  update), stand/dowel (new orientation fields; trimKey includes `fit.target` + all ligands' trim fields),
  outputs, lazy fragments keyed by generation, split plane/anchor/selection, fit scale/target/pocketOffset,
  and every ligand `{scale, offset, pose.t, pose.r, trim fields}` so `ensureFragments` invalidates on any
  ligand fit/trim change. `defaultTrimSummary` returns aggregate zeros plus a `ligands` array built from
  each state ligand's trim settings.
  View-only changes (e.g. showBed) reuse cached plans/outputs. `derived.magnets[]` entries now include
  `seatedPos`/`seatedAxis` (no B explode) alongside display `worldPos`/`worldAxis`.
- `app/project.js` — `buildProjectDocument(state, runtime)` (magnet serialization uses seated world
  positions/axes; writes per-ligand `fit.ligands[k].trim {enabled,receptor_share,fillet_mm}` with no
  top-level `fit.trim`, and dowel `az_deg,el_deg,axis,offset_u_mm,offset_v_mm`),
  `applyProjectDocument(state, runtime, data)` (v2 or old `asm-config-1` migration; returns new state,
  validation throws Chinese Errors; v2 ligand entries are matched by name with consumed tracking, preferring
  entry k then first unused same-name entry, else unused entry k; per-ligand trim is read/clamped; backward
  compatibility: old v2 top-level `fit.trim` applies to ligand entries lacking `trim`, while a present
  per-ligand `trim` object wins; old documents without trim default to disabled/0.5/1.5 per ligand and dowel
  orientation to 0/90/com/0/0; clamps per-ligand share 0..1, fillet 0..5, az 0..360, el -90..90, offsets ±60;
  preserves non-serialized `view.colorMode/projection/autoRotate` and session import style fields),
  `migrateConfigV1(cfg, model)` (gives every ligand default trim and no top-level `fit.trim`).
- `app/actions.js` — `createActions(app)`: `loadBundle(input)` (resets state and sets `session.panel='fit'`),
  `selectLigand(k)`, `resetFit()` (resets pocketOffset, per-ligand scale/offset and each ligand's trim to
  defaults, removes any legacy top-level `fit.trim`, keeps pose),
  `solveFit(mode)`, `setSplitPreset(name|x|y|z|flip)`, `flipSplit()`, `addPlanePair(point)`,
  `addSurfaceMagnet(hit)`, `removeMagnet(id)`, `toggleMagnetPole(id)`, `setMagnetPick(mode)` (toggle),
  `setPick(mode)` (raw set/null), `applyProjectDocument(data)`, `buildProjectDocument()`,
  `exportProject()` -> `{ filename:'asm-project.json', mime, json, document, blob }`,
  `importFiles(...files)` -> result array; import records include style defaults
  `color` (`IMPORT_PALETTE[(id-1)%6]`), `opacity:1`, `wireframe:false` (material colour matches `color`).
- `app/app.js` — `createApp()` returns `app` with getters `runtime, model, sections, state, derived, ready`,
  `store`, `actions`, `subscribe(fn(state, changed, derived))`, `emit(changed)`, `refresh()`,
  `getSplitPlane() -> {normal:Vector3, d, anchor:Vector3}`, `buildHalf(side, opts)`, `fragments(side)` (alias
  `halfFragments`), `ensureFragments()` (-> `{A,B}`, updates `derived.fragments`, notifies subscribers with
  `changed=['fragments']`), `standPlan()`, `standMatrix()`, `standUp()`, `dowelPlan()`, `dowelMatrix()`
  (base-frame -> model coordinates matrix from `domain/connectors/dowel.js` export, null when no dowel plan),
  `dowelInfo()`, `dowelBaseTris()`,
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
- `derived.fit.trim` summary: `{ active, receptorVertices, ligandVertices, maxReceptorMm, maxLigandMm, ligands:[{ active, receptorShare, fillet, receptorVertices, ligandVertices, maxReceptorMm, maxLigandMm }] }`;
  counts are vertices displaced >1e-4 Å and max values are mm (per-ligand receptor fields are that ligand's
  own smoothed contribution; top-level fields aggregate combined max/union/sum). Derivation fitKey includes
  each ligand's trim fields and `view.colorMode` only (`showColor` ignored), dowelKey includes dowel
  `az/el/axis/offU/offV` and `trimKey` (`fit.target` + all ligand trim fields), and stand/fragments keys
  also include per-ligand trim because trimmed geometry feeds them.
- Round-3 trim accuracy (6W63 fixture, Node headless, target 0.2 mm): with safety 0.12 mm the actual
  triangle-mesh minimum clearance is 0.2286 mm (share 0, fillet 0/1.5), 0.2414/0.2462 mm (share 0.5) and
  0.2164/0.2311 mm (share 1) — all >= target. Target-capped affected-vertex stats are 0.2000/0.2000 mm
  (share 0), 0.2000/0.2000 mm (share 0.5) and 0.1568/0.1592 mm (share 1), all <= actual mesh clearance;
  default share 0.5 fillet 1.5 reports `minClear=0.2000 mm`, `tight=0`, `contact=0.8414186710150836`,
  `buried=0.8801467590705259` (UI `fitState` = ok / 可装配). Trim update timing is ~80–135 ms (first/cold
  ~110–135 ms, repeated edits ~45–55 ms with cached adjacency); reverse disable restores
  positions/colours/normals/exports bit-identically and clears `runtime.trimCorrection`.

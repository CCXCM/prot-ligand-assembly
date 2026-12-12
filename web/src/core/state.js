// Session settings. S and stats are the only mutable objects besides ctx.js.
export const PRINTERS = {
  a1mini: ['A1 mini', 180, 180, 180],
  a1: ['A1 / P1S / X1C', 256, 256, 256],
  ender3: ['Ender-3 系列', 220, 220, 250],
  k1: ['Creality K1', 220, 220, 250],
  mk4: ['Prusa MK4', 250, 210, 220],
  custom: ['自定义', 200, 200, 200],
};

const ligandDefaults = () => ({ scale: 1, offset: 0, pose: { t: [0, 0, 0], r: [0, 0, 0] } });

function defaults() {
  return {
    scale: 1.0,            // mm per angstrom
    target: 0.2,           // wanted clearance, mm
    pocketOffset: 0,       // receptor surface moved inwards, mm
    ligands: [],           // per ligand: scale, offset (mm) and manual pose { t: mm, r: degrees }
    sel: 0,                // the ligand the sliders and the split plane refer to
    recOpacity: 0.38, ligOpacity: 1,
    showRec: true, showLig: [], showCav: false, showMag: true,
    showColor: true, showBed: true, showAxes: true, wire: false,
    holeDepth: 2.0, holeGap: 0.15, holes: true, faceDown: true,   // magnet pockets in the exported halves
    // anchor: the point the plane's offset is measured from (angstrom), null = the selected ligand's centre
    split: { on: false, az: 0, el: 0, off: 0, anchor: null, explode: 0, showA: true, showB: true },
    // shape-matched display stand (a separate printed part); el = 90 means the model +Z is up
    stand: { on: false, type: 'shape', az: 0, el: 90, axis: 'com', offU: 0, offV: 0, platFrac: 0.5, lift: 15, baseH: 3, baseR: 34, stemD: 14, supportR: 30, supportT: 3, clearance: 0.35, smooth: 2,
      post: { dia: 6, depth: 3, gap: 0.15, baseDia: 44, baseThk: 3 } },
    magD: 5, magH: 2, pick: null,
    printer: 'a1mini', nozzle: 0.4, bed: [180, 180, 180],
    magnets: [], nextMag: 1, imports: [], nextImp: 1,
  };
}

export const S = defaults();
// minClear is the worst clearance over all ligands; tight / contact / buried are the selected ligand's;
// lig[k] holds the same numbers per ligand.
export const stats = { minClear: 0, tight: 0, contact: 0, buried: 0, fracA: 0.5, lig: [] };

// Back to the state of a freshly loaded model, without replacing the S / stats objects.
// The printer choice is a user preference, not part of the model session, so it survives a reload.
export function resetState(nLigands = 0) {
  const keep = { printer: S.printer, nozzle: S.nozzle, bed: S.bed.slice() };
  Object.assign(S, defaults());
  S.printer = keep.printer; S.nozzle = keep.nozzle; S.bed = keep.bed;
  S.ligands = Array.from({ length: nLigands }, ligandDefaults);
  S.showLig = Array(nLigands).fill(true);
  Object.assign(stats, { minClear: 0, tight: 0, contact: 0, buried: 0, fracA: 0.5, lig: [] });
}
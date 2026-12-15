// Frontend state contract (RFC section 5): project (serializable), session and view (not serialized).
export const PROJECT_FORMAT = 'asm-project';
export const PROJECT_VERSION = 2;
export const PROJECT_FILENAME = 'asm-project.json';

export function defaultLigandFit() {
  return {
    scale: 1, offset: 0, pose: { t: [0, 0, 0], r: [0, 0, 0] },
    trim: { enabled: false, receptorShare: 0.5, fillet: 1.5 },
  };
}

/** Create the canonical initial state for a model with nLigands ligands. */
export function createInitialState(nLigands = 0) {
  const n = Math.max(0, Math.round(Number(nLigands) || 0));
  return {
    project: {
      fit: {
        scale: 1.0, target: 0.2, pocketOffset: 0,
        ligands: Array.from({ length: n }, () => defaultLigandFit()),
      },
      split: { enabled: false, az: 0, el: 0, offset: 0, anchor: null },
      connectors: {
        magnet: { diameter: 5, thickness: 2, holeDepth: 2, holeGap: 0.15, holesEnabled: true },
        magnets: [],
        dowel: {
          enabled: false, az: 0, el: 90, axis: 'com', offU: 0, offV: 0,
          diameter: 6, depth: 3, gap: 0.15, baseDiameter: 44, baseThickness: 3,
        },
      },
      stand: {
        enabled: false, az: 0, el: 90, axis: 'com', offU: 0, offV: 0,
        platFrac: 0.5, lift: 15, baseH: 3, baseR: 34, stemD: 14,
        supportR: 30, supportT: 3, clearance: 0.35, smooth: 2,
      },
      manufacturing: { printer: 'a1mini', nozzle: 0.4, bed: [180, 180, 180], faceDown: true },
    },
    session: {
      selectedLigand: 0, panel: 'import', pickMode: null,
      gizmoMode: 'translate', showGizmo: true,
      imports: [], nextImportId: 1, nextMagnetId: 1,
    },
    view: {
      recOpacity: 0.38, ligOpacity: 1,
      showRec: true, showLig: Array.from({ length: n }, () => true), showCav: false, showMag: true,
      colorMode: 'clearance', projection: 'perspective', autoRotate: false,
      showBed: true, showAxes: true, wire: false,
      viewMode: 'assembly', explode: 0, showA: true, showB: true, highlightFragments: false,
    },
  };
}

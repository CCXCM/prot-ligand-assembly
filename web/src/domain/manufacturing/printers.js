// Printer presets and bed-fit helpers (shared by output metadata and project manufacturing).
export const PRINTERS = {
  a1mini: ['A1 mini', 180, 180, 180],
  a1: ['A1 / P1S / X1C', 256, 256, 256],
  ender3: ['Ender-3 系列', 220, 220, 250],
  k1: ['Creality K1', 220, 220, 250],
  mk4: ['Prusa MK4', 250, 210, 220],
  custom: ['自定义', 200, 200, 200],
};
export const DEFAULT_PRINTER = 'a1mini';
export const NOZZLES = [0.2, 0.4, 0.6];

export function printerLabel(key) {
  const p = PRINTERS[key] || PRINTERS[DEFAULT_PRINTER];
  return p[0];
}

export function printerBed(key) {
  const p = PRINTERS[key] || PRINTERS[DEFAULT_PRINTER];
  return p.slice(1);
}

export function printerKeyFromLabel(label) {
  return Object.keys(PRINTERS).find((key) => PRINTERS[key][0] === label) || null;
}

// Can a part with bounding-box dimensions [x,y,z] (mm) be printed on the bed (sorted outer sizes)?
export function fitsBed(dims, bed) {
  const a = dims.map((x) => x).sort((x, y) => y - x);
  const b = bed.slice(0, 3).sort((x, y) => y - x);
  return a[0] <= b[0] && a[1] <= b[1] && a[2] <= b[2];
}

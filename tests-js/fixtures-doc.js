// Legacy asm-config-1 document used by project/migration tests (not a test file).
export const projectDoc = {
  v1: {
    format: 'asm-config-1',
    created: '2026-01-01T00:00:00.000Z',
    scale_mm_per_angstrom: 1,
    target_clearance_mm: 0.2,
    fit: { ligand_scale: 0.9, ligand_offset_mm: 0.3, pocket_offset_mm: 0.4 },
    pose: { translate_mm: [1, 0, 0], rotate_deg: [0, 0, 30] },
    ligands: [
      { name: 'X77', scale: 0.9, offset: 0.3, pose: { translate_mm: [1, 0, 0], rotate_deg: [0, 0, 30] } },
      { name: 'SPH', scale: 1, offset: 0, pose: { translate_mm: [0, 0, 0], rotate_deg: [0, 0, 0] } },
    ],
    selected: 0,
    stand: {
      enabled: true, type: 'post', az_deg: 10, el_deg: 80, axis: 'mid',
      post: { dia_mm: 8, depth_mm: 4, gap_mm: 0.2, base_dia_mm: 50, base_thk_mm: 4 },
      offset_x_mm: 2, offset_y_mm: 3, platform_frac: 0.4, smooth_mm: 1, lift_mm: 20,
      base_height_mm: 4, base_radius_mm: 40, stem_diameter_mm: 16,
      support_radius_mm: 32, support_thickness_mm: 4, clearance_mm: 0.3,
    },
    holes: { depth_mm: 3, gap_mm: 0.2, enabled: false, face_down: false },
    split: { enabled: true, normal: [1, 0, 0], d_mm: 3.0418, explode_mm: 5 },
    ligand_centroid_angstrom: [1, 2, 3],
    magnets: [
      { id: 1, host: 'A', center_mm: [3.0418, 2.2191, 18.9278], axis: [1, 0, 0], diameter_mm: 6, thickness_mm: 3, pole: -1 },
      { id: 2, host: 'B', center_mm: [3.0418, 2.2191, 18.9278], axis: [1, 0, 0], diameter_mm: 6, thickness_mm: 3, pole: 1 },
      { id: 3, host: 'rec', center_mm: [10, 10, 10], axis: [0, 0, 1], diameter_mm: 5, thickness_mm: 2, pole: 1 },
      { id: 4, host: 'lig:1', center_mm: [-23.0775, -3.1932, 12.3243], axis: [0, 0, 1], diameter_mm: 5, thickness_mm: 2, pole: 1 },
    ],
    printer: { model: 'Ender-3 系列', bed_mm: [220, 220, 250], nozzle_mm: 0.6 },
  },
};

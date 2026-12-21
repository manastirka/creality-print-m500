export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Sermoon M500 build volume half-extents (510 x 510 x 610 mm). */
export const BED_WIDTH = 510;
export const BED_DEPTH = 510;
export const BUILD_HEIGHT = 610;
export const BED_HALF_X = BED_WIDTH / 2; // 255
export const BED_HALF_Y = BED_DEPTH / 2; // 255

/**
 * Right-handed coordinate conversion (det = +1, preserves triangle winding):
 * Three.js (Y-up, center of bed at origin):
 *   tx in [-255, +255] -> left to right
 *   ty in [0, 610]     -> bottom to top
 *   tz in [-255, +255] -> back (-255) to front (+255)
 *
 * Sermoon M500 printer G-code space (Z-up, front-left corner at (0,0,0)):
 *   px in [0, 510]     -> left to right
 *   py in [0, 510]     -> front (0) to back (510)
 *   pz in [0, 610]     -> bottom to top
 */
export function threeToPrinter(tx: number, ty: number, tz: number): Vec3 {
  return {
    x: tx + BED_HALF_X,
    y: BED_HALF_Y - tz,
    z: ty,
  };
}

export function printerToThree(px: number, py: number, pz: number): Vec3 {
  return {
    x: px - BED_HALF_X,
    y: pz,
    z: BED_HALF_Y - py,
  };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

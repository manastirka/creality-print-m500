import { pointInContours, type BBox2, type Contour2, type Seg2 } from './polygonOps.ts';
import type { SupportPlacement, SupportType } from '../types/slicer.ts';

export interface SupportGridResult {
  /** For each layer index L, array of zigzag support segments */
  supportSegmentsByLayer: Seg2[][];
  /** Total estimated support volume cells */
  supportCellCount: number;
}

/**
 * Compact 2D occupancy grid across all layers to detect overhangs and generate
 * either Normal zigzag supports or tapered Tree support columns/branches.
 */
export function generateSupports(
  layersContours: Contour2[][],
  bbox: BBox2,
  layerHeight: number,
  overhangAngleDeg: number,
  supportDensity: number,
  supportType: SupportType,
  placement: SupportPlacement
): SupportGridResult {
  const layerCount = layersContours.length;
  const empty = Array.from({ length: layerCount }, () => [] as Seg2[]);
  if (layerCount < 2 || !Number.isFinite(bbox.minX)) {
    return { supportSegmentsByLayer: empty, supportCellCount: 0 };
  }

  const width = Math.max(4, bbox.maxX - bbox.minX);
  const depth = Math.max(4, bbox.maxY - bbox.minY);
  const cellSize = Math.max(2.5, Math.max(width, depth) / 110);
  const nx = Math.min(120, Math.ceil(width / cellSize));
  const ny = Math.min(120, Math.ceil(depth / cellSize));
  const totalCells = nx * ny;

  // Occupancy bitmask per layer
  const occ: Uint8Array[] = new Array(layerCount);
  for (let L = 0; L < layerCount; L++) {
    const grid = new Uint8Array(totalCells);
    const contours = layersContours[L];
    if (contours.length > 0) {
      for (let iy = 0; iy < ny; iy++) {
        const py = bbox.minY + (iy + 0.5) * cellSize;
        for (let ix = 0; ix < nx; ix++) {
          const px = bbox.minX + (ix + 0.5) * cellSize;
          if (pointInContours(px, py, contours)) {
            grid[iy * nx + ix] = 1;
          }
        }
      }
    }
    occ[L] = grid;
  }

  // Overhang detection: cell occupied on L, not supported within reach on L-1
  const tanAngle = Math.tan((Math.max(15, Math.min(80, overhangAngleDeg)) * Math.PI) / 180);
  const maxSelfSupportCells = Math.max(0, Math.floor((layerHeight * tanAngle) / cellSize));
  const reach = Math.max(1, maxSelfSupportCells + 1);

  const supportMask: Uint8Array[] = Array.from({ length: layerCount }, () => new Uint8Array(totalCells));
  let supportCellCount = 0;

  for (let L = layerCount - 1; L >= 1; L--) {
    const cur = occ[L];
    const prev = occ[L - 1];
    const supBelow = supportMask[L - 1];
    const supHere = supportMask[L];

    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const idx = iy * nx + ix;
        // Propagate support straight down, stopping at model if everywhere else touching buildplate only
        if (supHere[idx] === 1 && prev[idx] === 0) {
          supBelow[idx] = 1;
        }
        // Detect fresh overhang cell at layer L (keep 1-layer Z clearance gap below overhang)
        if (cur[idx] === 1) {
          let supported = prev[idx] === 1;
          if (!supported) {
            outer: for (let dy = -reach; dy <= reach; dy++) {
              const jy = iy + dy;
              if (jy < 0 || jy >= ny) continue;
              for (let dx = -reach; dx <= reach; dx++) {
                const jx = ix + dx;
                if (jx < 0 || jx >= nx) continue;
                if (prev[jy * nx + jx] === 1) {
                  supported = true;
                  break outer;
                }
              }
            }
          }
          if (!supported && L >= 2) {
            // Leave Z-gap at L-1, start column at L-2
            if (occ[L - 2][idx] === 0) {
              supportMask[L - 2][idx] = 1;
            }
          }
        }
      }
    }
  }

  // If touching buildplate only, drop columns that land on model surface
  if (placement === 'touching_buildplate') {
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const idx = iy * nx + ix;
        let blocked = false;
        for (let L = 0; L < layerCount; L++) {
          if (occ[L][idx] === 1) {
            blocked = true;
          }
          if (blocked) {
            supportMask[L][idx] = 0;
          }
        }
      }
    }
  }

  const out: Seg2[][] = Array.from({ length: layerCount }, () => []);
  const stride = Math.max(1, Math.round(100 / Math.max(10, supportDensity * 3.5)));

  for (let L = 0; L < layerCount; L++) {
    const mask = supportMask[L];
    if (supportType === 'tree') {
      // Tapered tree support rings grouped into sparse clusters
      const cluster = 3;
      const heightRatio = 1 - L / Math.max(1, layerCount);
      const radius = cellSize * (0.45 + heightRatio * 0.45);
      for (let iy = 0; iy < ny; iy += cluster) {
        for (let ix = 0; ix < nx; ix += cluster) {
          let active = 0;
          let sumX = 0;
          let sumY = 0;
          for (let dy = 0; dy < cluster && iy + dy < ny; dy++) {
            for (let dx = 0; dx < cluster && ix + dx < nx; dx++) {
              if (mask[(iy + dy) * nx + (ix + dx)] === 1) {
                active++;
                sumX += bbox.minX + (ix + dx + 0.5) * cellSize;
                sumY += bbox.minY + (iy + dy + 0.5) * cellSize;
              }
            }
          }
          if (active > 0) {
            supportCellCount += active;
            const cx = sumX / active;
            const cy = sumY / active;
            const sides = 8;
            for (let k = 0; k < sides; k++) {
              const a1 = (k * Math.PI * 2) / sides;
              const a2 = ((k + 1) * Math.PI * 2) / sides;
              out[L].push({
                x1: cx + Math.cos(a1) * radius,
                y1: cy + Math.sin(a1) * radius,
                x2: cx + Math.cos(a2) * radius,
                y2: cy + Math.sin(a2) * radius,
              });
            }
          }
        }
      }
    } else {
      // Normal grid/zigzag horizontal strips merged across contiguous active cells
      const horizontal = L % 2 === 0;
      if (horizontal) {
        for (let iy = 0; iy < ny; iy += stride) {
          let startX: number | null = null;
          const py = bbox.minY + (iy + 0.5) * cellSize;
          for (let ix = 0; ix <= nx; ix++) {
            const on = ix < nx && mask[iy * nx + ix] === 1;
            if (on) supportCellCount++;
            if (on && startX === null) {
              startX = bbox.minX + ix * cellSize;
            } else if (!on && startX !== null) {
              const endX = bbox.minX + ix * cellSize;
              if (endX - startX > 0.8) {
                out[L].push({ x1: startX, y1: py, x2: endX, y2: py });
              }
              startX = null;
            }
          }
        }
      } else {
        for (let ix = 0; ix < nx; ix += stride) {
          let startY: number | null = null;
          const px = bbox.minX + (ix + 0.5) * cellSize;
          for (let iy = 0; iy <= ny; iy++) {
            const on = iy < ny && mask[iy * nx + ix] === 1;
            if (on) supportCellCount++;
            if (on && startY === null) {
              startY = bbox.minY + iy * cellSize;
            } else if (!on && startY !== null) {
              const endY = bbox.minY + iy * cellSize;
              if (endY - startY > 0.8) {
                out[L].push({ x1: px, y1: startY, x2: px, y2: endY });
              }
              startY = null;
            }
          }
        }
      }
    }
  }

  return { supportSegmentsByLayer: out, supportCellCount };
}

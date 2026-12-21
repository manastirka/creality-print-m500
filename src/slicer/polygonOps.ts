import type { InfillPattern } from '../types/slicer.ts';

export interface Pt2 {
  x: number;
  y: number;
}

export interface Seg2 {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface BBox2 {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface Contour2 {
  points: Pt2[];
  area: number; // > 0 CCW outer, < 0 CW hole
  isHole: boolean;
  bbox: BBox2;
}

export function polygonSignedArea(pts: Pt2[]): number {
  let area = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    area += (pts[j].x + pts[i].x) * (pts[j].y - pts[i].y);
  }
  return -area * 0.5;
}

export function computeLoopBBox(pts: Pt2[]): BBox2 {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY };
}

/**
 * Slices flat world-space triangles (printer coords, 9 floats/tri) against horizontal plane Z.
 * Offsets plane by +1e-4 to avoid coplanar degeneracy on box tops/bottoms.
 */
export function sliceTrianglesAtZ(triangles: Float32Array, z: number): Seg2[] {
  const zp = z + 1e-4;
  const segs: Seg2[] = [];

  for (let i = 0; i < triangles.length; i += 9) {
    const z0 = triangles[i + 2];
    const z1 = triangles[i + 5];
    const z2 = triangles[i + 8];

    const minZ = Math.min(z0, z1, z2);
    const maxZ = Math.max(z0, z1, z2);
    if (maxZ < zp || minZ > zp) continue;

    const pts: Pt2[] = [];
    const edges: [number, number][] = [
      [0, 3],
      [3, 6],
      [6, 0],
    ];

    for (const [aOff, bOff] of edges) {
      const za = triangles[i + aOff + 2];
      const zb = triangles[i + bOff + 2];
      if ((za < zp && zb >= zp) || (zb < zp && za >= zp)) {
        const t = (zp - za) / (zb - za);
        pts.push({
          x: triangles[i + aOff] + t * (triangles[i + bOff] - triangles[i + aOff]),
          y: triangles[i + aOff + 1] + t * (triangles[i + bOff + 1] - triangles[i + aOff + 1]),
        });
      }
    }

    if (pts.length === 2) {
      const dx = pts[1].x - pts[0].x;
      const dy = pts[1].y - pts[0].y;
      if (dx * dx + dy * dy > 1e-6) {
        segs.push({ x1: pts[0].x, y1: pts[0].y, x2: pts[1].x, y2: pts[1].y });
      }
    }
  }
  return segs;
}

function perpDistSq(p: Pt2, a: Pt2, b: Pt2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) {
    return (p.x - a.x) ** 2 + (p.y - a.y) ** 2;
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const px = a.x + t * dx;
  const py = a.y + t * dy;
  return (p.x - px) ** 2 + (p.y - py) ** 2;
}

function simplifyOpen(pts: Pt2[], tolSq: number): Pt2[] {
  if (pts.length <= 2) return pts;
  let maxDist = -1;
  let idx = 0;
  const first = pts[0];
  const last = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const d = perpDistSq(pts[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      idx = i;
    }
  }
  if (maxDist > tolSq) {
    const left = simplifyOpen(pts.slice(0, idx + 1), tolSq);
    const right = simplifyOpen(pts.slice(idx), tolSq);
    return left.slice(0, -1).concat(right);
  }
  return [first, last];
}

export function simplifyClosedLoop(pts: Pt2[], tol = 0.025): Pt2[] {
  if (pts.length <= 4) return pts;
  const mid = Math.floor(pts.length / 2);
  const tolSq = tol * tol;
  const a = simplifyOpen(pts.slice(0, mid + 1), tolSq);
  const b = simplifyOpen(pts.slice(mid).concat([pts[0]]), tolSq);
  const merged = a.slice(0, -1).concat(b.slice(0, -1));
  return merged.length >= 3 ? merged : pts;
}

/**
 * Spatial-hash chains raw slice segments into clean closed contours.
 */
export function chainSegmentsToLoops(segments: Seg2[], snapTol = 0.05): Contour2[] {
  if (segments.length < 3) return [];

  const invTol = 1 / snapTol;
  const key = (x: number, y: number): string =>
    `${Math.round(x * invTol)},${Math.round(y * invTol)}`;

  interface EdgeRef {
    segIdx: number;
    end: 0 | 1; // which endpoint is attached here
  }

  const adj = new Map<string, EdgeRef[]>();
  const addAdj = (k: string, ref: EdgeRef) => {
    const list = adj.get(k);
    if (list) list.push(ref);
    else adj.set(k, [ref]);
  };

  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    addAdj(key(s.x1, s.y1), { segIdx: i, end: 0 });
    addAdj(key(s.x2, s.y2), { segIdx: i, end: 1 });
  }

  const used = new Uint8Array(segments.length);
  const contours: Contour2[] = [];

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const s0 = segments[i];
    const loop: Pt2[] = [{ x: s0.x1, y: s0.y1 }, { x: s0.x2, y: s0.y2 }];
    const startKey = key(s0.x1, s0.y1);
    let curX = s0.x2;
    let curY = s0.y2;

    let guard = 0;
    while (guard++ < segments.length + 5) {
      const curKey = key(curX, curY);
      if (curKey === startKey && loop.length >= 3) break;

      const refs = adj.get(curKey);
      let nextRef: EdgeRef | null = null;
      if (refs) {
        for (const r of refs) {
          if (!used[r.segIdx]) {
            nextRef = r;
            break;
          }
        }
      }

      if (!nextRef) {
        // Fallback nearest unused endpoint within 0.35 mm for slightly non-manifold STLs
        let bestDist = 0.35 * 0.35;
        for (let j = 0; j < segments.length; j++) {
          if (used[j]) continue;
          const cand = segments[j];
          const d1 = (cand.x1 - curX) ** 2 + (cand.y1 - curY) ** 2;
          if (d1 < bestDist) {
            bestDist = d1;
            nextRef = { segIdx: j, end: 0 };
          }
          const d2 = (cand.x2 - curX) ** 2 + (cand.y2 - curY) ** 2;
          if (d2 < bestDist) {
            bestDist = d2;
            nextRef = { segIdx: j, end: 1 };
          }
        }
      }

      if (!nextRef) break;
      used[nextRef.segIdx] = 1;
      const seg = segments[nextRef.segIdx];
      if (nextRef.end === 0) {
        curX = seg.x2;
        curY = seg.y2;
      } else {
        curX = seg.x1;
        curY = seg.y1;
      }
      if (Math.hypot(curX - loop[0].x, curY - loop[0].y) < 0.08 && loop.length >= 3) {
        break;
      }
      loop.push({ x: curX, y: curY });
    }

    if (loop.length >= 3) {
      const simplified = simplifyClosedLoop(loop, 0.03);
      const area = polygonSignedArea(simplified);
      if (Math.abs(area) > 0.25) {
        contours.push({
          points: simplified,
          area,
          isHole: area < 0,
          bbox: computeLoopBBox(simplified),
        });
      }
    }
  }

  // Classify nesting parity accurately (even-odd test on first vertex) so holes are always marked correctly
  for (let i = 0; i < contours.length; i++) {
    const testPt = contours[i].points[0];
    let depth = 0;
    for (let j = 0; j < contours.length; j++) {
      if (i === j) continue;
      if (Math.abs(contours[j].area) <= Math.abs(contours[i].area)) continue;
      if (pointInLoop(testPt.x, testPt.y, contours[j].points)) {
        depth++;
      }
    }
    const shouldBeHole = depth % 2 === 1;
    const isCurrentlyCW = contours[i].area < 0;
    if (shouldBeHole && !isCurrentlyCW) {
      contours[i].points.reverse();
      contours[i].area = -contours[i].area;
    } else if (!shouldBeHole && isCurrentlyCW) {
      contours[i].points.reverse();
      contours[i].area = -contours[i].area;
    }
    contours[i].isHole = shouldBeHole;
  }

  return contours;
}

export function pointInLoop(x: number, y: number, pts: Pt2[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x, yi = pts[i].y;
    const xj = pts[j].x, yj = pts[j].y;
    const intersect = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInContours(x: number, y: number, contours: Contour2[]): boolean {
  let inside = false;
  for (const c of contours) {
    if (x < c.bbox.minX || x > c.bbox.maxX || y < c.bbox.minY || y > c.bbox.maxY) continue;
    if (pointInLoop(x, y, c.points)) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Miter-limited normal offset for a closed polygon.
 * For CCW outer contours: delta < 0 shrinks inward, delta > 0 expands outward (brim/skirt).
 * For CW hole contours: delta < 0 expands hole inward into solid material (toward wall center).
 */
export function offsetPolygon(pts: Pt2[], delta: number): Pt2[] | null {
  const n = pts.length;
  if (n < 3) return null;
  if (Math.abs(delta) < 1e-5) return pts.map((p) => ({ ...p }));

  const out: Pt2[] = [];
  const miterLimit = 3.0;

  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];

    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const l1 = Math.hypot(dx1, dy1);
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const l2 = Math.hypot(dx2, dy2);

    if (l1 < 1e-6 || l2 < 1e-6) continue;

    // Outward normal for CCW polygon is (dy, -dx)
    const nx1 = dy1 / l1, ny1 = -dx1 / l1;
    const nx2 = dy2 / l2, ny2 = -dx2 / l2;

    let bx = nx1 + nx2;
    let by = ny1 + ny2;
    const bLen = Math.hypot(bx, by);
    if (bLen < 1e-5) {
      out.push({ x: curr.x + nx1 * delta, y: curr.y + ny1 * delta });
      continue;
    }
    bx /= bLen;
    by /= bLen;

    const denom = Math.max(0.25, bx * nx1 + by * ny1);
    const miter = Math.min(miterLimit, 1 / denom) * delta;
    out.push({
      x: curr.x + bx * miter,
      y: curr.y + by * miter,
    });
  }

  if (out.length < 3) return null;
  const origArea = polygonSignedArea(pts);
  const newArea = polygonSignedArea(out);
  // Reject collapsed or inverted polygons
  if (Math.sign(origArea) !== Math.sign(newArea) || Math.abs(newArea) < 0.2) {
    return null;
  }
  return out;
}

/**
 * Clips segment (ax, ay) -> (bx, by) against an arbitrary set of contours (including holes)
 * using exact ray-edge intersections and even-odd midpoint parity testing.
 */
export function clipSegmentToContours(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  contours: Contour2[]
): Seg2[] {
  const dx = bx - ax;
  const dy = by - ay;
  if (dx * dx + dy * dy < 1e-8) return [];

  const minSX = Math.min(ax, bx);
  const maxSX = Math.max(ax, bx);
  const minSY = Math.min(ay, by);
  const maxSY = Math.max(ay, by);

  const ts: number[] = [0, 1];

  for (const c of contours) {
    const bb = c.bbox;
    if (maxSX < bb.minX || minSX > bb.maxX || maxSY < bb.minY || minSY > bb.maxY) continue;
    const pts = c.points;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const cx = pts[j].x, cy = pts[j].y;
      const ex = pts[i].x - cx, ey = pts[i].y - cy;

      const denom = dx * ey - dy * ex;
      if (Math.abs(denom) < 1e-9) continue;

      const qx = cx - ax;
      const qy = cy - ay;
      const t = (qx * ey - qy * ex) / denom;
      const u = (qx * dy - qy * dx) / denom;
      if (t > 1e-6 && t < 1 - 1e-6 && u >= 0 && u <= 1) {
        ts.push(t);
      }
    }
  }

  ts.sort((a, b) => a - b);

  // Deduplicate close parameters
  const unique: number[] = [ts[0]];
  for (let i = 1; i < ts.length; i++) {
    if (ts[i] - unique[unique.length - 1] > 1e-5) {
      unique.push(ts[i]);
    }
  }

  const out: Seg2[] = [];
  for (let i = 0; i < unique.length - 1; i++) {
    const t0 = unique[i];
    const t1 = unique[i + 1];
    const tm = (t0 + t1) * 0.5;
    const mx = ax + dx * tm;
    const my = ay + dy * tm;
    if (pointInContours(mx, my, contours)) {
      const x1 = ax + dx * t0;
      const y1 = ay + dy * t0;
      const x2 = ax + dx * t1;
      const y2 = ay + dy * t1;
      if ((x2 - x1) ** 2 + (y2 - y1) ** 2 > 0.04) {
        out.push({ x1, y1, x2, y2 });
      }
    }
  }
  return out;
}

/**
 * Generates unclipped candidate segments covering bbox for rectilinear, grid, gyroid,
 * honeycomb, cubic, or lightning infill patterns.
 */
export function generateInfillCandidates(
  bbox: BBox2,
  spacing: number,
  pattern: InfillPattern,
  layerIndex: number,
  layerZ: number
): Seg2[] {
  const s = Math.max(0.45, spacing);
  const segs: Seg2[] = [];
  const pad = s * 0.5;
  const x0 = bbox.minX - pad;
  const x1 = bbox.maxX + pad;
  const y0 = bbox.minY - pad;
  const y1 = bbox.maxY + pad;
  const w = x1 - x0;
  const h = y1 - y0;
  const span = w + h;

  const pushDiagonal = (dir: 1 | -1, step: number, phase = 0) => {
    for (let d = -span + phase; d <= span; d += step) {
      if (dir === 1) {
        segs.push({ x1: x0 + d, y1: y0, x2: x0 + d + h, y2: y1 });
      } else {
        segs.push({ x1: x0 + d, y1: y1, x2: x0 + d + h, y2: y0 });
      }
    }
  };

  if (pattern === 'rectilinear') {
    pushDiagonal(layerIndex % 2 === 0 ? 1 : -1, s);
  } else if (pattern === 'grid') {
    pushDiagonal(1, s * 1.4);
    pushDiagonal(-1, s * 1.4);
  } else if (pattern === 'gyroid') {
    // Smooth sinusoidal wave field alternating X/Y with Z phase shift
    const waveStep = Math.max(s * 1.2, 2.2);
    const amp = waveStep * 0.42;
    const freq = (Math.PI * 2) / (waveStep * 2.4);
    const zPhase = layerZ * 0.45;
    const sampleStep = Math.max(1.2, waveStep * 0.35);

    if (layerIndex % 2 === 0) {
      for (let y = y0; y <= y1; y += waveStep) {
        let px = x0;
        let py = y + Math.sin(px * freq + zPhase) * amp;
        for (let x = x0 + sampleStep; x <= x1 + sampleStep; x += sampleStep) {
          const cx = Math.min(x1, x);
          const cy = y + Math.sin(cx * freq + zPhase) * amp;
          segs.push({ x1: px, y1: py, x2: cx, y2: cy });
          px = cx;
          py = cy;
        }
      }
    } else {
      for (let x = x0; x <= x1; x += waveStep) {
        let py = y0;
        let px = x + Math.cos(py * freq + zPhase) * amp;
        for (let y = y0 + sampleStep; y <= y1 + sampleStep; y += sampleStep) {
          const cy = Math.min(y1, y);
          const cx = x + Math.cos(cy * freq + zPhase) * amp;
          segs.push({ x1: px, y1: py, x2: cx, y2: cy });
          px = cx;
          py = cy;
        }
      }
    }
  } else if (pattern === 'honeycomb') {
    const r = Math.max(2.0, s * 0.9);
    const dx = r * 1.5;
    const dy = r * Math.sqrt(3);
    let col = 0;
    for (let x = x0; x <= x1 + r; x += dx, col++) {
      const yOffset = col % 2 === 1 ? dy * 0.5 : 0;
      for (let y = y0 - dy; y <= y1 + dy; y += dy) {
        const cy = y + yOffset;
        const pts: Pt2[] = [];
        for (let k = 0; k < 6; k++) {
          const a = (Math.PI / 3) * k;
          pts.push({ x: x + Math.cos(a) * r, y: cy + Math.sin(a) * r });
        }
        // Emit 3 unique edges per cell to avoid double extrusion
        for (let k = 0; k < 3; k++) {
          segs.push({ x1: pts[k].x, y1: pts[k].y, x2: pts[k + 1].x, y2: pts[k + 1].y });
        }
      }
    }
  } else if (pattern === 'cubic') {
    const shift = (layerZ * 0.85) % (s * 1.6);
    pushDiagonal(1, s * 1.6, shift);
    pushDiagonal(-1, s * 1.6, shift);
    // Horizontal third family drifting across layers
    for (let y = y0 + (shift % (s * 1.6)); y <= y1; y += s * 1.6) {
      segs.push({ x1: x0, y1: y, x2: x1, y2: y });
    }
  } else {
    // Lightning: sparse diagonal support ribs strengthening near upper layers
    const wide = s * 2.6;
    pushDiagonal(layerIndex % 3 === 0 ? 1 : -1, wide, (layerIndex * 1.7) % wide);
  }

  return segs;
}

export function generateRectilinearLines(bbox: BBox2, spacing: number, angle45Pos: boolean): Seg2[] {
  const s = Math.max(0.25, spacing);
  const segs: Seg2[] = [];
  const x0 = bbox.minX - 1;
  const x1 = bbox.maxX + 1;
  const y0 = bbox.minY - 1;
  const y1 = bbox.maxY + 1;
  const h = y1 - y0;
  const span = (x1 - x0) + h;

  for (let d = -span; d <= span; d += s) {
    if (angle45Pos) {
      segs.push({ x1: x0 + d, y1: y0, x2: x0 + d + h, y2: y1 });
    } else {
      segs.push({ x1: x0 + d, y1: y1, x2: x0 + d + h, y2: y0 });
    }
  }
  return segs;
}

export function unionBBox(contours: Contour2[]): BBox2 {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const c of contours) {
    if (c.bbox.minX < minX) minX = c.bbox.minX;
    if (c.bbox.maxX > maxX) maxX = c.bbox.maxX;
    if (c.bbox.minY < minY) minY = c.bbox.minY;
    if (c.bbox.maxY > maxY) maxY = c.bbox.maxY;
  }
  return { minX, maxX, minY, maxY };
}

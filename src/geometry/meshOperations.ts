import * as THREE from 'three';
import { BED_DEPTH, BED_WIDTH, BUILD_HEIGHT, printerToThree, threeToPrinter } from '../utils/coords.ts';
import type { ModelTransform, PrinterBounds } from '../types/slicer.ts';

export function buildTransformMatrix(t: ModelTransform): THREE.Matrix4 {
  const threePos = printerToThree(t.x, t.y, t.z);
  const euler = new THREE.Euler(
    THREE.MathUtils.degToRad(t.rotX),
    THREE.MathUtils.degToRad(t.rotY),
    THREE.MathUtils.degToRad(t.rotZ),
    'XYZ'
  );
  const quat = new THREE.Quaternion().setFromEuler(euler);
  const scale = new THREE.Vector3(t.scaleX, t.scaleY, t.scaleZ);
  return new THREE.Matrix4().compose(new THREE.Vector3(threePos.x, threePos.y, threePos.z), quat, scale);
}

/**
 * Computes world bounding box in canonical Sermoon M500 printer coordinates (mm).
 */
export function computeWorldBounds(
  geometry: THREE.BufferGeometry,
  transform: ModelTransform
): PrinterBounds {
  const posAttr = geometry.getAttribute('position');
  const mat = buildTransformMatrix(transform);
  const v = new THREE.Vector3();

  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;

  for (let i = 0; i < posAttr.count; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(mat);
    const p = threeToPrinter(v.x, v.y, v.z);
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }

  if (!Number.isFinite(minX)) {
    return { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0, sizeX: 0, sizeY: 0, sizeZ: 0, inBounds: true };
  }

  const eps = 0.05;
  const inBounds =
    minX >= -eps &&
    maxX <= BED_WIDTH + eps &&
    minY >= -eps &&
    maxY <= BED_DEPTH + eps &&
    minZ >= -eps &&
    maxZ <= BUILD_HEIGHT + eps;

  return {
    minX, maxX, minY, maxY, minZ, maxZ,
    sizeX: maxX - minX,
    sizeY: maxY - minY,
    sizeZ: maxZ - minZ,
    inBounds,
  };
}

/**
 * Returns transform shifted in Z so the model's lowest point rests flush on the bed (Z = 0).
 */
export function snapTransformToBed(
  geometry: THREE.BufferGeometry,
  transform: ModelTransform
): ModelTransform {
  const b = computeWorldBounds(geometry, transform);
  return {
    ...transform,
    z: Number((transform.z - b.minZ).toFixed(3)),
  };
}

/**
 * Extracts world-space triangles in canonical Sermoon M500 printer coordinates (px, py, pz)
 * as a flat Float32Array of length triCount * 9 for the Web Worker slicer.
 */
export function extractWorldTriangles(
  geometry: THREE.BufferGeometry,
  transform: ModelTransform
): Float32Array {
  const nonIndexed = geometry.index ? geometry.toNonIndexed() : geometry;
  const posAttr = nonIndexed.getAttribute('position');
  const mat = buildTransformMatrix(transform);
  const out = new Float32Array(posAttr.count * 3);
  const v = new THREE.Vector3();

  for (let i = 0; i < posAttr.count; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(mat);
    const p = threeToPrinter(v.x, v.y, v.z);
    out[i * 3] = p.x;
    out[i * 3 + 1] = p.y;
    out[i * 3 + 2] = p.z;
  }

  if (nonIndexed !== geometry) {
    nonIndexed.dispose();
  }
  return out;
}

/**
 * Computes Euler rotation (degrees) that rotates worldFaceNormal onto Three.js downward (0, -1, 0).
 */
export function computeLayFlatRotation(
  currentTransform: ModelTransform,
  worldFaceNormal: THREE.Vector3
): { rotX: number; rotY: number; rotZ: number } {
  const currentEuler = new THREE.Euler(
    THREE.MathUtils.degToRad(currentTransform.rotX),
    THREE.MathUtils.degToRad(currentTransform.rotY),
    THREE.MathUtils.degToRad(currentTransform.rotZ),
    'XYZ'
  );
  const currentQuat = new THREE.Quaternion().setFromEuler(currentEuler);
  const from = worldFaceNormal.clone().normalize();
  const down = new THREE.Vector3(0, -1, 0);
  const deltaQuat = new THREE.Quaternion().setFromUnitVectors(from, down);
  const nextQuat = deltaQuat.multiply(currentQuat);
  const nextEuler = new THREE.Euler().setFromQuaternion(nextQuat, 'XYZ');

  return {
    rotX: Number(THREE.MathUtils.radToDeg(nextEuler.x).toFixed(2)),
    rotY: Number(THREE.MathUtils.radToDeg(nextEuler.y).toFixed(2)),
    rotZ: Number(THREE.MathUtils.radToDeg(nextEuler.z).toFixed(2)),
  };
}

/**
 * Mirrors geometry along a Three.js local axis AND reverses triangle winding so outward normals remain valid.
 */
export function mirrorGeometry(
  geometry: THREE.BufferGeometry,
  axis: 'x' | 'y' | 'z'
): THREE.BufferGeometry {
  const src = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  const pos = src.getAttribute('position');
  const arr = new Float32Array(pos.array as Float32Array);

  const offset = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
  for (let i = 0; i < arr.length; i += 9) {
    arr[i + offset] = -arr[i + offset];
    arr[i + 3 + offset] = -arr[i + 3 + offset];
    arr[i + 6 + offset] = -arr[i + 6 + offset];

    // Swap vertex 1 and vertex 2 to restore CCW outward winding
    for (let k = 0; k < 3; k++) {
      const tmp = arr[i + 3 + k];
      arr[i + 3 + k] = arr[i + 6 + k];
      arr[i + 6 + k] = tmp;
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(arr, 3));
  out.computeBoundingBox();
  const box = out.boundingBox!;
  out.translate(
    -(box.min.x + box.max.x) / 2,
    -box.min.y,
    -(box.min.z + box.max.z) / 2
  );
  out.computeVertexNormals();
  out.computeBoundingBox();
  out.computeBoundingSphere();
  src.dispose();
  return out;
}

interface Pt3 {
  x: number;
  y: number;
  z: number;
}

function interpY(a: Pt3, b: Pt3, cutY: number): Pt3 {
  const dy = b.y - a.y;
  const t = Math.abs(dy) < 1e-9 ? 0.5 : (cutY - a.y) / dy;
  return {
    x: a.x + (b.x - a.x) * t,
    y: cutY,
    z: a.z + (b.z - a.z) * t,
  };
}

function pushTri(buf: number[], a: Pt3, b: Pt3, c: Pt3): void {
  buf.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
}

/**
 * Exact triangle-plane planar cut along Three.js local Y = localCutY.
 * Produces capped lower & upper BufferGeometries so both halves remain cleanly sliceable.
 */
export function planarCutGeometry(
  geometry: THREE.BufferGeometry,
  localCutY: number
): { lower: THREE.BufferGeometry | null; upper: THREE.BufferGeometry | null } {
  const src = geometry.index ? geometry.toNonIndexed() : geometry;
  const pos = src.getAttribute('position');

  const lowerBuf: number[] = [];
  const upperBuf: number[] = [];
  const capEdges: [Pt3, Pt3][] = [];

  for (let i = 0; i < pos.count; i += 3) {
    const v0: Pt3 = { x: pos.getX(i), y: pos.getY(i), z: pos.getZ(i) };
    const v1: Pt3 = { x: pos.getX(i + 1), y: pos.getY(i + 1), z: pos.getZ(i + 1) };
    const v2: Pt3 = { x: pos.getX(i + 2), y: pos.getY(i + 2), z: pos.getZ(i + 2) };

    const d0 = v0.y - localCutY;
    const d1 = v1.y - localCutY;
    const d2 = v2.y - localCutY;

    const a0 = d0 >= 0;
    const a1 = d1 >= 0;
    const a2 = d2 >= 0;
    const aboveCount = (a0 ? 1 : 0) + (a1 ? 1 : 0) + (a2 ? 1 : 0);

    if (aboveCount === 3) {
      pushTri(upperBuf, v0, v1, v2);
    } else if (aboveCount === 0) {
      pushTri(lowerBuf, v0, v1, v2);
    } else {
      // Cyclically rotate so lone vertex is index 0
      const verts: Pt3[] = [v0, v1, v2];
      const flags: boolean[] = [a0, a1, a2];
      const loneIsAbove = aboveCount === 1;

      let loneIdx = 0;
      for (let k = 0; k < 3; k++) {
        if (flags[k] === loneIsAbove) {
          loneIdx = k;
          break;
        }
      }

      const pLone = verts[loneIdx];
      const pB = verts[(loneIdx + 1) % 3];
      const pC = verts[(loneIdx + 2) % 3];

      const i1 = interpY(pLone, pB, localCutY);
      const i2 = interpY(pLone, pC, localCutY);

      if (loneIsAbove) {
        pushTri(upperBuf, pLone, i1, i2);
        pushTri(lowerBuf, i1, pB, pC);
        pushTri(lowerBuf, i1, pC, i2);
        capEdges.push([i2, i1]);
      } else {
        pushTri(lowerBuf, pLone, i1, i2);
        pushTri(upperBuf, i1, pB, pC);
        pushTri(upperBuf, i1, pC, i2);
        capEdges.push([i1, i2]);
      }
    }
  }

  // Cap cross-section with a centroid fan for both halves (simple closed loops / rings)
  if (capEdges.length >= 3) {
    let cx = 0;
    let cz = 0;
    for (const [a, b] of capEdges) {
      cx += a.x + b.x;
      cz += a.z + b.z;
    }
    cx /= capEdges.length * 2;
    cz /= capEdges.length * 2;
    const center: Pt3 = { x: cx, y: localCutY, z: cz };

    for (const [a, b] of capEdges) {
      // Lower cap normal faces +Y (upward)
      pushTri(lowerBuf, center, a, b);
      // Upper cap normal faces -Y (downward)
      pushTri(upperBuf, center, b, a);
    }
  }

  if (src !== geometry) {
    src.dispose();
  }

  const finalize = (buf: number[]): THREE.BufferGeometry | null => {
    if (buf.length < 9) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(buf, 3));
    g.computeBoundingBox();
    const box = g.boundingBox!;
    g.translate(
      -(box.min.x + box.max.x) / 2,
      -box.min.y,
      -(box.min.z + box.max.z) / 2
    );
    g.computeVertexNormals();
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  };

  return {
    lower: finalize(lowerBuf),
    upper: finalize(upperBuf),
  };
}

export interface ArrangeItem {
  id: string;
  sizeX: number;
  sizeY: number;
  transform: ModelTransform;
}

/**
 * 2D shelf bin-packer centered inside the 510 x 510 mm Sermoon M500 build plate.
 */
export function autoArrangeModels(
  items: ArrangeItem[],
  bedW = BED_WIDTH,
  bedD = BED_DEPTH,
  margin = 16,
  spacing = 14
): Map<string, { x: number; y: number }> {
  const result = new Map<string, { x: number; y: number }>();
  if (items.length === 0) return result;

  if (items.length === 1) {
    result.set(items[0].id, { x: bedW / 2, y: bedD / 2 });
    return result;
  }

  const sorted = [...items].sort(
    (a, b) => Math.max(b.sizeX, b.sizeY) - Math.max(a.sizeX, a.sizeY)
  );

  const usableW = bedW - margin * 2;
  const rows: { items: ArrangeItem[]; width: number; height: number }[] = [];
  let currentRow: ArrangeItem[] = [];
  let rowW = 0;
  let rowH = 0;

  for (const item of sorted) {
    const needed = currentRow.length === 0 ? item.sizeX : spacing + item.sizeX;
    if (currentRow.length > 0 && rowW + needed > usableW) {
      rows.push({ items: currentRow, width: rowW, height: rowH });
      currentRow = [item];
      rowW = item.sizeX;
      rowH = item.sizeY;
    } else {
      currentRow.push(item);
      rowW += needed;
      rowH = Math.max(rowH, item.sizeY);
    }
  }
  if (currentRow.length > 0) {
    rows.push({ items: currentRow, width: rowW, height: rowH });
  }

  const totalH = rows.reduce((sum, r) => sum + r.height, 0) + spacing * (rows.length - 1);
  let cursorY = (bedD - totalH) / 2;

  for (const row of rows) {
    let cursorX = (bedW - row.width) / 2;
    for (const item of row.items) {
      result.set(item.id, {
        x: Number((cursorX + item.sizeX / 2).toFixed(2)),
        y: Number((cursorY + row.height / 2).toFixed(2)),
      });
      cursorX += item.sizeX + spacing;
    }
    cursorY += row.height + spacing;
  }

  return result;
}

/**
 * Generates per-vertex RGB Float32BufferAttribute highlighting overhang triangles
 * where downward normal angle from horizontal is steeper than thresholdDeg.
 */
export function computeOverhangVertexColors(
  geometry: THREE.BufferGeometry,
  transform: ModelTransform,
  thresholdDeg: number
): THREE.Float32BufferAttribute {
  const pos = geometry.getAttribute('position');
  const norm = geometry.getAttribute('normal');
  const euler = new THREE.Euler(
    THREE.MathUtils.degToRad(transform.rotX),
    THREE.MathUtils.degToRad(transform.rotY),
    THREE.MathUtils.degToRad(transform.rotZ),
    'XYZ'
  );
  const normalMat = new THREE.Matrix3().getNormalMatrix(
    new THREE.Matrix4().makeRotationFromEuler(euler)
  );

  // Threshold from horizontal: e.g., 50° overhang means |downward dot| > sin(50°)?
  // Specifically, a vertical wall has n.y = 0 (angle 0° from horizontal), flat underside has n.y = -1 (angle 90°).
  // Overhang angle measured from vertical: > thresholdDeg means n.y < -sin(thresholdDeg)
  const cosLimit = -Math.sin(THREE.MathUtils.degToRad(90 - thresholdDeg));
  const colors = new Float32Array(pos.count * 3);
  const n = new THREE.Vector3();

  // Neutral slate vs warm amber/red overhang warning
  const baseR = 0.56, baseG = 0.64, baseB = 0.72;
  const warnR = 0.96, warnG = 0.32, warnB = 0.24;
  const mildR = 0.96, mildG = 0.62, mildB = 0.12;

  for (let i = 0; i < pos.count; i += 3) {
    n.fromBufferAttribute(norm, i).applyMatrix3(normalMat).normalize();
    const isBottomFace = Math.abs(n.y + 1) < 0.01 && pos.getY(i) < 0.1;
    let r = baseR, g = baseG, b = baseB;

    if (!isBottomFace && n.y < cosLimit) {
      const severity = Math.min(1, (-n.y - (-cosLimit)) / (1 - (-cosLimit) + 1e-4));
      r = mildR + (warnR - mildR) * severity;
      g = mildG + (warnG - mildG) * severity;
      b = mildB + (warnB - mildB) * severity;
    }

    for (let k = 0; k < 3; k++) {
      colors[(i + k) * 3] = r;
      colors[(i + k) * 3 + 1] = g;
      colors[(i + k) * 3 + 2] = b;
    }
  }

  return new THREE.Float32BufferAttribute(colors, 3);
}

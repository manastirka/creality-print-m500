import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createSampleModel, SAMPLE_MODELS } from '../src/geometry/sampleModels.ts';
import {
  autoArrangeModels,
  computeLayFlatRotation,
  computeWorldBounds,
  mirrorGeometry,
  planarCutGeometry,
  snapTransformToBed,
} from '../src/geometry/meshOperations.ts';
import type { ModelTransform } from '../src/types/slicer.ts';

const baseTransform: ModelTransform = {
  x: 255,
  y: 255,
  z: 0,
  rotX: 0,
  rotY: 0,
  rotZ: 0,
  scaleX: 1,
  scaleY: 1,
  scaleZ: 1,
};

describe('Mesh Manipulation Operations', () => {
  it('generates all 5 procedural M500 sample models cleanly within 510×510×610 mm', () => {
    expect(SAMPLE_MODELS.length).toBe(5);
    for (const def of SAMPLE_MODELS) {
      const m = createSampleModel(def.id);
      const t = snapTransformToBed(m.geometry, baseTransform);
      const b = computeWorldBounds(m.geometry, t);
      expect(b.inBounds).toBe(true);
      expect(b.minZ).toBeCloseTo(0, 2);
      expect(b.sizeX).toBeGreaterThan(20);
      expect(b.sizeY).toBeGreaterThan(20);
      expect(b.sizeZ).toBeGreaterThan(0.5);
    }
  });

  it('flags models extending beyond 510×510×610 mm as out of bounds', () => {
    const cube = createSampleModel('calibration_cube');
    const oob = computeWorldBounds(cube.geometry, { ...baseTransform, x: 505 });
    expect(oob.inBounds).toBe(false);
  });

  it('reverses triangle winding when mirroring geometry so normals remain valid', () => {
    const box = new THREE.BoxGeometry(20, 20, 20).toNonIndexed();
    const mirrored = mirrorGeometry(box, 'x');
    const pos = mirrored.getAttribute('position');
    const norm = mirrored.getAttribute('normal');
    expect(pos.count).toBe(box.getAttribute('position').count);

    // Every triangle normal should point outward (dot(normal, triangleCentroid - boxCenter) > 0)
    const center = new THREE.Vector3(0, 10, 0);
    for (let i = 0; i < pos.count; i += 3) {
      const a = new THREE.Vector3().fromBufferAttribute(pos, i);
      const b = new THREE.Vector3().fromBufferAttribute(pos, i + 1);
      const c = new THREE.Vector3().fromBufferAttribute(pos, i + 2);
      const centroid = a.add(b).add(c).divideScalar(3);
      const n = new THREE.Vector3().fromBufferAttribute(norm, i);
      expect(n.dot(centroid.sub(center))).toBeGreaterThan(0);
    }
  });

  it('computes shortest-arc lay-flat rotation aligning face normal downward', () => {
    const rot = computeLayFlatRotation(baseTransform, new THREE.Vector3(1, 0, 0));
    const q = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(rot.rotX),
        THREE.MathUtils.degToRad(rot.rotY),
        THREE.MathUtils.degToRad(rot.rotZ),
        'XYZ'
      )
    );
    const rotated = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    expect(rotated.y).toBeCloseTo(-1, 3);
  });

  it('splits a geometry into capped lower and upper halves on planar cut', () => {
    const cube = createSampleModel('calibration_cube');
    const { lower, upper } = planarCutGeometry(cube.geometry, 20);
    expect(lower).not.toBeNull();
    expect(upper).not.toBeNull();
    const bLow = computeWorldBounds(lower!, baseTransform);
    const bUp = computeWorldBounds(upper!, baseTransform);
    expect(bLow.sizeZ).toBeCloseTo(20, 1);
    expect(bUp.sizeZ).toBeCloseTo(20, 1);
  });

  it('auto-arranges multiple items inside 510×510 mm with no AABB overlaps', () => {
    const items = Array.from({ length: 6 }, (_, i) => ({
      id: `item-${i}`,
      sizeX: 80,
      sizeY: 80,
      transform: baseTransform,
    }));
    const placed = autoArrangeModels(items, 510, 510, 15, 12);
    expect(placed.size).toBe(6);

    const rects = items.map((it) => {
      const p = placed.get(it.id)!;
      expect(p.x - it.sizeX / 2).toBeGreaterThanOrEqual(14);
      expect(p.x + it.sizeX / 2).toBeLessThanOrEqual(496);
      expect(p.y - it.sizeY / 2).toBeGreaterThanOrEqual(14);
      expect(p.y + it.sizeY / 2).toBeLessThanOrEqual(496);
      return { x0: p.x - it.sizeX / 2, x1: p.x + it.sizeX / 2, y0: p.y - it.sizeY / 2, y1: p.y + it.sizeY / 2 };
    });

    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        const overlap = a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
        expect(overlap).toBe(false);
      }
    }
  });
});

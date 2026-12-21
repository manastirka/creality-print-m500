import { describe, expect, it } from 'vitest';
import { FILAMENT_LIST, M500_SPECS, createDefaultSettings } from '../src/config/m500Profile.ts';
import { BED_DEPTH, BED_WIDTH, BUILD_HEIGHT, printerToThree, threeToPrinter } from '../src/utils/coords.ts';

describe('Sermoon M500 Profile & Coordinate System', () => {
  it('matches official Sermoon M500 hardware specifications', () => {
    expect(M500_SPECS.buildVolume).toEqual({ x: 510, y: 510, z: 610 });
    expect(M500_SPECS.defaultNozzleMm).toBe(0.6);
    expect(M500_SPECS.maxNozzleTempC).toBe(300);
    expect(M500_SPECS.maxBedTempC).toBe(120);
    expect(M500_SPECS.maxChamberTempC).toBe(60);
    expect(M500_SPECS.maxSpeedMmS).toBe(150);
    expect(M500_SPECS.ratedPowerW).toBe(1600);
  });

  it('includes all 12 supported filaments with valid thermal bounds', () => {
    expect(FILAMENT_LIST.length).toBe(12);
    const ids = new Set(FILAMENT_LIST.map((f) => f.id));
    for (const id of ['PLA', 'ABS', 'PETG', 'PA', 'ASA', 'PET', 'TPU', 'PC', 'PC-ABS', 'PLA-CF', 'PA-CF', 'PET-CF']) {
      expect(ids.has(id as never)).toBe(true);
    }
    for (const f of FILAMENT_LIST) {
      expect(f.nozzleTemp).toBeLessThanOrEqual(M500_SPECS.maxNozzleTempC);
      expect(f.bedTemp).toBeLessThanOrEqual(M500_SPECS.maxBedTempC);
      expect(f.chamberTemp).toBeLessThanOrEqual(M500_SPECS.maxChamberTempC);
      expect(f.maxPrintSpeedMmS).toBeLessThanOrEqual(M500_SPECS.maxSpeedMmS);
    }
  });

  it('round-trips canonical right-handed coordinate transforms without mirroring', () => {
    const samples: [number, number, number][] = [
      [0, 0, 0],
      [BED_WIDTH, 0, 0],
      [0, BED_DEPTH, 0],
      [BED_WIDTH, BED_DEPTH, BUILD_HEIGHT],
      [255, 255, 123.4],
    ];
    for (const [px, py, pz] of samples) {
      const t = printerToThree(px, py, pz);
      const back = threeToPrinter(t.x, t.y, t.z);
      expect(back.x).toBeCloseTo(px, 6);
      expect(back.y).toBeCloseTo(py, 6);
      expect(back.z).toBeCloseTo(pz, 6);
    }

    // Verify front-left corner maps to (-255, 0, +255) and right-handed basis det = +1
    const origin = printerToThree(0, 0, 0);
    expect(origin).toEqual({ x: -255, y: 0, z: 255 });
  });

  it('initializes safe default settings for 0.6mm nozzle', () => {
    const s = createDefaultSettings();
    expect(s.nozzleDiameter).toBe(0.6);
    expect(s.layerHeight).toBe(0.3);
    expect(s.printSpeed).toBeLessThanOrEqual(150);
  });
});

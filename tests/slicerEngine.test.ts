import { describe, expect, it } from 'vitest';
import { createDefaultSettings, FILAMENT_PRESETS } from '../src/config/m500Profile.ts';
import { createSampleModel } from '../src/geometry/sampleModels.ts';
import { autoArrangeModels, computeWorldBounds, extractWorldTriangles, snapTransformToBed } from '../src/geometry/meshOperations.ts';
import { slicePlateSync } from '../src/slicer/gcodeGenerator.ts';
import { parseGcodeToSliceResult } from '../src/slicer/gcodeParser.ts';
import type { InfillPattern } from '../src/types/slicer.ts';

function makeMeshInput(id: 'calibration_cube' | 'overhang_arch' | 'flange_bracket') {
  const sample = createSampleModel(id);
  const t = snapTransformToBed(sample.geometry, {
    x: 255, y: 255, z: 0, rotX: 0, rotY: 0, rotZ: 0, scaleX: 1, scaleY: 1, scaleZ: 1,
  });
  return {
    id,
    name: sample.name,
    triangles: extractWorldTriangles(sample.geometry, t),
    bounds: computeWorldBounds(sample.geometry, t),
  };
}

describe('Built-in Sermoon M500 Slicing Engine & G-code Parser', () => {
  it('slices 2 cloned auto-arranged flange brackets in ABS with brim cleanly', () => {
    const f1 = createSampleModel('flange_bracket');
    const f2 = createSampleModel('flange_bracket');
    const base = { x: 255, y: 255, z: 0, rotX: 0, rotY: 0, rotZ: 0, scaleX: 1, scaleY: 1, scaleZ: 1 };
    const t1 = snapTransformToBed(f1.geometry, base);
    const t2 = snapTransformToBed(f2.geometry, { ...base, x: 280, y: 280 });
    const b1 = computeWorldBounds(f1.geometry, t1);
    const b2 = computeWorldBounds(f2.geometry, t2);
    const arranged = autoArrangeModels([
      { id: '1', sizeX: b1.sizeX, sizeY: b1.sizeY, transform: t1 },
      { id: '2', sizeX: b2.sizeX, sizeY: b2.sizeY, transform: t2 },
    ]);
    const ft1 = { ...t1, ...arranged.get('1')! };
    const ft2 = { ...t2, ...arranged.get('2')! };
    const meshes = [
      { id: '1', name: 'Flange 1', triangles: extractWorldTriangles(f1.geometry, ft1), bounds: computeWorldBounds(f1.geometry, ft1) },
      { id: '2', name: 'Flange 2', triangles: extractWorldTriangles(f2.geometry, ft2), bounds: computeWorldBounds(f2.geometry, ft2) },
    ];
    const abs = FILAMENT_PRESETS.ABS;
    const settings = {
      ...createDefaultSettings(),
      filamentId: abs.id,
      nozzleTemp: abs.nozzleTemp,
      nozzleTempFirstLayer: abs.nozzleTempFirstLayer,
      bedTemp: abs.bedTemp,
      bedTempFirstLayer: abs.bedTempFirstLayer,
      chamberTemp: abs.chamberTemp,
      adhesionType: 'brim' as const,
      brimWidth: 8,
    };
    const start = Date.now();
    const res = slicePlateSync(meshes, settings, abs, 'Two_Flanges_ABS.gcode');
    const elapsedMs = Date.now() - start;
    expect(elapsedMs).toBeLessThan(15000);
    expect(res.stats.layerCount).toBeGreaterThanOrEqual(200);
    expect(res.gcode.length).toBeGreaterThan(100000);
    expect(res.gcode.length).toBeLessThan(20_000_000);
    expect(res.stats.lineCount).toBe(res.gcode.split('\n').length);
  });

  it('slices calibration cube into valid M500 G-code with ABS chamber heating, brim, and clamped speeds', () => {
    const mesh = makeMeshInput('calibration_cube');
    const settings = createDefaultSettings();
    const abs = FILAMENT_PRESETS.ABS;
    settings.filamentId = 'ABS';
    settings.nozzleTemp = abs.nozzleTemp;
    settings.nozzleTempFirstLayer = abs.nozzleTempFirstLayer;
    settings.bedTemp = abs.bedTemp;
    settings.bedTempFirstLayer = abs.bedTempFirstLayer;
    settings.chamberTemp = abs.chamberTemp;
    settings.enableAirPurifier = true;
    settings.adhesionType = 'brim';
    settings.brimWidth = 6;
    settings.infillSpeed = 190; // intentionally above 150 mm/s limit
    settings.layerHeight = 0.4;
    settings.initialLayerHeight = 0.4;

    const result = slicePlateSync([mesh], settings, abs, 'Cube_ABS_M500.gcode');
    expect(result.stats.layerCount).toBeGreaterThanOrEqual(95);
    expect(result.stats.maxSpeedMmS).toBeLessThanOrEqual(150);
    expect(result.stats.filamentLengthMm).toBeGreaterThan(100);
    expect(result.stats.filamentWeightG).toBeGreaterThan(1);

    // Verify authentic Sermoon M500 G-code commands
    expect(result.gcode).toContain(';PRINTER:Creality Sermoon M500');
    expect(result.gcode).toContain('M141 S55');
    expect(result.gcode).toContain('M191 S55');
    expect(result.gcode).toContain('M190 S105');
    expect(result.gcode).toContain('M109 S265');
    expect(result.gcode).toContain('G28');
    expect(result.gcode).toContain('G29');
    expect(result.gcode).toContain('M106 P3 S255');
    expect(result.gcode).toContain('M84');
    expect(result.gcode).toContain(';TYPE:BRIM_SKIRT');

    // Verify round-trip parsing back to PreviewLayer[]
    const reparsed = parseGcodeToSliceResult(result.gcode, 'Cube_ABS_M500.gcode');
    expect(reparsed.stats.layerCount).toBe(result.stats.layerCount);
    expect(reparsed.stats.filamentId).toBe('ABS');
  });

  it('supports all infill patterns without crashing', () => {
    const mesh = makeMeshInput('calibration_cube');
    const patterns: InfillPattern[] = ['rectilinear', 'grid', 'gyroid', 'honeycomb', 'cubic', 'lightning'];
    const base = createDefaultSettings();
    base.layerHeight = 0.4;
    base.initialLayerHeight = 0.4;
    base.topShellLayers = 1;
    base.bottomShellLayers = 1;

    for (const pat of patterns) {
      const res = slicePlateSync([mesh], { ...base, infillPattern: pat }, FILAMENT_PRESETS.PLA, `test_${pat}.gcode`);
      const hasInfill = res.layers.some((l) => l.segments.some((b) => b.feature === 'infill' && b.speeds.length > 0));
      expect(hasInfill).toBe(true);
    }
  });

  it('generates support structures under overhang arch when enabled', () => {
    const mesh = makeMeshInput('overhang_arch');
    const s = createDefaultSettings();
    s.layerHeight = 0.4;
    s.initialLayerHeight = 0.4;
    s.enableSupport = true;
    s.supportType = 'normal';

    const res = slicePlateSync([mesh], s, FILAMENT_PRESETS.PLA, 'Arch_Sup.gcode');
    const supportSegs = res.layers.reduce(
      (sum, l) => sum + l.segments.filter((b) => b.feature === 'support').reduce((a, b) => a + b.speeds.length, 0),
      0
    );
    expect(supportSegs).toBeGreaterThan(20);
    expect(res.gcode).toContain(';TYPE:SUPPORT');
  });

  it('emits actionable preflight warnings for ABS without chamber heating or brim', () => {
    const mesh = makeMeshInput('calibration_cube');
    const s = createDefaultSettings();
    s.filamentId = 'ABS';
    s.chamberTemp = 0;
    s.adhesionType = 'none';
    s.enableAirPurifier = false;
    s.layerHeight = 0.4;

    const res = slicePlateSync([mesh], s, FILAMENT_PRESETS.ABS, 'Warn.gcode');
    const ids = res.stats.warnings.map((w) => w.id);
    expect(ids).toContain('chamber-low');
    expect(ids).toContain('brim-recommended');
    expect(ids).toContain('air-purifier');
  });
});

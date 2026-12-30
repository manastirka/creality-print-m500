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
    settings.enableAutoLeveling = true;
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

  it('keeps Z-only moves <= F600, resets E per layer, emits M107/M220/M221, and ramps cooling fan progressively', () => {
    const mesh = makeMeshInput('calibration_cube');
    const s = createDefaultSettings();
    s.layerHeight = 0.4;
    s.initialLayerHeight = 0.35;
    s.zHop = 0.4;
    s.modelFanSpeed = 100;
    s.chamberFanSpeed = 60;

    const res = slicePlateSync([mesh], s, FILAMENT_PRESETS.PLA, 'MarlinSafe.gcode');
    expect(res.gcode).toContain('M107');
    expect(res.gcode).toContain('M220 S100');
    expect(res.gcode).toContain('M221 S100');

    // Track modal feedrate and ensure NO Z-only G0/G1 move exceeds F600
    let activeFeed = 0;
    const zMovesOver600: string[] = [];
    for (const line of res.gcode.split('\n')) {
      const code = line.split(';')[0].trim();
      const fMatch = /\bF(\d+(?:\.\d+)?)/.exec(code);
      if (fMatch) activeFeed = Number(fMatch[1]);
      if (/^G[01]\s+Z[-\d.]+(\s+F[-\d.]+)?$/.test(code) && activeFeed > 600) {
        zMovesOver600.push(`${code} (F${activeFeed})`);
      }
    }
    expect(zMovesOver600).toEqual([]);

    // Confirm G92 E0 resets exist on upper layers
    const layer1Idx = res.gcode.indexOf(';LAYER:1\n');
    const layer2Idx = res.gcode.indexOf(';LAYER:2\n');
    const layer3Idx = res.gcode.indexOf(';LAYER:3\n');
    expect(layer1Idx).toBeGreaterThan(-1);
    expect(res.gcode.slice(layer1Idx, layer2Idx)).toContain('G92 E0');

    const fan1Match = /M106 S(\d+)/.exec(res.gcode.slice(layer1Idx, layer2Idx));
    const fan2Match = /M106 S(\d+)/.exec(res.gcode.slice(layer2Idx, layer3Idx));
    const fan3Match = /M106 S(\d+)/.exec(res.gcode.slice(layer3Idx, layer3Idx + 300));
    expect(Number(fan1Match?.[1])).toBeLessThan(Number(fan2Match?.[1]));
    expect(Number(fan2Match?.[1])).toBeLessThan(Number(fan3Match?.[1]));
    expect(Number(fan3Match?.[1])).toBe(255);
  });

  it('retains thin walls above base via offset fallback and warns on single-layer height', () => {
    // Build a simple box mesh helper in printer space (flat bottom at z=0)
    const boxTris = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): number[] => [
      // bottom
      x0, y0, z0, x0, y1, z0, x1, y1, z0, x0, y0, z0, x1, y1, z0, x1, y0, z0,
      // top
      x0, y0, z1, x1, y1, z1, x0, y1, z1, x0, y0, z1, x1, y0, z1, x1, y1, z1,
      // front (y0)
      x0, y0, z0, x1, y0, z0, x1, y0, z1, x0, y0, z0, x1, y0, z1, x0, y0, z1,
      // back (y1)
      x0, y1, z0, x1, y1, z1, x1, y1, z0, x0, y1, z0, x0, y1, z1, x1, y1, z1,
      // left (x0)
      x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y0, z0, x0, y1, z1, x0, y1, z0,
      // right (x1)
      x1, y0, z0, x1, y1, z1, x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1,
    ];

    // Single-layer flat plate (0.3mm high)
    const flatTris = new Float32Array(boxTris(240, 270, 240, 270, 0, 0.3));
    const flatRes = slicePlateSync(
      [{
        id: 'flat',
        name: 'Flat',
        triangles: flatTris,
        bounds: { minX: 240, maxX: 270, minY: 240, maxY: 270, minZ: 0, maxZ: 0.3, sizeX: 30, sizeY: 30, sizeZ: 0.3, inBounds: true },
      }],
      createDefaultSettings(),
      FILAMENT_PRESETS.PLA,
      'Flat.gcode'
    );
    expect(flatRes.stats.layerCount).toBe(1);
    expect(flatRes.stats.warnings.some((w) => w.id === 'single-layer')).toBe(true);

    // Wide base (0..0.6mm) + thin 0.5mm rib (0.6..2.4mm) narrower than 0.63mm lineWidth
    const thinTris = new Float32Array([
      ...boxTris(240, 270, 240, 270, 0, 0.6),
      ...boxTris(254.75, 255.25, 245, 265, 0.6, 2.4),
    ]);
    const s = createDefaultSettings();
    s.layerHeight = 0.3;
    s.initialLayerHeight = 0.35;
    s.lineWidth = 0.63;
    const thinRes = slicePlateSync(
      [{
        id: 'thin',
        name: 'ThinWall',
        triangles: thinTris,
        bounds: { minX: 240, maxX: 270, minY: 240, maxY: 270, minZ: 0, maxZ: 2.4, sizeX: 30, sizeY: 30, sizeZ: 2.4, inBounds: true },
      }],
      s,
      FILAMENT_PRESETS.PLA,
      'ThinWall.gcode'
    );
    expect(thinRes.stats.layerCount).toBeGreaterThanOrEqual(6);
    expect(thinRes.stats.warnings.some((w) => w.id === 'empty-upper-layers')).toBe(false);
    const upperWalls = thinRes.layers.slice(2).every((l) =>
      l.segments.some((b) => b.feature === 'outer_wall' && b.speeds.length > 0)
    );
    expect(upperWalls).toBe(true);
  });
});

/** Executable commands (comments stripped) that run before the first layer. */
function startCommands(gcode: string): string[] {
  return gcode
    .slice(0, gcode.indexOf(';LAYER:0'))
    .split('\n')
    .map((l) => l.split(';')[0].trim())
    .filter(Boolean);
}

describe('Start sequence matches the Creality test files shipped with the Sermoon M500', () => {
  it('heats once and skips the full-bed probe by default', () => {
    const res = slicePlateSync([makeMeshInput('calibration_cube')], createDefaultSettings(), FILAMENT_PRESETS.PLA, 'Start.gcode');
    // Order and values taken from CRtestcube_Sermoon M500_0.6_CR-PLA_1.75_1h55m.gcode
    expect(startCommands(res.gcode)).toEqual([
      'G90',
      'G21',
      'M107',
      'M140 S50',
      'M105',
      'M190 S50',
      'M104 S200',
      'M82',
      'M220 S100',
      'M221 S100',
      'G28',
      'G92 E0',
      'G1 Z2.0 F600',
      'G1 X10.1 Y20 Z0.28 F5000',
      'M109 S200',
      'G1 X10.1 Y145 Z0.28 F1500 E15',
      'G1 X10.4 Y145 Z0.28 F5000',
      'G1 X10.4 Y20 Z0.28 F1500 E30',
      'G92 E0',
      'G1 E-1 F1800',
      'G1 Z2.0 F600',
      'G1 E0 F1800',
      'G92 E0',
    ]);
    // The nozzle target never changes again until the final cooldown
    const nozzleTargets = [...res.gcode.matchAll(/^M10[49] S(\d+)/gm)].map((m) => Number(m[1]));
    expect(nozzleTargets).toEqual([200, 200, 0]);
    expect(res.gcode).not.toMatch(/^(G29|M420)\b/m);
    expect(res.stats.peakFlowMm3s).toBeLessThanOrEqual(10);
  });

  it('probes the bed exactly once, right after homing, when leveling is switched on', () => {
    const s = { ...createDefaultSettings(), enableAutoLeveling: true };
    const cmds = startCommands(slicePlateSync([makeMeshInput('calibration_cube')], s, FILAMENT_PRESETS.PLA, 'Lvl.gcode').gcode);
    expect(cmds.filter((c) => c === 'G29')).toHaveLength(1);
    expect(cmds.indexOf('G29')).toBe(cmds.indexOf('G28') + 1);
  });
});

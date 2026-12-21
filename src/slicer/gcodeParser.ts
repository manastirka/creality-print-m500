import { FILAMENT_PRESETS, M500_SPECS } from '../config/m500Profile.ts';
import type {
  FilamentId,
  NozzleDiameter,
  PreviewLayer,
  PreviewSegmentBatch,
  SliceResult,
  ToolpathFeature,
} from '../types/slicer.ts';

function mapTypeComment(raw: string): ToolpathFeature {
  const u = raw.toUpperCase();
  if (u.includes('OUTER') || u.includes('WALL-OUTER')) return 'outer_wall';
  if (u.includes('INNER') || u.includes('WALL-INNER') || u.includes('PERIMETER')) return 'inner_wall';
  if (u.includes('TOP') || u.includes('BOTTOM') || u.includes('SKIN') || u.includes('SOLID')) return 'top_bottom';
  if (u.includes('SUPPORT')) return 'support';
  if (u.includes('BRIM') || u.includes('SKIRT')) return 'brim_skirt';
  if (u.includes('INFILL') || u.includes('FILL')) return 'infill';
  return 'outer_wall';
}

/**
 * Parses an external or generated .gcode file into PreviewLayer[] + SliceStats
 * for direct 3D inspection and sending to the Sermoon M500.
 */
export function parseGcodeToSliceResult(gcode: string, fileName = 'imported.gcode'): SliceResult {
  const lines = gcode.split(/\r?\n/);

  let absoluteXYZ = true;
  let absoluteE = true;
  let x = 0, y = 0, z = 0, e = 0;
  let feedMmS = 60;
  let currentFeature: ToolpathFeature = 'outer_wall';

  let currentLayerIndex = 0;
  let currentLayerZ = 0.2;
  let currentLayerHeight = 0.3;
  let filamentUsedMm = 0;
  let nozzleTemp = 215;
  let bedTemp = 60;
  let chamberTemp = 0;
  let filamentId: FilamentId = 'PLA';
  let nozzleDiameter: NozzleDiameter = M500_SPECS.defaultNozzleMm;

  const layers: PreviewLayer[] = [];
  let activeMap = new Map<ToolpathFeature, { pos: number[]; spd: number[]; flow: number[]; dur: number[] }>();
  const timeByFeature: Record<ToolpathFeature, number> = {
    outer_wall: 0,
    inner_wall: 0,
    top_bottom: 0,
    infill: 0,
    support: 0,
    brim_skirt: 0,
    travel: 0,
  };
  let totalTimeSec = 0;
  let maxSpeedMmS = 0;
  let peakFlow = 0;
  let hasStartedLayer = false;

  const flushLayer = () => {
    if (activeMap.size === 0) return;
    const segments: PreviewSegmentBatch[] = [];
    for (const [feature, b] of activeMap.entries()) {
      segments.push({
        feature,
        positions: new Float32Array(b.pos),
        speeds: new Float32Array(b.spd),
        flows: new Float32Array(b.flow),
        durations: new Float32Array(b.dur),
      });
    }
    layers.push({ index: currentLayerIndex, z: currentLayerZ, layerHeight: currentLayerHeight, segments });
    activeMap = new Map();
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith(';')) {
      if (line.startsWith(';LAYER:')) {
        if (hasStartedLayer) flushLayer();
        currentLayerIndex = parseInt(line.slice(7), 10) || layers.length;
        hasStartedLayer = true;
      } else if (line.startsWith(';TYPE:')) {
        currentFeature = mapTypeComment(line.slice(6));
      } else if (line.startsWith(';LAYER_HEIGHT:')) {
        const lh = parseFloat(line.slice(14));
        if (Number.isFinite(lh) && lh > 0) currentLayerHeight = lh;
      } else if (line.startsWith(';NOZZLE_TEMP:')) {
        nozzleTemp = parseFloat(line.slice(13)) || nozzleTemp;
      } else if (line.startsWith(';BED_TEMP:')) {
        bedTemp = parseFloat(line.slice(10)) || bedTemp;
      } else if (line.startsWith(';CHAMBER_TEMP:')) {
        chamberTemp = parseFloat(line.slice(14)) || chamberTemp;
      } else if (line.startsWith(';FILAMENT:')) {
        const fid = line.slice(10).trim() as FilamentId;
        if (fid in FILAMENT_PRESETS) filamentId = fid;
      } else if (line.startsWith(';NOZZLE_DIAMETER:')) {
        const nd = parseFloat(line.slice(17));
        if (nd === 0.4 || nd === 0.6 || nd === 0.8 || nd === 1.0) nozzleDiameter = nd;
      }
      continue;
    }

    const code = line.split(';')[0].trim();
    if (code.startsWith('G90')) { absoluteXYZ = true; continue; }
    if (code.startsWith('G91')) { absoluteXYZ = false; continue; }
    if (code.startsWith('M82')) { absoluteE = true; continue; }
    if (code.startsWith('M83')) { absoluteE = false; continue; }
    if (code.startsWith('G92')) {
      const mE = /E([-\d.]+)/.exec(code);
      if (mE) e = parseFloat(mE[1]);
      continue;
    }

    if (code.startsWith('G0 ') || code.startsWith('G1 ')) {
      const mX = /X([-\d.]+)/.exec(code);
      const mY = /Y([-\d.]+)/.exec(code);
      const mZ = /Z([-\d.]+)/.exec(code);
      const mE = /E([-\d.]+)/.exec(code);
      const mF = /F([-\d.]+)/.exec(code);

      if (mF) {
        const fVal = parseFloat(mF[1]);
        if (fVal > 0) feedMmS = fVal / 60;
      }

      const nx = mX ? (absoluteXYZ ? parseFloat(mX[1]) : x + parseFloat(mX[1])) : x;
      const ny = mY ? (absoluteXYZ ? parseFloat(mY[1]) : y + parseFloat(mY[1])) : y;
      const nz = mZ ? (absoluteXYZ ? parseFloat(mZ[1]) : z + parseFloat(mZ[1])) : z;
      const ne = mE ? (absoluteE ? parseFloat(mE[1]) : e + parseFloat(mE[1])) : e;

      const dE = ne - e;
      const dist = Math.hypot(nx - x, ny - y, nz - z);
      if (hasStartedLayer && dist > 1e-4) {
        if (Math.abs(nz - currentLayerZ) > 0.01 && mZ && nz > 0) {
          currentLayerZ = nz;
        }
        const feature: ToolpathFeature = dE > 1e-6 ? currentFeature : 'travel';
        const dur = dist / Math.max(1, feedMmS);
        totalTimeSec += dur;
        timeByFeature[feature] += dur;

        if (dE > 1e-6) {
          filamentUsedMm += dE;
          const vol = dE * Math.PI * (M500_SPECS.filamentDiameterMm / 2) ** 2;
          const flow = (vol / dist) * feedMmS;
          if (flow > peakFlow) peakFlow = flow;
          if (feedMmS > maxSpeedMmS) maxSpeedMmS = feedMmS;
        }

        let b = activeMap.get(feature);
        if (!b) {
          b = { pos: [], spd: [], flow: [], dur: [] };
          activeMap.set(feature, b);
        }
        b.pos.push(x, y, z, nx, ny, nz);
        b.spd.push(feedMmS);
        b.flow.push(dE > 1e-6 ? (dE * 2.4053 / dist) * feedMmS : 0);
        b.dur.push(dur);
      }

      x = nx; y = ny; z = nz; e = ne;
    }
  }
  flushLayer();

  const preset = FILAMENT_PRESETS[filamentId];
  const weightG = Number((((filamentUsedMm * 2.4053) / 1000) * preset.densityGcm3).toFixed(2));
  const cost = Number(((weightG / 1000) * preset.costPerKg).toFixed(2));

  return {
    gcode,
    layers,
    jobName: fileName,
    stats: {
      printTimeSeconds: Math.round(totalTimeSec),
      timeByFeature,
      filamentLengthMm: Number(filamentUsedMm.toFixed(1)),
      filamentWeightG: weightG,
      filamentCost: cost,
      spoolPercent1kg: Number(((weightG / 1000) * 100).toFixed(1)),
      spoolPercent2500g: Number(((weightG / 2500) * 100).toFixed(1)),
      layerCount: layers.length,
      peakFlowMm3s: Number(peakFlow.toFixed(2)),
      maxSpeedMmS: Number(maxSpeedMmS.toFixed(1)),
      warnings: [],
      lineCount: lines.length,
      sourceFileName: fileName,
      filamentId,
      nozzleDiameter,
      chamberTemp,
      bedTemp,
      nozzleTemp,
    },
  };
}

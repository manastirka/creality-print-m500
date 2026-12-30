import { M500_SPECS } from '../config/m500Profile.ts';
import type {
  FilamentPreset,
  PreflightWarning,
  PreviewLayer,
  PreviewSegmentBatch,
  SliceResult,
  SliceSettings,
  SlicerMeshInput,
  ToolpathFeature,
} from '../types/slicer.ts';
import {
  chainSegmentsToLoops,
  clipSegmentToContours,
  generateInfillCandidates,
  generateRectilinearLines,
  offsetPolygon,
  sliceTrianglesAtZ,
  unionBBox,
  type BBox2,
  type Contour2,
  type Pt2,
  type Seg2,
} from './polygonOps.ts';
import { generateSupports } from './supportGenerator.ts';

const FILAMENT_AREA_MM2 = Math.PI * (M500_SPECS.filamentDiameterMm / 2) ** 2; // 2.4053 mm^2

function loopToSegments(pts: Pt2[]): Seg2[] {
  const segs: Seg2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if ((b.x - a.x) ** 2 + (b.y - a.y) ** 2 > 0.01) {
      segs.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
    }
  }
  return segs;
}

function f(n: number, dec = 2): string {
  return n.toFixed(dec);
}

function emptyTimeByFeature(): Record<ToolpathFeature, number> {
  return {
    outer_wall: 0,
    inner_wall: 0,
    top_bottom: 0,
    infill: 0,
    support: 0,
    brim_skirt: 0,
    travel: 0,
  };
}

export function buildPreflightWarnings(
  meshes: SlicerMeshInput[],
  settings: SliceSettings,
  filament: FilamentPreset,
  peakFlowMm3s: number
): PreflightWarning[] {
  const warnings: PreflightWarning[] = [];

  // Out-of-bounds check
  const oob = meshes.filter((m) => !m.bounds.inBounds);
  if (oob.length > 0) {
    warnings.push({
      id: 'out-of-bounds',
      severity: 'critical',
      title: 'Model exceeds M500 build volume',
      message: `${oob.map((m) => m.name).join(', ')} extends beyond 510×510×610 mm.`,
    });
  }

  // Carbon fiber nozzle abrasion check
  if (filament.hardenedNozzleRequired && settings.nozzleDiameter < 0.6) {
    warnings.push({
      id: 'cf-nozzle',
      severity: 'warning',
      title: 'Hardened ≥0.6mm nozzle advised for CF filament',
      message: `${filament.id} can clog or erode smaller nozzles. Switch to M500 0.6mm hardened steel nozzle.`,
      fix: {
        label: 'Switch to 0.6mm Nozzle',
        patch: { nozzleDiameter: 0.6, lineWidth: 0.63 },
      },
    });
  }

  // High-temp engineering warp guard (active chamber)
  if (filament.chamberTemp >= 50 && settings.chamberTemp < 45) {
    warnings.push({
      id: 'chamber-low',
      severity: 'warning',
      title: 'Active chamber heating is below recommended temp',
      message: `${filament.id} warps easily on large 510mm plates without a heated chamber (${filament.chamberTemp}°C recommended).`,
      fix: {
        label: `Set Chamber ${filament.chamberTemp}°C`,
        patch: { chamberTemp: filament.chamberTemp, heatSoakMinutes: 10 },
      },
    });
  }

  // Large footprint brim recommendation
  const maxFootprint = meshes.reduce(
    (mx, m) => Math.max(mx, m.bounds.sizeX, m.bounds.sizeY),
    0
  );
  if ((filament.brimRecommended || maxFootprint >= 160) && settings.adhesionType !== 'brim') {
    warnings.push({
      id: 'brim-recommended',
      severity: 'warning',
      title: 'Warp Guard: Brim recommended',
      message: `Part footprint (${Math.round(maxFootprint)} mm) or ${filament.id} shrinkage risks corner lift on the Carborundum bed.`,
      fix: {
        label: 'Enable 8mm Brim',
        patch: { adhesionType: 'brim', brimWidth: 8 },
      },
    });
  }

  // Air purifier check for VOC filaments
  if (filament.airPurifier && !settings.enableAirPurifier) {
    warnings.push({
      id: 'air-purifier',
      severity: 'info',
      title: 'Enable HEPA / Carbon air purifier',
      message: `${filament.id} emits fumes/particulates. Turn on the Sermoon M500 integrated air purifier.`,
      fix: {
        label: 'Enable Air Purifier',
        patch: { enableAirPurifier: true },
      },
    });
  }

  // Volumetric flow cap check
  const flowLimit = Math.min(
    filament.maxVolumetricFlowMm3s,
    M500_SPECS.maxVolumetricFlowByNozzle[settings.nozzleDiameter]
  );
  if (peakFlowMm3s > flowLimit) {
    const safeSpeed = Math.max(
      25,
      Math.floor(flowLimit / (settings.lineWidth * settings.layerHeight))
    );
    warnings.push({
      id: 'flow-limit',
      severity: 'warning',
      title: 'Volumetric flow exceeds Sprite hotend rating',
      message: `Peak flow ${peakFlowMm3s.toFixed(1)} mm³/s exceeds ${flowLimit} mm³/s limit for ${filament.id} / ${settings.nozzleDiameter}mm.`,
      fix: {
        label: `Cap Speed to ${safeSpeed} mm/s`,
        patch: { printSpeed: safeSpeed, infillSpeed: safeSpeed, innerWallSpeed: safeSpeed },
      },
    });
  }

  // Speed > M500 max spec
  if (Math.max(settings.printSpeed, settings.infillSpeed) > M500_SPECS.maxSpeedMmS) {
    warnings.push({
      id: 'speed-clamped',
      severity: 'info',
      title: 'Speeds clamped to M500 150 mm/s limit',
      message: 'Sermoon M500 closed-loop motion ceiling is 150 mm/s. G-code feedrates will be clamped safely.',
    });
  }

  return warnings;
}

export function slicePlateSync(
  meshes: SlicerMeshInput[],
  settings: SliceSettings,
  filament: FilamentPreset,
  jobName: string,
  onProgress?: (percent: number, stage: string) => void
): SliceResult {
  if (meshes.length === 0) {
    throw new Error('Add at least one 3D model to the Sermoon M500 build plate before slicing.');
  }

  onProgress?.(5, 'Preparing Sermoon M500 mesh geometry...');

  // Clamp M500 hardware limits
  const maxSpeed = M500_SPECS.maxSpeedMmS;
  const lineWidth = Math.max(0.2, Math.min(1.2, settings.lineWidth));
  const layerHeight = Math.max(M500_SPECS.minLayerHeightMm, Math.min(M500_SPECS.maxLayerHeightMm, settings.layerHeight));
  const firstLayerHeight = Math.max(M500_SPECS.minLayerHeightMm, Math.min(M500_SPECS.maxLayerHeightMm, settings.initialLayerHeight));
  const nozzleTemp = Math.min(M500_SPECS.maxNozzleTempC, Math.max(170, settings.nozzleTemp));
  const nozzleTempFirst = Math.min(M500_SPECS.maxNozzleTempC, Math.max(170, settings.nozzleTempFirstLayer));
  const bedTemp = Math.min(M500_SPECS.maxBedTempC, Math.max(0, settings.bedTemp));
  const bedTempFirst = Math.min(M500_SPECS.maxBedTempC, Math.max(0, settings.bedTempFirstLayer));
  const chamberTemp = Math.min(M500_SPECS.maxChamberTempC, Math.max(0, settings.chamberTemp));

  const clampSpd = (s: number) => Math.max(10, Math.min(maxSpeed, s));
  const spdOuter = clampSpd(settings.outerWallSpeed);
  const spdInner = clampSpd(settings.innerWallSpeed);
  const spdInfill = clampSpd(settings.infillSpeed);
  const spdTopBot = clampSpd(settings.topBottomSpeed);
  const spdFirst = clampSpd(settings.firstLayerSpeed);
  const spdTravel = Math.max(40, Math.min(M500_SPECS.maxTravelSpeedMmS, settings.travelSpeed));
  const spdSupport = clampSpd(Math.min(spdInfill, 85));

  // Build global Z range
  let maxZ = 0;
  let globalBBox: BBox2 = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const m of meshes) {
    if (m.bounds.maxZ > maxZ) maxZ = m.bounds.maxZ;
    if (m.bounds.minX < globalBBox.minX) globalBBox.minX = m.bounds.minX;
    if (m.bounds.maxX > globalBBox.maxX) globalBBox.maxX = m.bounds.maxX;
    if (m.bounds.minY < globalBBox.minY) globalBBox.minY = m.bounds.minY;
    if (m.bounds.maxY > globalBBox.maxY) globalBBox.maxY = m.bounds.maxY;
  }

  // Generate layer Z heights
  const layerHeights: { z: number; h: number }[] = [];
  if (maxZ > 0.05) {
    layerHeights.push({ z: firstLayerHeight, h: firstLayerHeight });
    let z = firstLayerHeight + layerHeight;
    while (z <= maxZ + layerHeight * 0.15) {
      layerHeights.push({ z: Number(z.toFixed(4)), h: layerHeight });
      z += layerHeight;
    }
  }
  const layerCount = layerHeights.length;
  if (layerCount === 0) {
    throw new Error('Model height is too small to slice any layers.');
  }

  onProgress?.(15, `Slicing ${layerCount} layers across ${meshes.length} object(s)...`);

  // Phase 1: Intersect triangles per layer (merge contours across objects)
  const layersContours: Contour2[][] = new Array(layerCount);
  for (let L = 0; L < layerCount; L++) {
    const z = layerHeights[L].z;
    const allContours: Contour2[] = [];
    for (const m of meshes) {
      if (z < m.bounds.minZ - 0.01 || z > m.bounds.maxZ + 0.01) continue;
      const rawSegs = sliceTrianglesAtZ(m.triangles, z);
      const loops = chainSegmentsToLoops(rawSegs, 0.05);
      for (const c of loops) allContours.push(c);
    }
    layersContours[L] = allContours;
    if (L % Math.max(1, Math.floor(layerCount / 20)) === 0) {
      onProgress?.(15 + Math.round((L / layerCount) * 35), `Extracting contours (layer ${L + 1}/${layerCount})...`);
    }
  }

  // Phase 2: Optional Support generation
  let supportSegmentsByLayer: Seg2[][] | null = null;
  if (settings.enableSupport) {
    onProgress?.(55, `Generating ${settings.supportType} supports...`);
    const res = generateSupports(
      layersContours,
      globalBBox,
      layerHeight,
      settings.supportOverhangAngle,
      settings.supportDensity,
      settings.supportType,
      settings.supportPlacement
    );
    supportSegmentsByLayer = res.supportSegmentsByLayer;
  }

  // Phase 3: Toolpath generation + G-code emission
  onProgress?.(65, 'Generating walls, infill, and M500 G-code...');

  const gcodeLines: string[] = [];
  const previewLayers: PreviewLayer[] = [];
  const timeByFeature = emptyTimeByFeature();

  let totalTimeSec = 0;
  let totalExtrusionMm = 0;
  let peakFlow = 0;
  let maxSpeedUsed = 0;

  let curX = 0;
  let curY = 0;
  let curZ = 0;
  let curE = 0;
  let lastFeed = -1;
  let isRetracted = false;

  const infillSpacing =
    settings.infillDensity <= 0
      ? 0
      : Math.max(lineWidth * 1.15, (lineWidth * 100) / settings.infillDensity);

  // Reserve header index — we'll patch metadata stats once known
  const headerPlaceholderIndex = gcodeLines.length;
  gcodeLines.push(';HEADER_PLACEHOLDER');

  // Safe Z feedrate for Sermoon M500 (10 mm/s = 600 mm/min, matching Creality Sermoon/CR-M4 limits)
  const SAFE_Z_FEED_MM_MIN = 600;

  // --- Creality Sermoon M500 Start G-code ---
  // Mirrors the test files Creality ships with the printer (Creality Print V4.3.6): bed first, then
  // the nozzle straight to print temperature, home, two short purge lines. No full-bed probe there.
  gcodeLines.push('; --- Sermoon M500 Industrial Start Sequence ---');
  gcodeLines.push('G90 ; absolute positioning');
  gcodeLines.push('G21 ; millimeters');
  gcodeLines.push('M107 ; ensure part cooling fan off for layer 1');
  if (settings.enableAirPurifier) {
    gcodeLines.push('M106 P3 S255 ; enable HEPA / activated carbon air purifier');
  }
  if (chamberTemp > 0) {
    gcodeLines.push(`M141 S${chamberTemp} ; start active chamber heater`);
  }
  gcodeLines.push(`M140 S${bedTempFirst} ; start hotbed heating`);
  gcodeLines.push('M105');
  if (chamberTemp > 0) {
    gcodeLines.push(`M191 S${chamberTemp} ; wait for chamber target`);
    if (settings.heatSoakMinutes > 0) {
      gcodeLines.push(`G4 S${Math.round(settings.heatSoakMinutes * 60)} ; chamber thermal soak dwell`);
    }
  }
  gcodeLines.push(`M190 S${bedTempFirst} ; wait for Carborundum glass bed`);
  gcodeLines.push(`M104 S${nozzleTempFirst} ; heat nozzle to print temperature`);
  gcodeLines.push('M82 ; absolute extrusion');
  gcodeLines.push('M220 S100 ; reset speed override');
  gcodeLines.push('M221 S100 ; reset flow override');
  gcodeLines.push('G28 ; home all axes');
  if (settings.enableAutoLeveling) {
    gcodeLines.push('G29 ; CR-Touch 5x5 auto bed mesh leveling');
  }
  gcodeLines.push('G92 E0');
  gcodeLines.push(`G1 Z2.0 F${SAFE_Z_FEED_MM_MIN}`);
  gcodeLines.push('G1 X10.1 Y20 Z0.28 F5000 ; move to purge start');
  gcodeLines.push(`M109 S${nozzleTempFirst} ; wait for nozzle`);
  gcodeLines.push('G1 X10.1 Y145 Z0.28 F1500 E15 ; first purge line');
  gcodeLines.push('G1 X10.4 Y145 Z0.28 F5000');
  gcodeLines.push('G1 X10.4 Y20 Z0.28 F1500 E30 ; second purge line');
  gcodeLines.push('G92 E0');
  gcodeLines.push('G1 E-1 F1800 ; retract a bit');
  gcodeLines.push(`G1 Z2.0 F${SAFE_Z_FEED_MM_MIN}`);
  gcodeLines.push('G1 E0 F1800');
  gcodeLines.push('G92 E0');
  curX = 10.4; curY = 20; curZ = 2; curE = 0; lastFeed = 1800;

  let emptyUpperLayers = 0;

  for (let L = 0; L < layerCount; L++) {
    const { z, h } = layerHeights[L];
    const contours = layersContours[L];
    const isFirst = L === 0;
    const isTopBottom = L < settings.bottomShellLayers || L >= layerCount - settings.topShellLayers;

    gcodeLines.push(`;LAYER:${L}`);
    gcodeLines.push(`;Z:${f(z, 3)}`);
    if (L > 0 && !isRetracted) {
      gcodeLines.push('G92 E0 ; reset extruder axis per layer');
      curE = 0;
    }
    if (L === 0) {
      gcodeLines.push('M204 S500 ; first layer acceleration');
    } else if (L === 1) {
      gcodeLines.push('M204 S1000 ; print acceleration');
      if (nozzleTemp !== nozzleTempFirst) gcodeLines.push(`M104 S${nozzleTemp} ; layer 2 nozzle temp`);
      if (bedTemp !== bedTempFirst) gcodeLines.push(`M140 S${bedTemp} ; layer 2 bed temp`);
      const pct = layerCount <= 2 ? 1.0 : 0.35;
      const fanVal = Math.round(((settings.modelFanSpeed * pct) / 100) * 255);
      gcodeLines.push(`M106 S${fanVal} ; model cooling fan ramp (${Math.round(pct * 100)}%)`);
      if (layerCount <= 3 && settings.chamberFanSpeed > 0) {
        gcodeLines.push(`M106 P2 S${Math.round((settings.chamberFanSpeed / 100) * 255)} ; chamber circulation fan`);
      }
    } else if (L === 2) {
      const fanVal = Math.round(((settings.modelFanSpeed * 0.7) / 100) * 255);
      gcodeLines.push(`M106 S${fanVal} ; model cooling fan ramp (70%)`);
    } else if (L === 3) {
      const fanVal = Math.round((settings.modelFanSpeed / 100) * 255);
      gcodeLines.push(`M106 S${fanVal} ; model cooling fan full target`);
      if (settings.chamberFanSpeed > 0) {
        gcodeLines.push(`M106 P2 S${Math.round((settings.chamberFanSpeed / 100) * 255)} ; chamber circulation fan`);
      }
    }

    const batchMap = new Map<ToolpathFeature, { pos: number[]; spd: number[]; flow: number[]; dur: number[] }>();
    const addBatchSeg = (
      feature: ToolpathFeature,
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      speed: number,
      flow: number,
      dur: number
    ) => {
      let b = batchMap.get(feature);
      if (!b) {
        b = { pos: [], spd: [], flow: [], dur: [] };
        batchMap.set(feature, b);
      }
      b.pos.push(x1, y1, z, x2, y2, z);
      b.spd.push(speed);
      b.flow.push(flow);
      b.dur.push(dur);
    };

    const emitFeed = (feedMmMin: number): string => {
      const rf = Math.round(feedMmMin);
      if (rf !== lastFeed) {
        lastFeed = rf;
        return ` F${rf}`;
      }
      return '';
    };

    const emitMove = (
      feature: ToolpathFeature,
      tx: number,
      ty: number,
      extrude: boolean,
      speed: number
    ) => {
      const clampedSpd = extrude ? Math.min(maxSpeed, speed) : spdTravel;
      const dist = Math.hypot(tx - curX, ty - curY);
      if (dist < 1e-4) return;
      const dur = dist / clampedSpd;
      totalTimeSec += dur;
      timeByFeature[feature] += dur;

      if (extrude) {
        if (isRetracted) {
          if (settings.zHop > 0) gcodeLines.push(`G0 Z${f(z, 3)}${emitFeed(SAFE_Z_FEED_MM_MIN)}`);
          curE += settings.retractLength;
          gcodeLines.push(`G1 E${f(curE, 4)}${emitFeed(settings.retractSpeed * 60)}`);
          isRetracted = false;
        }
        const volMm3 = dist * lineWidth * h * settings.flowMultiplier;
        const dE = volMm3 / FILAMENT_AREA_MM2;
        const flow = (volMm3 / dist) * clampedSpd; // mm^3/s
        if (flow > peakFlow) peakFlow = flow;
        if (clampedSpd > maxSpeedUsed) maxSpeedUsed = clampedSpd;

        curE += dE;
        totalExtrusionMm += dE;
        gcodeLines.push(`G1 X${f(tx)} Y${f(ty)} E${f(curE, 4)}${emitFeed(clampedSpd * 60)}`);
        addBatchSeg(feature, curX, curY, tx, ty, clampedSpd, flow, dur);
      } else {
        if (dist > 3.0 && !isRetracted && settings.retractLength > 0) {
          curE -= settings.retractLength;
          gcodeLines.push(`G1 E${f(curE, 4)}${emitFeed(settings.retractSpeed * 60)}`);
          if (settings.zHop > 0) gcodeLines.push(`G0 Z${f(z + settings.zHop, 3)}${emitFeed(SAFE_Z_FEED_MM_MIN)}`);
          isRetracted = true;
        }
        gcodeLines.push(`G0 X${f(tx)} Y${f(ty)}${emitFeed(clampedSpd * 60)}`);
        addBatchSeg('travel', curX, curY, tx, ty, clampedSpd, 0, dur);
      }
      curX = tx;
      curY = ty;
    };

    const emitSegments = (feature: ToolpathFeature, segs: Seg2[], speed: number) => {
      if (segs.length === 0) return;
      gcodeLines.push(`;TYPE:${feature.toUpperCase()}`);
      const isZigzag = feature === 'top_bottom' || feature === 'infill' || feature === 'support';
      for (const s of segs) {
        let sx1 = s.x1, sy1 = s.y1, sx2 = s.x2, sy2 = s.y2;
        if (isZigzag) {
          const d1 = (sx1 - curX) ** 2 + (sy1 - curY) ** 2;
          const d2 = (sx2 - curX) ** 2 + (sy2 - curY) ** 2;
          if (d2 < d1) {
            sx1 = s.x2; sy1 = s.y2;
            sx2 = s.x1; sy2 = s.y1;
          }
        }
        if (Math.hypot(sx1 - curX, sy1 - curY) > 0.25) {
          emitMove('travel', sx1, sy1, false, spdTravel);
        }
        emitMove(feature, sx2, sy2, true, speed);
      }
    };

    // Move Z cleanly at safe Sermoon M500 Z speed
    if (Math.abs(z - curZ) > 1e-4) {
      gcodeLines.push(`G1 Z${f(z, 3)}${emitFeed(SAFE_Z_FEED_MM_MIN)}`);
      curZ = z;
    }

    // 1. Brim / Skirt on layer 0
    if (isFirst && contours.length > 0 && settings.adhesionType !== 'none') {
      const brimSegs: Seg2[] = [];
      const outerContours = contours.filter((c) => !c.isHole);
      if (settings.adhesionType === 'brim') {
        const rings = Math.max(2, Math.round(settings.brimWidth / lineWidth));
        for (const c of outerContours) {
          for (let r = rings; r >= 1; r--) {
            const expanded = offsetPolygon(c.points, r * lineWidth);
            if (expanded) brimSegs.push(...loopToSegments(expanded));
          }
        }
      } else if (settings.adhesionType === 'skirt') {
        const loops = Math.max(1, settings.skirtLoops);
        for (const c of outerContours) {
          for (let r = loops; r >= 1; r--) {
            const expanded = offsetPolygon(c.points, settings.skirtDistance + (r - 1) * lineWidth);
            if (expanded) brimSegs.push(...loopToSegments(expanded));
          }
        }
      }
      emitSegments('brim_skirt', brimSegs, spdFirst);
    }

    // 2. Supports
    if (supportSegmentsByLayer && supportSegmentsByLayer[L].length > 0) {
      emitSegments('support', supportSegmentsByLayer[L], isFirst ? spdFirst : spdSupport);
    }

    // 3. Perimeters (Outer wall + Inner walls)
    const outerSegs: Seg2[] = [];
    const innerSegs: Seg2[] = [];
    const innerFillContours: Contour2[] = [];
    const wallCount = Math.max(1, settings.wallLoops);

    for (const c of contours) {
      // Outer wall shifted half-lineWidth inward (for CCW outer) or outward (for CW hole)
      let outerPoly = offsetPolygon(c.points, -lineWidth * 0.5);
      if (!outerPoly) {
        // Fallback for thin walls slightly narrower than lineWidth so upper layers are not silently dropped
        outerPoly = offsetPolygon(c.points, -lineWidth * 0.2);
      }
      if (!outerPoly && !c.isHole && Math.abs(c.area) >= 0.25) {
        outerPoly = c.points;
      }
      if (!outerPoly) continue;
      outerSegs.push(...loopToSegments(outerPoly));

      let currentPoly: Pt2[] = outerPoly;
      for (let w = 1; w < wallCount; w++) {
        const nextPoly = offsetPolygon(currentPoly, -lineWidth);
        if (!nextPoly) break;
        innerSegs.push(...loopToSegments(nextPoly));
        currentPoly = nextPoly;
      }

      const fillBoundary = offsetPolygon(currentPoly, -lineWidth * 0.5);
      if (fillBoundary) {
        innerFillContours.push({
          points: fillBoundary,
          area: c.area,
          isHole: c.isHole,
          bbox: c.bbox,
        });
      }
    }

    emitSegments('inner_wall', innerSegs, isFirst ? spdFirst : spdInner);
    emitSegments('outer_wall', outerSegs, isFirst ? spdFirst : spdOuter);

    // 4. Top / Bottom solid skin OR Sparse Infill
    if (innerFillContours.length > 0) {
      const layerBB = unionBBox(innerFillContours);
      if (isTopBottom) {
        const skinCandidates = generateRectilinearLines(layerBB, lineWidth * 0.98, L % 2 === 0);
        const clippedSkin: Seg2[] = [];
        for (const cand of skinCandidates) {
          clippedSkin.push(...clipSegmentToContours(cand.x1, cand.y1, cand.x2, cand.y2, innerFillContours));
        }
        emitSegments('top_bottom', clippedSkin, isFirst ? spdFirst : spdTopBot);
      } else if (infillSpacing > 0) {
        const candidates = generateInfillCandidates(layerBB, infillSpacing, settings.infillPattern, L, z);
        const clippedInfill: Seg2[] = [];
        for (const cand of candidates) {
          clippedInfill.push(...clipSegmentToContours(cand.x1, cand.y1, cand.x2, cand.y2, innerFillContours));
        }
        emitSegments('infill', clippedInfill, spdInfill);
      }
    }

    const batches: PreviewSegmentBatch[] = [];
    let hasExtrusionOnLayer = false;
    for (const [feature, b] of batchMap.entries()) {
      if (feature !== 'travel' && b.pos.length > 0) hasExtrusionOnLayer = true;
      batches.push({
        feature,
        positions: new Float32Array(b.pos),
        speeds: new Float32Array(b.spd),
        flows: new Float32Array(b.flow),
        durations: new Float32Array(b.dur),
      });
    }
    if (L > 0 && !hasExtrusionOnLayer) {
      emptyUpperLayers += 1;
    }
    previewLayers.push({ index: L, z, layerHeight: h, segments: batches });

    if (L % Math.max(1, Math.floor(layerCount / 20)) === 0) {
      onProgress?.(65 + Math.round((L / layerCount) * 32), `Emitting G-code (layer ${L + 1}/${layerCount})...`);
    }
  }

  // --- Sermoon M500 Safe End G-code ---
  gcodeLines.push('; --- Sermoon M500 Safe Cooldown & Park ---');
  gcodeLines.push('G91 ; relative positioning');
  gcodeLines.push(`G1 E-${f(settings.retractLength + 1.5, 2)} F2400 ; final retract`);
  gcodeLines.push(`G0 Z5 F${SAFE_Z_FEED_MM_MIN} ; clear model`);
  gcodeLines.push('G90 ; absolute positioning');
  gcodeLines.push('G0 X0 Y0 F3000 ; park clear of the print');
  gcodeLines.push('M104 S0 ; turn off hotend');
  gcodeLines.push('M140 S0 ; turn off hotbed');
  if (chamberTemp > 0) {
    gcodeLines.push('M141 S0 ; turn off chamber heater');
  }
  gcodeLines.push('M107 ; turn off part cooling fan');
  gcodeLines.push('M106 P2 S0 ; turn off chamber circulation fan');
  if (settings.enableAirPurifier) {
    gcodeLines.push('M106 P3 S0 ; turn off HEPA air purifier');
  }
  gcodeLines.push('M84 X Y E ; release steppers but keep Z holding');
  if (settings.printAndTurnOff) {
    gcodeLines.push(';PRINT_AND_TURN_OFF:1');
    gcodeLines.push('M81 ; automatic power-off after cooldown');
  }

  // Add realistic thermal prep time (~180s for bed/nozzle/chamber) + heat soak
  const prepTimeSec = 120 + (chamberTemp > 0 ? chamberTemp * 3 : 0) + settings.heatSoakMinutes * 60;
  const printTimeSeconds = Math.round(totalTimeSec + prepTimeSec);

  const filamentVolumeCm3 = (totalExtrusionMm * FILAMENT_AREA_MM2) / 1000;
  const filamentWeightG = Number((filamentVolumeCm3 * filament.densityGcm3).toFixed(2));
  const filamentCost = Number(((filamentWeightG / 1000) * filament.costPerKg).toFixed(2));

  // Patch header metadata block
  const headerLines = [
    `;PRINTER:${M500_SPECS.model}`,
    `;BUILD_VOLUME:510x510x610`,
    `;GENERATED_BY:Creality Print M500 Web`,
    `;NOZZLE_DIAMETER:${settings.nozzleDiameter}`,
    `;FILAMENT:${filament.id}`,
    `;LAYER_HEIGHT:${layerHeight}`,
    `;LAYER_COUNT:${layerCount}`,
    `;NOZZLE_TEMP:${nozzleTemp}`,
    `;BED_TEMP:${bedTemp}`,
    `;CHAMBER_TEMP:${chamberTemp}`,
    `;AIR_PURIFIER:${settings.enableAirPurifier ? 1 : 0}`,
    `;AUTO_LEVELING:${settings.enableAutoLeveling ? 1 : 0}`,
    `;TIME:${printTimeSeconds}`,
    `;FILAMENT_USED_MM:${f(totalExtrusionMm, 1)}`,
    `;FILAMENT_USED_G:${f(filamentWeightG, 2)}`,
    `;PEAK_FLOW_MM3S:${f(peakFlow, 2)}`,
    `;MINX:${f(globalBBox.minX, 1)}`,
    `;MAXX:${f(globalBBox.maxX, 1)}`,
    `;MINY:${f(globalBBox.minY, 1)}`,
    `;MAXY:${f(globalBBox.maxY, 1)}`,
    `;MAXZ:${f(maxZ, 1)}`,
    `;FLAVOR:Marlin`,
  ];
  gcodeLines[headerPlaceholderIndex] = headerLines.join('\n');

  const gcode = gcodeLines.join('\n');
  const warnings = buildPreflightWarnings(meshes, settings, filament, peakFlow);
  if (layerCount === 1) {
    warnings.unshift({
      id: 'single-layer',
      severity: 'critical',
      title: 'Only 1 layer generated',
      message: `Model height is only ${maxZ.toFixed(2)} mm, so only one layer will print. If your STL/OBJ was exported in meters or inches instead of millimeters, scale it up in Prepare.`,
    });
  }
  if (emptyUpperLayers > 0) {
    warnings.push({
      id: 'empty-upper-layers',
      severity: 'warning',
      title: `${emptyUpperLayers} upper layer(s) have no extrusion`,
      message: 'Some upper layers produced zero printable contours. Check for non-manifold mesh faces or walls thinner than the nozzle diameter.',
    });
  }

  onProgress?.(100, 'Slicing complete');

  return {
    gcode,
    layers: previewLayers,
    jobName,
    stats: {
      printTimeSeconds,
      timeByFeature,
      filamentLengthMm: Number(totalExtrusionMm.toFixed(1)),
      filamentWeightG,
      filamentCost,
      spoolPercent1kg: Number(((filamentWeightG / 1000) * 100).toFixed(1)),
      spoolPercent2500g: Number(((filamentWeightG / 2500) * 100).toFixed(1)),
      layerCount,
      peakFlowMm3s: Number(peakFlow.toFixed(2)),
      maxSpeedMmS: Number(maxSpeedUsed.toFixed(1)),
      warnings,
      lineCount: gcodeLines.length + headerLines.length - 1,
      sourceFileName: jobName,
      filamentId: filament.id,
      nozzleDiameter: settings.nozzleDiameter,
      chamberTemp,
      bedTemp,
      nozzleTemp,
    },
  };
}

import * as THREE from 'three';
import { mergeNormalized } from './modelLoaders.ts';

export type SampleModelId =
  | 'flange_bracket'
  | 'calibration_cube'
  | 'overhang_arch'
  | 'gear_housing'
  | 'bed_level_test';

export interface SampleModelDef {
  id: SampleModelId;
  name: string;
  description: string;
  dimensionsLabel: string;
  build: () => THREE.BufferGeometry;
}

/**
 * Industrial Flange Bracket (180 x 180 x 65 mm):
 * Circular base flange with 4 bolt holes, central through-bore, vertical collar, and 4 gusset ribs.
 */
function buildFlangeBracket(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Base flange with outer radius 90mm, inner bore 34mm, 4 bolt holes radius 10mm at r=68mm
  const flangeShape = new THREE.Shape();
  flangeShape.absarc(0, 0, 90, 0, Math.PI * 2, false);

  const centerBore = new THREE.Path();
  centerBore.absarc(0, 0, 34, 0, Math.PI * 2, true);
  flangeShape.holes.push(centerBore);

  for (let i = 0; i < 4; i++) {
    const angle = (i * Math.PI) / 2 + Math.PI / 4;
    const hole = new THREE.Path();
    hole.absarc(Math.cos(angle) * 68, Math.sin(angle) * 68, 9, 0, Math.PI * 2, true);
    flangeShape.holes.push(hole);
  }

  const flange = new THREE.ExtrudeGeometry(flangeShape, {
    depth: 14,
    bevelEnabled: false,
    curveSegments: 36,
  });
  flange.rotateX(-Math.PI / 2);
  parts.push(flange);

  // Vertical collar (outer 48mm, inner 34mm, height 65mm total)
  const collarShape = new THREE.Shape();
  collarShape.absarc(0, 0, 48, 0, Math.PI * 2, false);
  const collarHole = new THREE.Path();
  collarHole.absarc(0, 0, 34, 0, Math.PI * 2, true);
  collarShape.holes.push(collarHole);

  const collar = new THREE.ExtrudeGeometry(collarShape, {
    depth: 65,
    bevelEnabled: false,
    curveSegments: 36,
  });
  collar.rotateX(-Math.PI / 2);
  parts.push(collar);

  // 4 triangular gusset ribs along X and Z axes
  for (let i = 0; i < 4; i++) {
    const ribShape = new THREE.Shape();
    ribShape.moveTo(45, 14);
    ribShape.lineTo(86, 14);
    ribShape.lineTo(45, 54);
    ribShape.closePath();

    const rib = new THREE.ExtrudeGeometry(ribShape, {
      depth: 10,
      bevelEnabled: false,
    });
    rib.translate(0, 0, -5);
    rib.rotateY((i * Math.PI) / 2);
    parts.push(rib);
  }

  const merged = mergeNormalized(parts);
  parts.forEach((p) => p.dispose());
  return merged;
}

/**
 * M500 Calibration Cube (40 x 40 x 40 mm) with chamfered top recess and side step marks.
 */
function buildCalibrationCube(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const main = new THREE.BoxGeometry(40, 34, 40);
  main.translate(0, 17, 0);
  parts.push(main);

  // Hollow top rim (4 wall bars creating a 24x24x6mm recess)
  const rimNorth = new THREE.BoxGeometry(40, 6, 8);
  rimNorth.translate(0, 37, -16);
  const rimSouth = new THREE.BoxGeometry(40, 6, 8);
  rimSouth.translate(0, 37, 16);
  const rimWest = new THREE.BoxGeometry(8, 6, 24);
  rimWest.translate(-16, 37, 0);
  const rimEast = new THREE.BoxGeometry(8, 6, 24);
  rimEast.translate(16, 37, 0);
  parts.push(rimNorth, rimSouth, rimWest, rimEast);

  // Raised alignment lugs on X+ and Z+ faces for orientation verification
  const xLug = new THREE.BoxGeometry(3, 18, 12);
  xLug.translate(19.5, 18, 0);
  const zLug = new THREE.BoxGeometry(12, 18, 3);
  zLug.translate(0, 18, 19.5);
  parts.push(xLug, zLug);

  const merged = mergeNormalized(parts);
  parts.forEach((p) => p.dispose());
  return merged;
}

/**
 * Overhang Stress Arch (120 x 50 x 75 mm):
 * Demonstrates bridge + stepped 45°/60°/70° overhangs for Overhang Inspector and Support Generator.
 */
function buildOverhangArch(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Two vertical pillars
  const leftPillar = new THREE.BoxGeometry(26, 75, 42);
  leftPillar.translate(-47, 37.5, 0);
  const rightPillar = new THREE.BoxGeometry(26, 75, 42);
  rightPillar.translate(47, 37.5, 0);
  parts.push(leftPillar, rightPillar);

  // Flat top bridge spanning between pillars (68mm unsupported bridge!)
  const bridge = new THREE.BoxGeometry(120, 12, 42);
  bridge.translate(0, 69, 0);
  parts.push(bridge);

  // Stepped overhanging cantilevers on the right outer side (45°, 60°, 70° test)
  const step1 = new THREE.BoxGeometry(18, 10, 30);
  step1.translate(64, 30, 0);
  const step2 = new THREE.BoxGeometry(26, 10, 30);
  step2.translate(68, 45, 0);
  const step3 = new THREE.BoxGeometry(32, 10, 30);
  step3.translate(71, 60, 0);
  parts.push(step1, step2, step3);

  // Sloped 45° chamfer wing on left side
  const wingShape = new THREE.Shape();
  wingShape.moveTo(-60, 18);
  wingShape.lineTo(-86, 44);
  wingShape.lineTo(-60, 44);
  wingShape.closePath();
  const wing = new THREE.ExtrudeGeometry(wingShape, { depth: 30, bevelEnabled: false });
  wing.translate(0, 0, -15);
  parts.push(wing);

  const merged = mergeNormalized(parts);
  parts.forEach((p) => p.dispose());
  return merged;
}

/**
 * Large Gear Housing (260 x 260 x 110 mm):
 * Showcases Sermoon M500 industrial capacity and triggers Warp Guard advice when slicing ABS/PA/PC.
 */
function buildGearHousing(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Rounded-corner outer housing plate
  const r = 24;
  const hw = 130;
  const outer = new THREE.Shape();
  outer.moveTo(-hw + r, -hw);
  outer.lineTo(hw - r, -hw);
  outer.quadraticCurveTo(hw, -hw, hw, -hw + r);
  outer.lineTo(hw, hw - r);
  outer.quadraticCurveTo(hw, hw, hw - r, hw);
  outer.lineTo(-hw + r, hw);
  outer.quadraticCurveTo(-hw, hw, -hw, hw - r);
  outer.lineTo(-hw, -hw + r);
  outer.quadraticCurveTo(-hw, -hw, -hw + r, -hw);

  const innerCavity = new THREE.Path();
  innerCavity.absarc(0, 0, 88, 0, Math.PI * 2, true);
  outer.holes.push(innerCavity);

  const base = new THREE.ExtrudeGeometry(outer, { depth: 18, bevelEnabled: false, curveSegments: 24 });
  base.rotateX(-Math.PI / 2);
  parts.push(base);

  // Cylindrical drum wall
  const drum = new THREE.Shape();
  drum.absarc(0, 0, 108, 0, Math.PI * 2, false);
  const drumHole = new THREE.Path();
  drumHole.absarc(0, 0, 88, 0, Math.PI * 2, true);
  drum.holes.push(drumHole);

  const drumGeo = new THREE.ExtrudeGeometry(drum, { depth: 110, bevelEnabled: false, curveSegments: 36 });
  drumGeo.rotateX(-Math.PI / 2);
  parts.push(drumGeo);

  // 6 external stiffener fins
  for (let i = 0; i < 6; i++) {
    const fin = new THREE.BoxGeometry(22, 85, 14);
    fin.translate(115, 42.5, 0);
    fin.rotateY((i * Math.PI) / 3);
    parts.push(fin);
  }

  // Top bearing lip
  const lip = new THREE.Shape();
  lip.absarc(0, 0, 118, 0, Math.PI * 2, false);
  const lipHole = new THREE.Path();
  lipHole.absarc(0, 0, 76, 0, Math.PI * 2, true);
  lip.holes.push(lipHole);
  const lipGeo = new THREE.ExtrudeGeometry(lip, { depth: 10, bevelEnabled: false, curveSegments: 36 });
  lipGeo.rotateX(-Math.PI / 2);
  lipGeo.translate(0, 100, 0);
  parts.push(lipGeo);

  const merged = mergeNormalized(parts);
  parts.forEach((p) => p.dispose());
  return merged;
}

/**
 * M500 5-Point Bed Level Test (460 x 460 x 1.2 mm):
 * 5 adhesion pads spanning the 510x510 Carborundum glass bed connected by diagonal test strips.
 */
function buildBedLevelTest(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const positions: [number, number][] = [
    [0, 0],
    [-200, -200],
    [200, -200],
    [-200, 200],
    [200, 200],
  ];

  for (const [x, z] of positions) {
    const pad = new THREE.CylinderGeometry(30, 30, 1.2, 24);
    pad.translate(x, 0.6, z);
    parts.push(pad);
  }

  // Thin diagonal connector strips
  const diagLen = Math.hypot(400, 400);
  const d1 = new THREE.BoxGeometry(diagLen, 0.9, 6);
  d1.rotateY(Math.PI / 4);
  d1.translate(0, 0.45, 0);
  const d2 = new THREE.BoxGeometry(diagLen, 0.9, 6);
  d2.rotateY(-Math.PI / 4);
  d2.translate(0, 0.45, 0);
  parts.push(d1, d2);

  // Outer perimeter frame bars
  const h = 400;
  const n = new THREE.BoxGeometry(h, 0.9, 5);
  n.translate(0, 0.45, -200);
  const s = new THREE.BoxGeometry(h, 0.9, 5);
  s.translate(0, 0.45, 200);
  const w = new THREE.BoxGeometry(5, 0.9, h);
  w.translate(-200, 0.45, 0);
  const e = new THREE.BoxGeometry(5, 0.9, h);
  e.translate(200, 0.45, 0);
  parts.push(n, s, w, e);

  const merged = mergeNormalized(parts);
  parts.forEach((p) => p.dispose());
  return merged;
}

export const SAMPLE_MODELS: SampleModelDef[] = [
  {
    id: 'flange_bracket',
    name: 'Industrial Flange Bracket',
    description: 'Bolt-hole base flange, vertical collar, and structural ribs.',
    dimensionsLabel: '180 × 180 × 65 mm',
    build: buildFlangeBracket,
  },
  {
    id: 'calibration_cube',
    name: 'M500 Calibration Cube',
    description: '40mm accuracy cube with recessed top and axis orientation lugs.',
    dimensionsLabel: '40 × 40 × 40 mm',
    build: buildCalibrationCube,
  },
  {
    id: 'overhang_arch',
    name: 'Overhang Stress Arch',
    description: 'Bridge & stepped overhangs to test Overhang Inspector & supports.',
    dimensionsLabel: '172 × 42 × 75 mm',
    build: buildOverhangArch,
  },
  {
    id: 'gear_housing',
    name: 'Large Gear Housing',
    description: 'Large industrial drum enclosure testing 510mm bed warp control.',
    dimensionsLabel: '260 × 260 × 110 mm',
    build: buildGearHousing,
  },
  {
    id: 'bed_level_test',
    name: 'M500 5-Point Bed Level Test',
    description: 'Full-bed CR-Touch first-layer diagnostic spanning 460 × 460 mm.',
    dimensionsLabel: '460 × 460 × 1.2 mm',
    build: buildBedLevelTest,
  },
];

export function createSampleModel(id: SampleModelId): { name: string; geometry: THREE.BufferGeometry } {
  const def = SAMPLE_MODELS.find((m) => m.id === id) ?? SAMPLE_MODELS[0];
  return { name: def.name, geometry: def.build() };
}

export type NozzleDiameter = 0.4 | 0.6 | 0.8 | 1.0;

export type FilamentId =
  | 'PLA'
  | 'PETG'
  | 'ABS'
  | 'ASA'
  | 'PA'
  | 'PET'
  | 'TPU'
  | 'PC'
  | 'PC-ABS'
  | 'PLA-CF'
  | 'PA-CF'
  | 'PET-CF';

export type InfillPattern =
  | 'rectilinear'
  | 'grid'
  | 'gyroid'
  | 'honeycomb'
  | 'cubic'
  | 'lightning';

export type SupportType = 'normal' | 'tree';
export type SupportPlacement = 'touching_buildplate' | 'everywhere';
export type AdhesionType = 'none' | 'skirt' | 'brim';
export type SeamPosition = 'nearest' | 'rear' | 'aligned' | 'random';

export type ToolpathFeature =
  | 'outer_wall'
  | 'inner_wall'
  | 'top_bottom'
  | 'infill'
  | 'support'
  | 'brim_skirt'
  | 'travel';

export interface ModelTransform {
  /** Position in printer coordinates (mm): X center [0..510], Y center [0..510], Z bottom [0..610] */
  x: number;
  y: number;
  z: number;
  /** Euler rotation in degrees around Three.js axes (X, Y, Z) */
  rotX: number;
  rotY: number;
  rotZ: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
}

export interface PrinterBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  sizeX: number;
  sizeY: number;
  sizeZ: number;
  inBounds: boolean;
}

export interface FilamentPreset {
  id: FilamentId;
  name: string;
  category: 'Standard' | 'Engineering' | 'Flexible' | 'Carbon Fiber';
  colorHex: string;
  densityGcm3: number;
  costPerKg: number;
  nozzleTemp: number;
  nozzleTempFirstLayer: number;
  bedTemp: number;
  bedTempFirstLayer: number;
  chamberTemp: number;
  modelFanSpeed: number; // 0..100
  chamberFanSpeed: number; // 0..100
  airPurifier: boolean;
  retractLengthMm: number;
  retractSpeedMmS: number;
  maxPrintSpeedMmS: number;
  maxVolumetricFlowMm3s: number;
  brimRecommended: boolean;
  hardenedNozzleRequired: boolean;
  notes: string;
}

export interface SliceSettings {
  // Hardware
  nozzleDiameter: NozzleDiameter;
  filamentId: FilamentId;
  nozzleTemp: number;
  nozzleTempFirstLayer: number;
  bedTemp: number;
  bedTempFirstLayer: number;
  chamberTemp: number;

  // Quality
  layerHeight: number;
  initialLayerHeight: number;
  lineWidth: number;
  seamPosition: SeamPosition;
  ironing: boolean;

  // Strength
  wallLoops: number;
  topShellLayers: number;
  bottomShellLayers: number;
  infillDensity: number; // 0..100
  infillPattern: InfillPattern;

  // Speed
  printSpeed: number; // mm/s (clamped <= 150)
  outerWallSpeed: number;
  innerWallSpeed: number;
  infillSpeed: number;
  topBottomSpeed: number;
  firstLayerSpeed: number;
  travelSpeed: number;
  retractLength: number;
  retractSpeed: number;
  zHop: number;

  // Support
  enableSupport: boolean;
  supportType: SupportType;
  supportPlacement: SupportPlacement;
  supportOverhangAngle: number; // deg from horizontal
  supportDensity: number; // 0..100

  // Adhesion
  adhesionType: AdhesionType;
  brimWidth: number;
  skirtLoops: number;
  skirtDistance: number;

  // Chamber, Cooling & Start/End M500
  modelFanSpeed: number; // 0..100
  chamberFanSpeed: number; // 0..100
  enableAirPurifier: boolean;
  enableAutoLeveling: boolean;
  heatSoakMinutes: number;
  printAndTurnOff: boolean;
  flowMultiplier: number; // 0.5..1.5
}

export interface ProcessPreset {
  id: string;
  name: string;
  description: string;
  layerHeight: number;
  initialLayerHeight: number;
  wallLoops: number;
  topShellLayers: number;
  bottomShellLayers: number;
  infillDensity: number;
  infillPattern: InfillPattern;
  printSpeed: number;
  outerWallSpeed: number;
  innerWallSpeed: number;
  infillSpeed: number;
  topBottomSpeed: number;
  firstLayerSpeed: number;
}

export interface PreflightFix {
  label: string;
  patch: Partial<SliceSettings>;
}

export interface PreflightWarning {
  id: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  fix?: PreflightFix;
}

export interface PreviewSegmentBatch {
  feature: ToolpathFeature;
  /** Packed [x0, y0, z0, x1, y1, z1, ...] in printer coords (mm) */
  positions: Float32Array;
  /** Per-segment speed (mm/s) */
  speeds: Float32Array;
  /** Per-segment volumetric flow (mm^3/s) */
  flows: Float32Array;
  /** Per-segment duration (s) */
  durations: Float32Array;
}

export interface PreviewLayer {
  index: number;
  z: number;
  layerHeight: number;
  segments: PreviewSegmentBatch[];
}

export interface SliceStats {
  printTimeSeconds: number;
  timeByFeature: Record<ToolpathFeature, number>;
  filamentLengthMm: number;
  filamentWeightG: number;
  filamentCost: number;
  spoolPercent1kg: number;
  spoolPercent2500g: number;
  layerCount: number;
  peakFlowMm3s: number;
  maxSpeedMmS: number;
  warnings: PreflightWarning[];
  lineCount: number;
  sourceFileName: string;
  filamentId: FilamentId;
  nozzleDiameter: NozzleDiameter;
  chamberTemp: number;
  bedTemp: number;
  nozzleTemp: number;
}

export interface SliceResult {
  gcode: string;
  layers: PreviewLayer[];
  stats: SliceStats;
  jobName: string;
}

export interface SlicerMeshInput {
  id: string;
  name: string;
  /** Flat world-space triangles in canonical printer coords: 9 floats per triangle */
  triangles: Float32Array;
  bounds: PrinterBounds;
}

export type SlicerWorkerRequest = {
  type: 'slice';
  meshes: SlicerMeshInput[];
  settings: SliceSettings;
  filament: FilamentPreset;
  jobName: string;
};

export type SlicerWorkerResponse =
  | { type: 'progress'; percent: number; stage: string }
  | { type: 'done'; result: SliceResult }
  | { type: 'error'; message: string };

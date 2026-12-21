export type ConnectionMode = 'simulator' | 'creality_ws' | 'moonraker';

export type PrinterState =
  | 'DISCONNECTED'
  | 'IDLE'
  | 'HEATING'
  | 'PRINTING'
  | 'PAUSED'
  | 'LEVELING'
  | 'ERROR'
  | 'ESTOP';

export interface TemperatureReading {
  current: number;
  target: number;
}

export interface TemperatureHistoryPoint {
  timestamp: number;
  nozzle: number;
  nozzleTarget: number;
  bed: number;
  bedTarget: number;
  chamber: number;
  chamberTarget: number;
}

export interface BedMeshData {
  rows: number;
  cols: number;
  points: number[][];
  min: number;
  max: number;
  range: number;
  updatedAt: number;
  probingIndex: number | null;
}

export interface PrintJobInfo {
  fileName: string | null;
  progress: number;
  currentLayer: number;
  totalLayers: number;
  elapsedSeconds: number;
  remainingSeconds: number;
  filamentUsedMm: number;
  startedAt: number | null;
}

export interface ConsoleEntry {
  id: number;
  timestamp: number;
  direction: 'tx' | 'rx' | 'info' | 'error';
  text: string;
}

export interface PrinterFile {
  name: string;
  sizeBytes: number;
  modifiedAt: number;
  layerCount?: number;
  estimatedSeconds?: number;
  filamentWeightG?: number;
}

export interface PrinterStatus {
  mode: ConnectionMode;
  connected: boolean;
  host: string;
  port: number;
  cameraUrl: string | null;
  state: PrinterState;
  statusMessage: string;
  model: string;
  firmware: string;
  macAddress: string;
  totalPrintHours: number;
  temps: {
    nozzle: TemperatureReading;
    bed: TemperatureReading;
    chamber: TemperatureReading;
  };
  position: {
    x: number;
    y: number;
    z: number;
    e: number;
  };
  homed: {
    x: boolean;
    y: boolean;
    z: boolean;
  };
  fans: {
    model: number;
    chamber: number;
  };
  airPurifierOn: boolean;
  chamberLedOn: boolean;
  filamentRunout: boolean;
  powerLossRecoveryReady: boolean;
  printAndTurnOff: boolean;
  speedFactor: number;
  flowFactor: number;
  zOffset: number;
  job: PrintJobInfo;
  bedMesh: BedMeshData;
  tempHistory: TemperatureHistoryPoint[];
  console: ConsoleEntry[];
  auxLevelingPoint: number | null;
  printPreviewHeightMm: number;
  printFootprintMm: { w: number; d: number; cx: number; cy: number };
}

export interface DiscoveredPrinter {
  host: string;
  port: number;
  mode: ConnectionMode;
  label: string;
  latencyMs: number;
}

export interface PrinterConnectionConfig {
  mode: ConnectionMode;
  host: string;
  port: number;
  cameraUrl?: string;
  apiKey?: string;
}

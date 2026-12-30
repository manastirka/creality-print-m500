export type ConnectionMode = 'simulator' | 'creality_box' | 'creality_ws' | 'moonraker';

export type CameraTransport = 'mjpeg' | 'rtsp' | 'webrtc' | 'snapshot' | 'none';

export interface CameraSourceOption {
  transport: 'mjpeg' | 'rtsp' | 'webrtc' | 'snapshot';
  url: string;
  label: string;
  available: boolean;
  detail?: string;
}

export interface CameraProbeReport {
  host: string;
  activeUrl: string | null;
  activeTransport: CameraTransport;
  ffmpegAvailable: boolean;
  ffmpegPath?: string | null;
  ffmpegBundled?: boolean;
  printerVideoFlag: number | null;
  sources: CameraSourceOption[];
  recommended: CameraSourceOption | null;
  diagnosis: string;
}

export interface CameraStreamStatus {
  state: 'idle' | 'connecting' | 'live' | 'reconnecting' | 'error';
  url: string | null;
  transport: CameraTransport;
  rtspProtocol: 'tcp' | 'udp' | null;
  fps: number;
  frameCount: number;
  lastFrameAgeMs: number | null;
  viewerCount: number;
  ffmpegAvailable: boolean;
  ffmpegPath: string | null;
  ffmpegBundled: boolean;
  errorCode: string | null;
  errorMessage: string | null;
}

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
  points: number[][]; // mm offset relative to 0
  min: number;
  max: number;
  range: number;
  updatedAt: number;
  probingIndex: number | null; // 0..24 while leveling
}

export interface PrintJobInfo {
  fileName: string | null;
  progress: number; // 0..100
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
  cameraTransport?: CameraTransport;
  printerVideoFlag?: number | null;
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
    model: number; // 0..100
    chamber: number; // 0..100
  };
  airPurifierOn: boolean;
  chamberLedOn: boolean;
  filamentRunout: boolean;
  powerLossRecoveryReady: boolean;
  printAndTurnOff: boolean;
  speedFactor: number; // 20..200 (%)
  flowFactor: number; // 50..150 (%)
  zOffset: number; // -2..+2 (mm)
  job: PrintJobInfo;
  bedMesh: BedMeshData;
  tempHistory: TemperatureHistoryPoint[];
  console: ConsoleEntry[];
  auxLevelingPoint: number | null; // 1..3 during manual aux guide
  /** For live simulator camera preview */
  printPreviewHeightMm: number;
  printFootprintMm: { w: number; d: number; cx: number; cy: number };
}

export interface DiscoveredPrinter {
  host: string;
  port: number;
  mode: ConnectionMode;
  label: string;
  latencyMs: number;
  verified?: boolean;
  model?: string;
  mac?: string;
  firmware?: string;
  cameraUrl?: string;
  secure?: boolean;
  wsPath?: string;
}

export interface PortProbeResult {
  port: number;
  status: 'open' | 'refused' | 'timeout';
  latencyMs: number | null;
  service?: string;
  detail?: string;
}

export interface HostProbeReport {
  host: string;
  reachable: boolean;
  recommended: DiscoveredPrinter | null;
  candidates: DiscoveredPrinter[];
  openPorts: PortProbeResult[];
  closedPorts: number[];
  diagnosis: string;
}

export interface PrinterConnectionConfig {
  mode: ConnectionMode;
  host: string;
  port: number;
  cameraUrl?: string;
  apiKey?: string;
  secure?: boolean;
  wsPath?: string;
  ftpPort?: number;
}

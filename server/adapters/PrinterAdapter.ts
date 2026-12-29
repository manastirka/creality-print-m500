import type { ConnectionMode, PrinterFile, PrinterStatus } from '../types.ts';

export interface PrinterAdapter {
  readonly mode: ConnectionMode;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  getStatus(): PrinterStatus;
  sendGcode(command: string): Promise<string>;
  setTemperature(target: 'nozzle' | 'bed' | 'chamber', value: number): Promise<void>;
  jogAxis(axis: 'X' | 'Y' | 'Z', deltaMm: number, speedMmS?: number): Promise<void>;
  homeAxes(axes: 'ALL' | 'XY' | 'Z'): Promise<void>;
  releaseSteppers(): Promise<void>;
  extrudeFilament(lengthMm: number, speedMmS?: number): Promise<void>;
  setFan(fan: 'model' | 'chamber', percent: number): Promise<void>;
  setAirPurifier(enabled: boolean): Promise<void>;
  setChamberLed(enabled: boolean): Promise<void>;
  setZOffset(offsetMm: number): Promise<void>;
  setSpeedFactor(percent: number): Promise<void>;
  setFlowFactor(percent: number): Promise<void>;
  setPrintAndTurnOff(enabled: boolean): Promise<void>;
  runAutoLeveling(): Promise<void>;
  runAuxLevelingPoint(point: 1 | 2 | 3 | null): Promise<void>;
  emergencyStop(): Promise<void>;
  resetEmergencyStop(): Promise<void>;
  uploadGcode(fileName: string, content: Buffer): Promise<PrinterFile>;
  listFiles(): Promise<PrinterFile[]>;
  deleteFile(fileName: string): Promise<void>;
  startPrint(fileName: string): Promise<void>;
  pausePrint(): Promise<void>;
  resumePrint(): Promise<void>;
  cancelPrint(): Promise<void>;
  setRunoutSimulated?(runout: boolean): Promise<void>;
  setCameraUrl?(url: string | null): void;
}

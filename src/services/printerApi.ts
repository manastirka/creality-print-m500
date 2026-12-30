import type {
  CameraProbeReport,
  CameraStreamStatus,
  DiscoveredPrinter,
  HostProbeReport,
  PrinterConnectionConfig,
  PrinterFile,
  PrinterStatus,
} from '../types/printer.ts';
import { localSimulator } from './localSimulator.ts';

export function isStandaloneMode(): boolean {
  if (import.meta.env.VITE_STANDALONE === 'true') {
    return true;
  }
  if (typeof window !== 'undefined') {
    const proto = window.location.protocol;
    return proto === 'file:' || proto === 'about:' || proto === 'blob:';
  }
  return false;
}

async function jsonReq<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const text = await res.text();
  let parsed: (T & { error?: string }) | null = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as T & { error?: string };
    } catch {
      parsed = null;
    }
  }
  if (!res.ok) {
    throw new Error(
      parsed?.error || `HTTP ${res.status}: ${text.slice(0, 80).trim() || res.statusText}`
    );
  }
  return (parsed ?? {}) as T;
}

export const printerApi = {
  getStatus: () =>
    isStandaloneMode() ? Promise.resolve(localSimulator.getStatus()) : jsonReq<PrinterStatus>('/api/status'),
  connect: (cfg: PrinterConnectionConfig) =>
    isStandaloneMode()
      ? localSimulator.connect(cfg)
      : jsonReq<PrinterStatus>('/api/connect', { method: 'POST', body: JSON.stringify(cfg) }),
  disconnect: () =>
    isStandaloneMode()
      ? localSimulator.disconnect()
      : jsonReq<PrinterStatus>('/api/disconnect', { method: 'POST' }),
  scan: (subnet?: string) =>
    isStandaloneMode()
      ? localSimulator.scan()
      : jsonReq<{ printers: DiscoveredPrinter[] }>('/api/scan', {
          method: 'POST',
          body: JSON.stringify({ subnet }),
        }),
  probe: (host: string) =>
    isStandaloneMode()
      ? localSimulator.probe(host)
      : jsonReq<HostProbeReport>('/api/probe', {
          method: 'POST',
          body: JSON.stringify({ host }),
        }),
  sendCommand: (command: string) =>
    isStandaloneMode()
      ? localSimulator.sendCommand(command)
      : jsonReq<{ reply: string; status: PrinterStatus }>('/api/command', {
          method: 'POST',
          body: JSON.stringify({ command }),
        }),
  setTemperature: (target: 'nozzle' | 'bed' | 'chamber', value: number) =>
    isStandaloneMode()
      ? localSimulator.setTemperature(target, value)
      : jsonReq<PrinterStatus>('/api/temperature', {
          method: 'POST',
          body: JSON.stringify({ target, value }),
        }),
  jog: (axis: 'X' | 'Y' | 'Z', deltaMm: number) =>
    isStandaloneMode()
      ? localSimulator.jog(axis, deltaMm)
      : jsonReq<PrinterStatus>('/api/jog', {
          method: 'POST',
          body: JSON.stringify({ axis, deltaMm }),
        }),
  home: (axes: 'ALL' | 'XY' | 'Z' = 'ALL') =>
    isStandaloneMode()
      ? localSimulator.home(axes)
      : jsonReq<PrinterStatus>('/api/home', {
          method: 'POST',
          body: JSON.stringify({ axes }),
        }),
  releaseSteppers: () =>
    isStandaloneMode()
      ? localSimulator.releaseSteppers()
      : jsonReq<PrinterStatus>('/api/steppers/release', { method: 'POST' }),
  extrude: (lengthMm: number) =>
    isStandaloneMode()
      ? localSimulator.extrude(lengthMm)
      : jsonReq<PrinterStatus>('/api/extrude', {
          method: 'POST',
          body: JSON.stringify({ lengthMm }),
        }),
  setFans: (payload: { model?: number; chamber?: number; airPurifier?: boolean; chamberLed?: boolean }) =>
    isStandaloneMode()
      ? localSimulator.setFans(payload)
      : jsonReq<PrinterStatus>('/api/fans', { method: 'POST', body: JSON.stringify(payload) }),
  setTuning: (payload: { speedFactor?: number; flowFactor?: number; zOffset?: number; printAndTurnOff?: boolean }) =>
    isStandaloneMode()
      ? localSimulator.setTuning(payload)
      : jsonReq<PrinterStatus>('/api/tuning', { method: 'POST', body: JSON.stringify(payload) }),
  autoLevel: () =>
    isStandaloneMode()
      ? localSimulator.autoLevel()
      : jsonReq<PrinterStatus>('/api/leveling/auto', { method: 'POST' }),
  auxLevel: (point: 1 | 2 | 3 | null) =>
    isStandaloneMode()
      ? localSimulator.auxLevel(point)
      : jsonReq<PrinterStatus>('/api/leveling/aux', { method: 'POST', body: JSON.stringify({ point }) }),
  estop: () =>
    isStandaloneMode()
      ? localSimulator.estop()
      : jsonReq<PrinterStatus>('/api/estop', { method: 'POST' }),
  resetEstop: () =>
    isStandaloneMode()
      ? localSimulator.resetEstop()
      : jsonReq<PrinterStatus>('/api/estop/reset', { method: 'POST' }),
  listFiles: () =>
    isStandaloneMode()
      ? localSimulator.listFiles()
      : jsonReq<{ files: PrinterFile[] }>('/api/files'),
  uploadGcodeText: (fileName: string, gcode: string) =>
    isStandaloneMode()
      ? localSimulator.uploadGcodeText(fileName, gcode)
      : jsonReq<{ file: PrinterFile }>('/api/files/upload', {
          method: 'POST',
          body: JSON.stringify({ fileName, gcode }),
        }),
  deleteFile: (fileName: string) =>
    isStandaloneMode()
      ? localSimulator.deleteFile(fileName)
      : jsonReq<{ ok: boolean }>(`/api/files/${encodeURIComponent(fileName)}`, { method: 'DELETE' }),
  startPrint: (fileName: string) =>
    isStandaloneMode()
      ? localSimulator.startPrint(fileName)
      : jsonReq<PrinterStatus>('/api/print/start', { method: 'POST', body: JSON.stringify({ fileName }) }),
  pausePrint: () =>
    isStandaloneMode()
      ? localSimulator.pausePrint()
      : jsonReq<PrinterStatus>('/api/print/pause', { method: 'POST' }),
  resumePrint: () =>
    isStandaloneMode()
      ? localSimulator.resumePrint()
      : jsonReq<PrinterStatus>('/api/print/resume', { method: 'POST' }),
  cancelPrint: () =>
    isStandaloneMode()
      ? localSimulator.cancelPrint()
      : jsonReq<PrinterStatus>('/api/print/cancel', { method: 'POST' }),
  setRunoutSim: (runout: boolean) =>
    isStandaloneMode()
      ? localSimulator.setRunoutSim(runout)
      : jsonReq<PrinterStatus>('/api/simulator/runout', { method: 'POST', body: JSON.stringify({ runout }) }),
  getCameraStatus: () =>
    isStandaloneMode()
      ? localSimulator.getCameraStatus()
      : jsonReq<CameraStreamStatus>('/api/camera/status'),
  probeCamera: (customUrl?: string) =>
    isStandaloneMode()
      ? localSimulator.probeCamera()
      : jsonReq<CameraProbeReport>(
          customUrl ? `/api/camera/probe?url=${encodeURIComponent(customUrl)}` : '/api/camera/probe'
        ),
  setCameraConfig: (cameraUrl: string | null) =>
    isStandaloneMode()
      ? localSimulator.setCameraConfig(cameraUrl)
      : jsonReq<PrinterStatus>('/api/camera/config', {
          method: 'POST',
          body: JSON.stringify({ cameraUrl }),
        }),
  webrtcOffer: (offerSdp: string, url?: string) =>
    isStandaloneMode()
      ? localSimulator.webrtcOffer()
      : jsonReq<{ answerSdp: string; url: string }>('/api/camera/webrtc', {
          method: 'POST',
          body: JSON.stringify({ offerSdp, url }),
        }),
};

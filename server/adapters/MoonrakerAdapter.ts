import WebSocket from 'ws';
import type { PrinterAdapter } from './PrinterAdapter.ts';
import type { ConsoleEntry, PrinterFile, PrinterStatus } from '../types.ts';

import { formatNetworkError } from './CrealityBoxAdapter.ts';
import { inferCameraTransport } from '../utils/cameraProbe.ts';

/**
 * Adapter for Klipper / Moonraker API servers (HTTP REST + WebSocket JSON-RPC 2.0 on port 7125).
 */
export class MoonrakerAdapter implements PrinterAdapter {
  readonly mode = 'moonraker' as const;
  private host: string;
  private port: number;
  private apiKey?: string;
  private ws: WebSocket | null = null;
  private rpcId = 1;
  private consoleSeq = 1;
  private status: PrinterStatus;
  private onUpdate?: (status: PrinterStatus) => void;
  private lastHistory = 0;

  constructor(host: string, port = 7125, apiKey?: string, cameraUrl?: string, onUpdate?: (status: PrinterStatus) => void) {
    this.host = host;
    this.port = port;
    this.apiKey = apiKey;
    this.onUpdate = onUpdate;
    this.status = {
      mode: 'moonraker',
      connected: false,
      host,
      port,
      cameraUrl: cameraUrl || `http://${host}/webcam/?action=stream`,
      cameraTransport: inferCameraTransport(cameraUrl || `http://${host}/webcam/?action=stream`),
      state: 'DISCONNECTED',
      statusMessage: `Connecting to Moonraker ${host}:${port}...`,
      model: 'Moonraker / Klipper Printer',
      firmware: 'Klipper / Moonraker',
      macAddress: 'Unknown',
      totalPrintHours: 0,
      temps: {
        nozzle: { current: 0, target: 0 },
        bed: { current: 0, target: 0 },
        chamber: { current: 0, target: 0 },
      },
      position: { x: 0, y: 0, z: 0, e: 0 },
      homed: { x: false, y: false, z: false },
      fans: { model: 0, chamber: 0 },
      airPurifierOn: false,
      chamberLedOn: true,
      filamentRunout: false,
      powerLossRecoveryReady: true,
      printAndTurnOff: false,
      speedFactor: 100,
      flowFactor: 100,
      zOffset: 0,
      job: {
        fileName: null,
        progress: 0,
        currentLayer: 0,
        totalLayers: 0,
        elapsedSeconds: 0,
        remainingSeconds: 0,
        filamentUsedMm: 0,
        startedAt: null,
      },
      bedMesh: {
        rows: 5,
        cols: 5,
        points: Array.from({ length: 5 }, () => Array(5).fill(0)),
        min: 0,
        max: 0,
        range: 0,
        updatedAt: Date.now(),
        probingIndex: null,
      },
      tempHistory: [],
      console: [],
      auxLevelingPoint: null,
      printPreviewHeightMm: 0,
      printFootprintMm: { w: 120, d: 120, cx: 255, cy: 255 },
    };
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {};
    if (this.apiKey) h['X-Api-Key'] = this.apiKey;
    return h;
  }

  private baseUrl(): string {
    return `http://${this.host}:${this.port}`;
  }

  private log(direction: ConsoleEntry['direction'], text: string): void {
    this.status.console.push({ id: this.consoleSeq++, timestamp: Date.now(), direction, text });
    if (this.status.console.length > 150) this.status.console.shift();
  }

  async connect(): Promise<void> {
    let infoRes: Response;
    try {
      infoRes = await fetch(`${this.baseUrl()}/printer/info`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(4000),
      });
    } catch (err) {
      throw formatNetworkError(err, `Moonraker (${this.host}:${this.port})`);
    }
    if (!infoRes.ok) throw new Error(`Moonraker HTTP ${infoRes.status} (${this.host}:${this.port})`);
    const info = (await infoRes.json()) as {
      result?: { software_version?: string; hostname?: string; state?: string };
    };
    this.status.firmware = info.result?.software_version || 'Klipper';
    this.status.model = info.result?.hostname
      ? `${info.result.hostname} (Moonraker)`
      : 'Moonraker / Klipper Printer';

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://${this.host}:${this.port}/websocket`, { handshakeTimeout: 4000 });
      this.ws = ws;
      let settled = false;

      ws.on('open', () => {
        settled = true;
        this.status.connected = true;
        this.status.state = 'IDLE';
        this.status.statusMessage = `Connected to Moonraker ${this.host}:${this.port}`;
        this.log('info', `Subscribed to Moonraker WebSocket on ${this.host}:${this.port}`);
        ws.send(JSON.stringify({
          jsonrpc: '2.0',
          method: 'printer.objects.subscribe',
          params: {
            objects: {
              extruder: null,
              heater_bed: null,
              'heater_generic chamber': null,
              toolhead: null,
              gcode_move: null,
              fan: null,
              print_stats: null,
              virtual_sdcard: null,
              bed_mesh: null,
            },
          },
          id: this.rpcId++,
        }));
        this.onUpdate?.(this.getStatus());
        resolve();
      });

      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(data.toString()) as { method?: string; params?: [Record<string, unknown>]; result?: { status?: Record<string, unknown> } };
          const payload = msg.result?.status || (msg.method === 'notify_status_update' ? msg.params?.[0] : undefined);
          if (payload) this.applyPayload(payload);
        } catch {
          // ignore malformed messages
        }
      });

      ws.on('error', (err) => {
        this.status.connected = false;
        this.status.state = 'ERROR';
        this.status.statusMessage = `Moonraker WS error: ${err.message}`;
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      ws.on('close', () => {
        this.status.connected = false;
        if (this.status.state !== 'ERROR') this.status.state = 'DISCONNECTED';
        this.onUpdate?.(this.getStatus());
      });
    });
  }

  private applyPayload(p: Record<string, unknown>): void {
    const ext = p['extruder'] as { temperature?: number; target?: number } | undefined;
    const bed = p['heater_bed'] as { temperature?: number; target?: number } | undefined;
    const ch = p['heater_generic chamber'] as { temperature?: number; target?: number } | undefined;
    const th = p['toolhead'] as { position?: number[]; homed_axes?: string } | undefined;
    const fan = p['fan'] as { speed?: number } | undefined;
    const ps = p['print_stats'] as { state?: string; filename?: string; print_duration?: number; filament_used?: number } | undefined;
    const sd = p['virtual_sdcard'] as { progress?: number } | undefined;
    const bm = p['bed_mesh'] as { probed_matrix?: number[][] } | undefined;

    if (ext?.temperature !== undefined) this.status.temps.nozzle.current = Number(ext.temperature.toFixed(1));
    if (ext?.target !== undefined) this.status.temps.nozzle.target = ext.target;
    if (bed?.temperature !== undefined) this.status.temps.bed.current = Number(bed.temperature.toFixed(1));
    if (bed?.target !== undefined) this.status.temps.bed.target = bed.target;
    if (ch?.temperature !== undefined) this.status.temps.chamber.current = Number(ch.temperature.toFixed(1));
    if (ch?.target !== undefined) this.status.temps.chamber.target = ch.target;

    if (th?.position) {
      this.status.position.x = Number((th.position[0] ?? 0).toFixed(2));
      this.status.position.y = Number((th.position[1] ?? 0).toFixed(2));
      this.status.position.z = Number((th.position[2] ?? 0).toFixed(2));
    }
    if (th?.homed_axes !== undefined) {
      this.status.homed.x = th.homed_axes.includes('x');
      this.status.homed.y = th.homed_axes.includes('y');
      this.status.homed.z = th.homed_axes.includes('z');
    }
    if (fan?.speed !== undefined) this.status.fans.model = Math.round(fan.speed * 100);
    if (sd?.progress !== undefined) this.status.job.progress = Number((sd.progress * 100).toFixed(1));
    if (ps) {
      if (ps.filename) this.status.job.fileName = ps.filename;
      if (ps.print_duration !== undefined) this.status.job.elapsedSeconds = ps.print_duration;
      if (ps.filament_used !== undefined) this.status.job.filamentUsedMm = Number(ps.filament_used.toFixed(1));
      if (ps.state === 'printing') this.status.state = 'PRINTING';
      else if (ps.state === 'paused') this.status.state = 'PAUSED';
      else if (ps.state === 'error') this.status.state = 'ERROR';
      else this.status.state = 'IDLE';
    }
    if (bm?.probed_matrix && bm.probed_matrix.length > 0) {
      const flat = bm.probed_matrix.flat();
      const min = Math.min(...flat);
      const max = Math.max(...flat);
      this.status.bedMesh = {
        rows: bm.probed_matrix.length,
        cols: bm.probed_matrix[0].length,
        points: bm.probed_matrix,
        min,
        max,
        range: Number((max - min).toFixed(3)),
        updatedAt: Date.now(),
        probingIndex: null,
      };
    }

    const now = Date.now();
    if (now - this.lastHistory >= 1000) {
      this.lastHistory = now;
      this.status.tempHistory.push({
        timestamp: now,
        nozzle: this.status.temps.nozzle.current,
        nozzleTarget: this.status.temps.nozzle.target,
        bed: this.status.temps.bed.current,
        bedTarget: this.status.temps.bed.target,
        chamber: this.status.temps.chamber.current,
        chamberTarget: this.status.temps.chamber.target,
      });
      if (this.status.tempHistory.length > 180) this.status.tempHistory.shift();
    }
    this.onUpdate?.(this.getStatus());
  }

  async disconnect(): Promise<void> {
    this.ws?.close();
    this.ws = null;
    this.status.connected = false;
    this.status.state = 'DISCONNECTED';
  }

  getStatus(): PrinterStatus {
    return structuredClone(this.status);
  }

  setCameraUrl(url: string | null): void {
    const clean = url && url.trim() ? url.trim() : null;
    this.status.cameraUrl = clean;
    this.status.cameraTransport = inferCameraTransport(clean);
    this.onUpdate?.(this.getStatus());
  }

  async sendGcode(command: string): Promise<string> {
    this.log('tx', command);
    const res = await fetch(
      `${this.baseUrl()}/printer/gcode/script?script=${encodeURIComponent(command)}`,
      { method: 'POST', headers: this.headers() }
    );
    if (!res.ok) throw new Error(`G-code error HTTP ${res.status}`);
    this.log('rx', 'ok');
    return 'ok';
  }

  async setTemperature(target: 'nozzle' | 'bed' | 'chamber', value: number): Promise<void> {
    const v = Math.round(value);
    if (target === 'nozzle') await this.sendGcode(`SET_HEATER_TEMPERATURE HEATER=extruder TARGET=${v}`);
    else if (target === 'bed') await this.sendGcode(`SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET=${v}`);
    else await this.sendGcode(`SET_HEATER_TEMPERATURE HEATER=chamber TARGET=${v}`);
  }

  async jogAxis(axis: 'X' | 'Y' | 'Z', deltaMm: number, speedMmS = 60): Promise<void> {
    await this.sendGcode(`G91\nG0 ${axis}${deltaMm} F${Math.round(speedMmS * 60)}\nG90`);
  }

  async homeAxes(axes: 'ALL' | 'XY' | 'Z'): Promise<void> {
    await this.sendGcode(axes === 'ALL' ? 'G28' : axes === 'XY' ? 'G28 X Y' : 'G28 Z');
  }

  async releaseSteppers(): Promise<void> {
    await this.sendGcode('M84');
  }

  async extrudeFilament(lengthMm: number, speedMmS = 5): Promise<void> {
    await this.sendGcode(`G91\nG1 E${lengthMm} F${Math.round(speedMmS * 60)}\nG90`);
  }

  async setFan(fan: 'model' | 'chamber', percent: number): Promise<void> {
    const val = Math.round((Math.max(0, Math.min(100, percent)) / 100) * 255);
    await this.sendGcode(fan === 'model' ? `M106 S${val}` : `M106 P2 S${val}`);
  }

  async setAirPurifier(enabled: boolean): Promise<void> {
    await this.sendGcode(`M106 P3 S${enabled ? 255 : 0}`);
    this.status.airPurifierOn = enabled;
  }

  async setChamberLed(enabled: boolean): Promise<void> {
    this.status.chamberLedOn = enabled;
    await this.sendGcode(`SET_PIN PIN=LED VALUE=${enabled ? 1 : 0}`);
  }

  async setZOffset(offsetMm: number): Promise<void> {
    await this.sendGcode(`SET_GCODE_OFFSET Z=${offsetMm.toFixed(2)} MOVE=1`);
  }

  async setSpeedFactor(percent: number): Promise<void> {
    await this.sendGcode(`M220 S${Math.round(percent)}`);
  }

  async setFlowFactor(percent: number): Promise<void> {
    await this.sendGcode(`M221 S${Math.round(percent)}`);
  }

  async setPrintAndTurnOff(enabled: boolean): Promise<void> {
    this.status.printAndTurnOff = enabled;
  }

  async runAutoLeveling(): Promise<void> {
    await this.sendGcode('BED_MESH_CALIBRATE');
  }

  async runAuxLevelingPoint(point: 1 | 2 | 3 | null): Promise<void> {
    this.status.auxLevelingPoint = point;
    if (point === 1) await this.sendGcode('G0 X45 Y45 Z0.2 F3000');
    else if (point === 2) await this.sendGcode('G0 X465 Y45 Z0.2 F3000');
    else if (point === 3) await this.sendGcode('G0 X255 Y465 Z0.2 F3000');
  }

  async emergencyStop(): Promise<void> {
    await fetch(`${this.baseUrl()}/printer/emergency_stop`, { method: 'POST', headers: this.headers() });
    this.status.state = 'ESTOP';
  }

  async resetEmergencyStop(): Promise<void> {
    await fetch(`${this.baseUrl()}/printer/firmware_restart`, { method: 'POST', headers: this.headers() });
    this.status.state = 'IDLE';
  }

  async uploadGcode(fileName: string, content: Buffer): Promise<PrinterFile> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(content)]), fileName);
    const res = await fetch(`${this.baseUrl()}/server/files/upload`, {
      method: 'POST',
      headers: this.headers(),
      body: form,
    });
    if (!res.ok) throw new Error(`Moonraker upload failed: HTTP ${res.status}`);
    return { name: fileName, sizeBytes: content.length, modifiedAt: Date.now() };
  }

  async listFiles(): Promise<PrinterFile[]> {
    const res = await fetch(`${this.baseUrl()}/server/files/list?root=gcodes`, { headers: this.headers() });
    if (!res.ok) return [];
    const data = (await res.json()) as { result?: { path: string; size: number; modified: number }[] };
    return (data.result || []).map((f) => ({
      name: f.path,
      sizeBytes: f.size,
      modifiedAt: f.modified * 1000,
    }));
  }

  async deleteFile(fileName: string): Promise<void> {
    await fetch(`${this.baseUrl()}/server/files/gcodes/${encodeURIComponent(fileName)}`, {
      method: 'DELETE',
      headers: this.headers(),
    });
  }

  async startPrint(fileName: string): Promise<void> {
    await fetch(`${this.baseUrl()}/printer/print/start?filename=${encodeURIComponent(fileName)}`, {
      method: 'POST',
      headers: this.headers(),
    });
  }

  async pausePrint(): Promise<void> {
    await fetch(`${this.baseUrl()}/printer/print/pause`, { method: 'POST', headers: this.headers() });
  }

  async resumePrint(): Promise<void> {
    await fetch(`${this.baseUrl()}/printer/print/resume`, { method: 'POST', headers: this.headers() });
  }

  async cancelPrint(): Promise<void> {
    await fetch(`${this.baseUrl()}/printer/print/cancel`, { method: 'POST', headers: this.headers() });
  }
}

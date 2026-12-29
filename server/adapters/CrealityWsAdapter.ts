import http from 'node:http';
import https from 'node:https';
import WebSocket from 'ws';
import type { PrinterAdapter } from './PrinterAdapter.ts';
import type { ConsoleEntry, PrinterFile, PrinterStatus } from '../types.ts';
import { formatNetworkError } from './CrealityBoxAdapter.ts';
import { inferCameraTransport } from '../utils/cameraProbe.ts';

function fetchJsonLoose(
  url: string,
  timeoutMs = 2000,
  insecureTls = false
): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    const isHttps = url.startsWith('https://');
    const mod = isHttps ? https : http;
    const req = mod.get(
      url,
      {
        timeout: timeoutMs,
        ...(isHttps && insecureTls ? { rejectUnauthorized: false } : {}),
      },
      (res) => {
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          resolve(null);
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            resolve(parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null);
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
  });
}

/**
 * Adapter for stock Creality OS firmware serving JSON WebSocket on port 9999
 * (or wssPort advertised by /info), plus HTTP upload and MJPEG camera stream.
 */
export class CrealityWsAdapter implements PrinterAdapter {
  readonly mode = 'creality_ws' as const;
  private host: string;
  private port: number;
  private secure: boolean;
  private wsPath: string;
  private ws: WebSocket | null = null;
  private consoleSeq = 1;
  private status: PrinterStatus;
  private onUpdate?: (status: PrinterStatus) => void;
  private lastHistory = 0;

  constructor(
    host: string,
    port = 9999,
    cameraUrl?: string,
    onUpdate?: (status: PrinterStatus) => void,
    secure = false,
    wsPath = ''
  ) {
    this.host = host;
    this.port = port;
    this.secure = secure;
    this.wsPath = wsPath ? (wsPath.startsWith('/') ? wsPath : `/${wsPath}`) : '';
    this.onUpdate = onUpdate;
    this.status = {
      mode: 'creality_ws',
      connected: false,
      host,
      port,
      cameraUrl: cameraUrl || `http://${host}:8080/?action=stream`,
      cameraTransport: inferCameraTransport(cameraUrl || `http://${host}:8080/?action=stream`),
      state: 'DISCONNECTED',
      statusMessage: `Connecting to ${secure ? 'wss' : 'ws'}://${host}:${port}${this.wsPath}...`,
      model: 'Creality OS Printer (LAN WS)',
      firmware: 'Creality OS',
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

  private log(direction: ConsoleEntry['direction'], text: string): void {
    this.status.console.push({ id: this.consoleSeq++, timestamp: Date.now(), direction, text });
    if (this.status.console.length > 150) this.status.console.shift();
  }

  async connect(): Promise<void> {
    // Best-effort /info fetch to identify real model, MAC, and firmware before/alongside WS
    const infoUrl = this.secure ? `https://${this.host}/info` : `http://${this.host}/info`;
    const info = await fetchJsonLoose(infoUrl, 1500, this.secure);
    if (info) {
      if (typeof info.model === 'string' && info.model.trim()) this.status.model = info.model.trim();
      if (typeof info.mac === 'string' && info.mac.trim()) {
        const hex = info.mac.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
        this.status.macAddress = hex.length === 12 ? hex.match(/.{2}/g)!.join(':') : info.mac.trim();
      }
      if (typeof info.version === 'string' && info.version.trim()) {
        this.status.firmware = info.version.trim();
      }
    }

    await new Promise<void>((resolve, reject) => {
      const scheme = this.secure ? 'wss' : 'ws';
      const url = `${scheme}://${this.host}:${this.port}${this.wsPath}`;
      const ws = new WebSocket(url, {
        handshakeTimeout: 4000,
        ...(this.secure ? { rejectUnauthorized: false } : {}),
      });
      this.ws = ws;

      let settled = false;
      ws.on('open', () => {
        settled = true;
        this.status.connected = true;
        this.status.state = 'IDLE';
        this.status.statusMessage = `Connected to Creality LAN ${this.host}:${this.port}${this.wsPath}`;
        this.log('info', `Connected to ${url}`);
        this.onUpdate?.(this.getStatus());
        resolve();
      });

      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(data.toString()) as Record<string, unknown>;
          this.applyTelemetry(msg);
        } catch {
          // Ignore non-JSON heartbeat frames
        }
      });

      ws.on('error', (err) => {
        const formatted = formatNetworkError(err, `Creality WS (${this.host}:${this.port})`);
        this.status.connected = false;
        this.status.state = 'ERROR';
        this.status.statusMessage = formatted.message;
        this.log('error', formatted.message);
        if (!settled) {
          settled = true;
          reject(formatted);
        }
        this.onUpdate?.(this.getStatus());
      });

      ws.on('close', () => {
        this.status.connected = false;
        if (this.status.state !== 'ERROR') this.status.state = 'DISCONNECTED';
        this.status.statusMessage = 'Disconnected from Creality printer';
        this.onUpdate?.(this.getStatus());
      });
    });
  }

  private applyTelemetry(msg: Record<string, unknown>): void {
    const n = (k: string) => (typeof msg[k] === 'number' ? (msg[k] as number) : undefined);
    const s = (k: string) => (typeof msg[k] === 'string' && (msg[k] as string).trim() ? (msg[k] as string).trim() : undefined);

    if (s('model')) this.status.model = s('model')!;
    else if (s('modelName')) this.status.model = s('modelName')!;
    else if (s('hostname')) this.status.model = s('hostname')!;
    if (s('modelVersion')) this.status.firmware = s('modelVersion')!;
    if (s('mac')) {
      const raw = s('mac')!;
      const hex = raw.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
      this.status.macAddress = hex.length === 12 ? hex.match(/.{2}/g)!.join(':') : raw;
    }

    if (n('nozzleTemp') !== undefined) this.status.temps.nozzle.current = Number(n('nozzleTemp')!.toFixed(1));
    if (n('targetNozzleTemp') !== undefined) this.status.temps.nozzle.target = n('targetNozzleTemp')!;
    if (n('bedTemp0') !== undefined) this.status.temps.bed.current = Number(n('bedTemp0')!.toFixed(1));
    if (n('targetBedTemp0') !== undefined) this.status.temps.bed.target = n('targetBedTemp0')!;
    if (n('boxTemp') !== undefined) this.status.temps.chamber.current = Number(n('boxTemp')!.toFixed(1));
    if (n('targetBoxTemp') !== undefined) this.status.temps.chamber.target = n('targetBoxTemp')!;

    if (s('curPosition')) {
      const m = /X:([-\d.]+)\s*Y:([-\d.]+)\s*Z:([-\d.]+)/.exec(s('curPosition')!);
      if (m) {
        this.status.position.x = parseFloat(m[1]);
        this.status.position.y = parseFloat(m[2]);
        this.status.position.z = parseFloat(m[3]);
      }
    }

    if (n('fan') !== undefined) this.status.fans.model = n('fan') ? Math.round((n('fan')! / 255) * 100) : 0;
    if (n('fanCase') !== undefined) this.status.fans.chamber = n('fanCase') ? Math.round((n('fanCase')! / 255) * 100) : 0;
    if (n('lightSw') !== undefined) this.status.chamberLedOn = Boolean(n('lightSw'));
    if (n('printProgress') !== undefined) this.status.job.progress = n('printProgress')!;
    if (n('layer') !== undefined) this.status.job.currentLayer = n('layer')!;
    if (n('TotalLayer') !== undefined) this.status.job.totalLayers = n('TotalLayer')!;
    if (n('printJobTime') !== undefined) this.status.job.elapsedSeconds = n('printJobTime')!;
    if (n('printLeftTime') !== undefined) this.status.job.remainingSeconds = n('printLeftTime')!;
    if (n('usedMaterialLength') !== undefined) this.status.job.filamentUsedMm = n('usedMaterialLength')!;
    if (s('printFileName')) this.status.job.fileName = s('printFileName')!;

    const st = n('state');
    if (st === 1) this.status.state = 'PRINTING';
    else if (st === 5) this.status.state = 'PAUSED';
    else if (st === 9) this.status.state = 'HEATING';
    else if (st === 0 || st === 2) this.status.state = 'IDLE';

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

  private sendSet(params: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('Creality LAN WebSocket is not connected.');
    }
    this.ws.send(JSON.stringify({ method: 'set', params }));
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
    this.sendSet({ gcodeCmd: command });
    return 'sent';
  }

  async setTemperature(target: 'nozzle' | 'bed' | 'chamber', value: number): Promise<void> {
    if (target === 'nozzle') this.sendSet({ nozzleTempControl: Math.round(value) });
    else if (target === 'bed') this.sendSet({ bedTempControl: { num: 0, val: Math.round(value) } });
    else this.sendSet({ boxTempControl: Math.round(value) });
  }

  async jogAxis(axis: 'X' | 'Y' | 'Z', deltaMm: number, speedMmS = 60): Promise<void> {
    await this.sendGcode(`G91\nG0 ${axis}${deltaMm} F${Math.round(speedMmS * 60)}\nG90`);
  }

  async homeAxes(axes: 'ALL' | 'XY' | 'Z'): Promise<void> {
    this.sendSet({ autohome: axes === 'ALL' ? 'X Y Z' : axes === 'XY' ? 'X Y' : 'Z' });
  }

  async releaseSteppers(): Promise<void> {
    await this.sendGcode('M84');
  }

  async extrudeFilament(lengthMm: number, speedMmS = 5): Promise<void> {
    await this.sendGcode(`G91\nG1 E${lengthMm} F${Math.round(speedMmS * 60)}\nG90`);
  }

  async setFan(fan: 'model' | 'chamber', percent: number): Promise<void> {
    const val = Math.round((Math.max(0, Math.min(100, percent)) / 100) * 255);
    if (fan === 'model') this.sendSet({ fan: val });
    else this.sendSet({ fanCase: val });
  }

  async setAirPurifier(enabled: boolean): Promise<void> {
    await this.sendGcode(`M106 P3 S${enabled ? 255 : 0}`);
    this.status.airPurifierOn = enabled;
  }

  async setChamberLed(enabled: boolean): Promise<void> {
    this.sendSet({ lightSw: enabled ? 1 : 0 });
  }

  async setZOffset(offsetMm: number): Promise<void> {
    await this.sendGcode(`M851 Z${offsetMm.toFixed(2)}`);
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
    await this.sendGcode('G29');
  }

  async runAuxLevelingPoint(point: 1 | 2 | 3 | null): Promise<void> {
    this.status.auxLevelingPoint = point;
    if (point === 1) await this.sendGcode('G0 X45 Y45 Z0.2 F3000');
    else if (point === 2) await this.sendGcode('G0 X465 Y45 Z0.2 F3000');
    else if (point === 3) await this.sendGcode('G0 X255 Y465 Z0.2 F3000');
  }

  async emergencyStop(): Promise<void> {
    await this.sendGcode('M112');
    this.status.state = 'ESTOP';
  }

  async resetEmergencyStop(): Promise<void> {
    await this.sendGcode('M999');
    this.status.state = 'IDLE';
  }

  async uploadGcode(fileName: string, content: Buffer): Promise<PrinterFile> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(content)]), fileName);
    const res = await fetch(`http://${this.host}/upload/${encodeURIComponent(fileName)}`, {
      method: 'POST',
      body: form,
    });
    if (!res.ok) {
      throw new Error(`Creality LAN upload failed: HTTP ${res.status}`);
    }
    return { name: fileName, sizeBytes: content.length, modifiedAt: Date.now() };
  }

  async listFiles(): Promise<PrinterFile[]> {
    return [];
  }

  async deleteFile(fileName: string): Promise<void> {
    this.sendSet({ opGcodeFile: `delete:/usr/data/printer_data/gcodes/${fileName}` });
  }

  async startPrint(fileName: string): Promise<void> {
    this.sendSet({ opGcodeFile: `printprt:/usr/data/printer_data/gcodes/${fileName}` });
  }

  async pausePrint(): Promise<void> {
    this.sendSet({ pause: 1 });
  }

  async resumePrint(): Promise<void> {
    this.sendSet({ pause: 0 });
  }

  async cancelPrint(): Promise<void> {
    this.sendSet({ stop: 1 });
  }
}

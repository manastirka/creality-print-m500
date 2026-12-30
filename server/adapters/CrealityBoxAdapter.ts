import type { PrinterAdapter } from './PrinterAdapter.ts';
import type { ConsoleEntry, PrinterFile, PrinterStatus } from '../types.ts';
import { deleteFtpFile, listFtpFiles, uploadFtpFile } from '../utils/simpleFtp.ts';
import { inferCameraTransport, probeCameraSources } from '../utils/cameraProbe.ts';

const BOX_SIGNATURE_KEYS = [
  'nozzleTemp',
  'bedTemp',
  'boxVersion',
  'modelVersion',
  'fname',
  'opt',
  'connect',
  'state',
  'model',
];

const FTP_GZTEMP_DIR = '/mmcblk0p1/creality/gztemp/';
const FTP_PRINTER_FILES_DIR = '/mmcblk0p1/creality/printerFiles/';

function toFiniteNumber(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function toStr(val: unknown): string | undefined {
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed ? trimmed : undefined;
  }
  return undefined;
}

export function extractBoxMac(data: Record<string, unknown>): string | undefined {
  const rawMac = toStr(data.mac);
  if (rawMac) {
    const hex = rawMac.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    if (hex.length === 12) {
      return hex.match(/.{2}/g)!.join(':');
    }
    return rawMac;
  }
  const ssid = toStr(data.ssid);
  if (ssid) {
    const m = /CXSWBox[-_]?([0-9a-fA-F]{12})/i.exec(ssid);
    if (m) {
      return m[1].toUpperCase().match(/.{2}/g)!.join(':');
    }
  }
  return undefined;
}

export function isCrealityBoxPayload(data: unknown): data is Record<string, unknown> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const rec = data as Record<string, unknown>;
  const matched = BOX_SIGNATURE_KEYS.filter((k) => k in rec);
  if (matched.length === 0) return false;
  // Require at least two typical keys or explicit fname=Info / boxVersion / modelVersion
  return (
    matched.length >= 2 ||
    rec.fname === 'Info' ||
    typeof rec.boxVersion === 'string' ||
    typeof rec.modelVersion === 'string'
  );
}

export function formatNetworkError(err: unknown, context: string): Error {
  if (err instanceof Error) {
    const cause = (err as Error & { cause?: unknown }).cause as
      | { code?: string; address?: string; port?: number; message?: string }
      | undefined;
    if (cause && typeof cause === 'object') {
      if (cause.code && cause.address && cause.port) {
        return new Error(`${context}: connect ${cause.code} ${cause.address}:${cause.port}`);
      }
      if (cause.code) {
        return new Error(`${context}: ${cause.code}${cause.message ? ` (${cause.message})` : ''}`);
      }
      if (cause.message) {
        return new Error(`${context}: ${cause.message}`);
      }
    }
    return new Error(`${context}: ${err.message}`);
  }
  return new Error(`${context}: ${String(err)}`);
}

/**
 * Adapter for Creality Marlin-era printers with built-in Creality Legacy Box firmware
 * (e.g. Sermoon M500, Sermoon D3, Sermoon V1 Pro, CR-M4, CR-10 Smart Pro).
 *
 * Uses HTTP `/protocal.csp` (default port 81; exact Creality spelling) for status/control
 * and anonymous passive FTP (port 21) for G-code file management.
 */
export class CrealityBoxAdapter implements PrinterAdapter {
  readonly mode = 'creality_box' as const;
  private host: string;
  private port: number;
  private ftpPort: number;
  private consoleSeq = 1;
  private status: PrinterStatus;
  private onUpdate?: (status: PrinterStatus) => void;
  private pollTimer: NodeJS.Timeout | null = null;
  private pollInFlight = false;
  private pollCount = 0;
  private pollAbort: AbortController | null = null;
  private lastHistory = 0;
  private fileDirs = new Map<string, string>();
  private disconnected = false;
  private customCameraUrl: boolean;
  private consecutivePollFailures = 0;

  constructor(
    host: string,
    port = 81,
    cameraUrl?: string,
    onUpdate?: (status: PrinterStatus) => void,
    ftpPort = 21
  ) {
    this.host = host;
    this.port = port;
    this.ftpPort = ftpPort;
    this.onUpdate = onUpdate;
    this.customCameraUrl = Boolean(cameraUrl && cameraUrl.trim());
    const initialCam = this.customCameraUrl ? cameraUrl!.trim() : `http://${host}:8080/?action=stream`;
    this.status = {
      mode: 'creality_box',
      connected: false,
      host,
      port,
      cameraUrl: initialCam,
      cameraTransport: inferCameraTransport(initialCam),
      printerVideoFlag: null,
      state: 'DISCONNECTED',
      statusMessage: `Connecting to Creality Box http://${host}:${port}...`,
      model: 'Creality Sermoon M500 (Creality Box LAN)',
      firmware: 'Marlin / Creality Box',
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

  private baseUrl(): string {
    return `http://${this.host}:${this.port}`;
  }

  private log(direction: ConsoleEntry['direction'], text: string): void {
    this.status.console.push({ id: this.consoleSeq++, timestamp: Date.now(), direction, text });
    if (this.status.console.length > 150) this.status.console.shift();
  }

  private async fetchInfo(signal?: AbortSignal): Promise<Record<string, unknown>> {
    const url = `${this.baseUrl()}/protocal.csp?fname=Info&opt=main&function=get`;
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Connection: 'close' },
        signal: signal || AbortSignal.timeout(5500),
      });
    } catch (err) {
      throw formatNetworkError(err, `Creality Box HTTP (${this.host}:${this.port})`);
    }
    if (!res.ok) {
      throw new Error(`Creality Box returned HTTP ${res.status} at ${this.host}:${this.port}/protocal.csp`);
    }
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(
        `Host ${this.host}:${this.port} did not return a Creality Box JSON payload at /protocal.csp`
      );
    }
    if (!isCrealityBoxPayload(parsed)) {
      throw new Error(
        `Host ${this.host}:${this.port} responded with JSON, but it does not match the Creality Box protocol.`
      );
    }
    return parsed;
  }

  private async sendIotSet(params: Record<string, string>, silent = false): Promise<void> {
    const qs = new URLSearchParams({
      fname: 'net',
      opt: 'iot_conf',
      function: 'set',
      ...params,
    });
    const url = `${this.baseUrl()}/protocal.csp?${qs.toString()}`;
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Connection: 'close' },
        signal: AbortSignal.timeout(5500),
      });
    } catch (err) {
      const wrapped = formatNetworkError(err, `Creality Box command failed (${this.host}:${this.port})`);
      if (!silent) this.log('error', wrapped.message);
      throw wrapped;
    }
    if (!res.ok) {
      const msg = `Creality Box command returned HTTP ${res.status}`;
      if (!silent) this.log('error', msg);
      throw new Error(msg);
    }
    const body = await res.text();
    if (!body.trim()) return;
    try {
      const parsed = JSON.parse(body) as { error?: unknown };
      if (
        parsed &&
        typeof parsed === 'object' &&
        'error' in parsed &&
        parsed.error !== undefined &&
        parsed.error !== 0 &&
        parsed.error !== '0' &&
        parsed.error !== false
      ) {
        const msg = `Creality Box rejected command (error=${String(parsed.error)})`;
        if (!silent) this.log('error', msg);
        throw new Error(msg);
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Creality Box rejected command')) {
        throw err;
      }
      // Non-JSON OK replies exist on some firmware builds
    }
  }

  async connect(): Promise<void> {
    this.disconnected = false;
    this.consecutivePollFailures = 0;
    const info = await this.fetchInfo();
    this.applyInfo(info);

    // Best-effort parameter refresh so Marlin pushes live temps/coords into Box cache
    await this.sendIotSet({ ReqPrinterPara: '1' }, true).catch(() => {});

    // Best-effort camera discovery when caller did not specify an explicit camera URL
    if (!this.customCameraUrl) {
      try {
        const camProbe = await probeCameraSources(this.host, null, this.status.printerVideoFlag ?? null);
        if (camProbe.recommended) {
          this.status.cameraUrl = camProbe.recommended.url;
          this.status.cameraTransport = camProbe.recommended.transport;
        } else if (this.status.printerVideoFlag === 1) {
          this.status.cameraUrl = `rtsp://${this.host}:554/ch0_0`;
          this.status.cameraTransport = 'rtsp';
        }
      } catch {
        // Non-fatal: printer telemetry remains usable even if camera probe fails
      }
    }

    this.status.connected = true;
    this.status.statusMessage = `Connected to Creality Box ${this.host}:${this.port}`;
    this.log('info', `Connected to Creality Box http://${this.host}:${this.port}/protocal.csp`);
    this.onUpdate?.(this.getStatus());

    this.pollTimer = setInterval(() => {
      void this.pollOnce();
    }, 1800);
  }

  setCameraUrl(url: string | null): void {
    const clean = url && url.trim() ? url.trim() : null;
    this.status.cameraUrl = clean;
    this.status.cameraTransport = inferCameraTransport(clean);
    this.customCameraUrl = Boolean(clean);
    this.onUpdate?.(this.getStatus());
  }

  private async pollOnce(): Promise<void> {
    if (this.disconnected || this.pollInFlight) return;
    this.pollInFlight = true;
    const controller = new AbortController();
    this.pollAbort = controller;
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      this.pollCount += 1;
      if (this.pollCount % 6 === 0) {
        await this.sendIotSet({ ReqPrinterPara: '1' }, true).catch(() => {});
      }
      const info = await this.fetchInfo(controller.signal);
      if (this.disconnected) return;
      this.consecutivePollFailures = 0;
      this.status.connected = true;
      this.status.statusMessage = `Connected to Creality Box ${this.host}:${this.port}`;
      this.applyInfo(info);
      this.onUpdate?.(this.getStatus());
    } catch (err) {
      if (this.disconnected) return;
      this.consecutivePollFailures += 1;
      const msg = err instanceof Error ? err.message : 'Poll failed';
      // Tolerate up to 2 transient WiFi drops before marking offline
      if (this.consecutivePollFailures >= 3) {
        this.status.connected = false;
        this.status.state = 'ERROR';
        this.status.statusMessage = `Creality Box poll error: ${msg}`;
        this.onUpdate?.(this.getStatus());
      } else {
        this.status.statusMessage = `WiFi retry (${this.consecutivePollFailures}/3)...`;
        this.onUpdate?.(this.getStatus());
      }
    } finally {
      clearTimeout(timer);
      this.pollAbort = null;
      this.pollInFlight = false;
    }
  }

  private applyInfo(data: Record<string, unknown>): void {
    const modelName = toStr(data.model);
    if (modelName) {
      this.status.model = modelName;
    }

    const boxVer = toStr(data.boxVersion);
    const modelVer = toStr(data.modelVersion);
    if (boxVer || modelVer) {
      this.status.firmware = [boxVer, modelVer].filter(Boolean).join(' · ');
    }

    const mac = extractBoxMac(data);
    if (mac) {
      this.status.macAddress = mac;
    }

    const videoFlag = toFiniteNumber(data.video);
    if (videoFlag !== undefined) {
      this.status.printerVideoFlag = videoFlag;
    }

    const nozzle = toFiniteNumber(data.nozzleTemp);
    const nozzleTarget = toFiniteNumber(data.nozzleTemp2);
    const bed = toFiniteNumber(data.bedTemp);
    const bedTarget = toFiniteNumber(data.bedTemp2);
    const chamber = toFiniteNumber(data.chamberTemp) ?? toFiniteNumber(data.boxTemp);
    const chamberTarget = toFiniteNumber(data.chamberTemp2) ?? toFiniteNumber(data.targetBoxTemp);

    if (nozzle !== undefined) this.status.temps.nozzle.current = Number(nozzle.toFixed(1));
    if (nozzleTarget !== undefined) this.status.temps.nozzle.target = Math.round(nozzleTarget);
    if (bed !== undefined) this.status.temps.bed.current = Number(bed.toFixed(1));
    if (bedTarget !== undefined) this.status.temps.bed.target = Math.round(bedTarget);
    if (chamber !== undefined) this.status.temps.chamber.current = Number(chamber.toFixed(1));
    if (chamberTarget !== undefined) this.status.temps.chamber.target = Math.round(chamberTarget);

    const posStr = toStr(data.curPosition);
    if (posStr) {
      const m = /X:\s*([-\d.]+)\s*Y:\s*([-\d.]+)\s*Z:\s*([-\d.]+)/i.exec(posStr);
      if (m) {
        this.status.position.x = parseFloat(m[1]);
        this.status.position.y = parseFloat(m[2]);
        this.status.position.z = parseFloat(m[3]);
      }
    }

    const autohome = toFiniteNumber(data.autohome);
    if (autohome !== undefined) {
      const isHomed = autohome !== 0;
      this.status.homed = { x: isHomed, y: isHomed, z: isHomed };
    }

    const fan = toFiniteNumber(data.fan);
    if (fan !== undefined) {
      if (fan <= 0) this.status.fans.model = 0;
      else if (fan === 1) this.status.fans.model = 100;
      else if (fan <= 100) this.status.fans.model = Math.round(fan);
      else this.status.fans.model = Math.min(100, Math.round((fan / 255) * 100));
    }

    const led = toFiniteNumber(data.led_state) ?? toFiniteNumber(data.lightSw);
    if (led !== undefined) {
      this.status.chamberLedOn = led !== 0;
    }

    const feedPct = toFiniteNumber(data.curFeedratePct);
    if (feedPct !== undefined) {
      this.status.speedFactor = Math.round(feedPct);
    }

    const progress = toFiniteNumber(data.printProgress);
    if (progress !== undefined) this.status.job.progress = progress;
    const layer = toFiniteNumber(data.layer);
    if (layer !== undefined) this.status.job.currentLayer = layer;
    const totalLayers = toFiniteNumber(data.TotalLayer) ?? toFiniteNumber(data.totalLayer);
    if (totalLayers !== undefined) this.status.job.totalLayers = totalLayers;
    const elapsed = toFiniteNumber(data.printJobTime);
    if (elapsed !== undefined) this.status.job.elapsedSeconds = elapsed;
    const remaining = toFiniteNumber(data.printLeftTime) ?? toFiniteNumber(data.timesLeftToPrint);
    if (remaining !== undefined) this.status.job.remainingSeconds = remaining;

    const printPath = toStr(data.print);
    if (printPath && printPath.toLowerCase() !== 'localhost') {
      const base = printPath.split('/').pop() || printPath;
      this.status.job.fileName = base;
    } else if (printPath === '') {
      this.status.job.fileName = null;
    }

    const rawState = toFiniteNumber(data.state);
    if (rawState === 1) {
      this.status.state = 'PRINTING';
    } else if (rawState === 5) {
      this.status.state = 'PAUSED';
    } else if (rawState === 3) {
      this.status.state = 'ERROR';
    } else if (rawState === 0 || rawState === 2 || rawState === 4 || rawState === undefined) {
      const heating =
        this.status.temps.nozzle.target > this.status.temps.nozzle.current + 5 ||
        this.status.temps.bed.target > this.status.temps.bed.current + 5 ||
        this.status.temps.chamber.target > this.status.temps.chamber.current + 5;
      this.status.state = heating ? 'HEATING' : 'IDLE';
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
  }

  async disconnect(): Promise<void> {
    this.disconnected = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.pollAbort?.abort();
    this.pollAbort = null;
    this.status.connected = false;
    this.status.state = 'DISCONNECTED';
  }

  getStatus(): PrinterStatus {
    return structuredClone(this.status);
  }

  async sendGcode(command: string): Promise<string> {
    this.log('tx', command);
    await this.sendIotSet({ gcodeCmd: command });
    this.log('rx', 'ok');
    return 'ok';
  }

  async setTemperature(target: 'nozzle' | 'bed' | 'chamber', value: number): Promise<void> {
    const rounded = Math.round(value);
    if (target === 'nozzle') {
      await this.sendIotSet({ nozzleTemp2: String(rounded) });
      this.status.temps.nozzle.target = rounded;
    } else if (target === 'bed') {
      await this.sendIotSet({ bedTemp2: String(rounded) });
      this.status.temps.bed.target = rounded;
    } else {
      try {
        await this.sendIotSet({ chamberTemp2: String(rounded) });
      } catch {
        await this.sendGcode(`M141 S${rounded}`);
      }
      this.status.temps.chamber.target = rounded;
    }
  }

  async jogAxis(axis: 'X' | 'Y' | 'Z', deltaMm: number, speedMmS = 60): Promise<void> {
    await this.sendGcode(`G91\nG0 ${axis}${deltaMm} F${Math.round(speedMmS * 60)}\nG90`);
  }

  async homeAxes(axes: 'ALL' | 'XY' | 'Z'): Promise<void> {
    await this.sendGcode(axes === 'ALL' ? 'G28' : axes === 'XY' ? 'G28 X0 Y0' : 'G28 Z0');
  }

  async releaseSteppers(): Promise<void> {
    await this.sendGcode('M84');
  }

  async extrudeFilament(lengthMm: number, speedMmS = 5): Promise<void> {
    await this.sendGcode(`G91\nG1 E${lengthMm} F${Math.round(speedMmS * 60)}\nG90`);
  }

  async setFan(fan: 'model' | 'chamber', percent: number): Promise<void> {
    const pct = Math.max(0, Math.min(100, Math.round(percent)));
    if (fan === 'model') {
      if (pct === 0 || pct === 100) {
        await this.sendIotSet({ fan: pct ? '1' : '0' });
      } else {
        await this.sendGcode(`M106 S${Math.round((pct / 100) * 255)}`);
      }
      this.status.fans.model = pct;
    } else {
      await this.sendGcode(`M106 P2 S${Math.round((pct / 100) * 255)}`);
      this.status.fans.chamber = pct;
    }
  }

  async setAirPurifier(enabled: boolean): Promise<void> {
    await this.sendGcode(`M106 P3 S${enabled ? 255 : 0}`);
    this.status.airPurifierOn = enabled;
  }

  async setChamberLed(enabled: boolean): Promise<void> {
    await this.sendIotSet({ led: enabled ? '1' : '0' });
    this.status.chamberLedOn = enabled;
  }

  async setZOffset(offsetMm: number): Promise<void> {
    await this.sendGcode(`M851 Z${offsetMm.toFixed(2)}`);
    this.status.zOffset = offsetMm;
  }

  async setSpeedFactor(percent: number): Promise<void> {
    const pct = Math.round(percent);
    await this.sendIotSet({ setFeedratePct: String(pct) });
    this.status.speedFactor = pct;
  }

  async setFlowFactor(percent: number): Promise<void> {
    const pct = Math.round(percent);
    await this.sendGcode(`M221 S${pct}`);
    this.status.flowFactor = pct;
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
    const cleanName = fileName.replace(/[\\/:*?"'<>|#&=+]/g, '');
    if (!cleanName) throw new Error('Invalid G-code file name.');

    try {
      await uploadFtpFile(this.host, `${FTP_GZTEMP_DIR}${cleanName}`, content, this.ftpPort);
      this.fileDirs.set(cleanName, FTP_GZTEMP_DIR);
    } catch {
      await uploadFtpFile(this.host, `${FTP_PRINTER_FILES_DIR}${cleanName}`, content, this.ftpPort);
      this.fileDirs.set(cleanName, FTP_PRINTER_FILES_DIR);
    }

    return {
      name: cleanName,
      sizeBytes: content.length,
      modifiedAt: Date.now(),
    };
  }

  async listFiles(): Promise<PrinterFile[]> {
    const seen = new Map<string, PrinterFile>();
    for (const dir of [FTP_GZTEMP_DIR, FTP_PRINTER_FILES_DIR]) {
      try {
        const items = await listFtpFiles(this.host, dir, this.ftpPort);
        for (const item of items) {
          if (!seen.has(item.name)) {
            seen.set(item.name, item);
            this.fileDirs.set(item.name, dir);
          }
        }
      } catch {
        // Directory may not exist or FTP may be disabled on this firmware
      }
    }
    return Array.from(seen.values());
  }

  async deleteFile(fileName: string): Promise<void> {
    const preferred = this.fileDirs.get(fileName);
    const dirs = preferred
      ? [preferred, preferred === FTP_GZTEMP_DIR ? FTP_PRINTER_FILES_DIR : FTP_GZTEMP_DIR]
      : [FTP_GZTEMP_DIR, FTP_PRINTER_FILES_DIR];
    let lastErr: unknown;
    for (const dir of dirs) {
      try {
        await deleteFtpFile(this.host, `${dir}${fileName}`, this.ftpPort);
        this.fileDirs.delete(fileName);
        return;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(`Failed to delete ${fileName} via FTP`);
  }

  async startPrint(fileName: string): Promise<void> {
    const dir = this.fileDirs.get(fileName) || FTP_GZTEMP_DIR;
    const remotePath = `/media${dir}${fileName}`;
    await this.sendIotSet({ print: remotePath });
  }

  async pausePrint(): Promise<void> {
    await this.sendIotSet({ pause: '1' });
  }

  async resumePrint(): Promise<void> {
    await this.sendIotSet({ pause: '0' });
  }

  async cancelPrint(): Promise<void> {
    await this.sendIotSet({ stop: '1' });
  }
}

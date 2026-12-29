import fs from 'node:fs';
import path from 'node:path';
import type { PrinterAdapter } from './PrinterAdapter.ts';
import { inferCameraTransport } from '../utils/cameraProbe.ts';
import type {
  BedMeshData,
  ConsoleEntry,
  PrinterFile,
  PrinterStatus,
} from '../types.ts';

const BED_W = 510;
const BED_D = 510;
const BUILD_H = 610;
const AMBIENT_C = 24;

interface ParsedJobMeta {
  layerCount: number;
  estimatedSeconds: number;
  filamentUsedMm: number;
  filamentWeightG: number;
  nozzleTemp: number;
  bedTemp: number;
  chamberTemp: number;
  maxZ: number;
  cx: number;
  cy: number;
  w: number;
  d: number;
  airPurifier: boolean;
  autoLeveling: boolean;
}

function parseGcodeMeta(content: string): ParsedJobMeta {
  const num = (re: RegExp, fallback: number): number => {
    const m = re.exec(content);
    if (!m) return fallback;
    const v = parseFloat(m[1]);
    return Number.isFinite(v) ? v : fallback;
  };
  const minX = num(/;MINX:([-\d.]+)/, 185);
  const maxX = num(/;MAXX:([-\d.]+)/, 325);
  const minY = num(/;MINY:([-\d.]+)/, 185);
  const maxY = num(/;MAXY:([-\d.]+)/, 325);
  const layerMatches = content.match(/^;LAYER:\d+/gm);
  const headerLayers = num(/;LAYER_COUNT:(\d+)/, layerMatches ? layerMatches.length : 100);
  return {
    layerCount: Math.max(1, headerLayers),
    estimatedSeconds: Math.max(30, num(/;TIME:(\d+)/, 1800)),
    filamentUsedMm: num(/;FILAMENT_USED_MM:([\d.]+)/, 2400),
    filamentWeightG: num(/;FILAMENT_USED_G:([\d.]+)/, 7.2),
    nozzleTemp: num(/;NOZZLE_TEMP:(\d+)/, 215),
    bedTemp: num(/;BED_TEMP:(\d+)/, 60),
    chamberTemp: num(/;CHAMBER_TEMP:(\d+)/, 0),
    maxZ: Math.max(1, num(/;MAXZ:([\d.]+)/, 40)),
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    w: Math.max(20, maxX - minX),
    d: Math.max(20, maxY - minY),
    airPurifier: /;AIR_PURIFIER:1/.test(content),
    autoLeveling: /;AUTO_LEVELING:1/.test(content),
  };
}

function makeInitialMesh(): BedMeshData {
  // Realistic 510mm Carborundum glass bed mesh (gentle dome within ±0.14 mm)
  const points = [
    [-0.09, -0.04, 0.01, -0.03, -0.11],
    [-0.03, 0.05, 0.09, 0.04, -0.04],
    [0.02, 0.10, 0.14, 0.09, 0.01],
    [-0.02, 0.06, 0.08, 0.05, -0.03],
    [-0.10, -0.03, 0.02, -0.04, -0.12],
  ];
  const flat = points.flat();
  const min = Math.min(...flat);
  const max = Math.max(...flat);
  return {
    rows: 5,
    cols: 5,
    points,
    min,
    max,
    range: Number((max - min).toFixed(3)),
    updatedAt: Date.now(),
    probingIndex: null,
  };
}

function createSampleGcode(name: string, layers: number, nz: number, bed: number, chamber: number, size: number): string {
  const c = 255;
  const h = size / 2;
  const lines = [
    ';PRINTER:Creality Sermoon M500',
    ';BUILD_VOLUME:510x510x610',
    `;GENERATED_BY:Creality Print M500 Sample`,
    `;LAYER_COUNT:${layers}`,
    `;NOZZLE_TEMP:${nz}`,
    `;BED_TEMP:${bed}`,
    `;CHAMBER_TEMP:${chamber}`,
    `;TIME:${Math.round(layers * 18 + 150)}`,
    `;FILAMENT_USED_MM:${(layers * 110).toFixed(1)}`,
    `;FILAMENT_USED_G:${(layers * 0.34).toFixed(2)}`,
    `;MINX:${c - h}`,
    `;MAXX:${c + h}`,
    `;MINY:${c - h}`,
    `;MAXY:${c + h}`,
    `;MAXZ:${(layers * 0.3).toFixed(1)}`,
    `;AIR_PURIFIER:${chamber >= 45 ? 1 : 0}`,
    `;AUTO_LEVELING:1`,
    'G28',
    `M140 S${bed}`,
    chamber > 0 ? `M141 S${chamber}` : '; chamber off',
    `M109 S${nz}`,
    ...Array.from({ length: 5 }, (_, idx) => {
      const z = ((idx + 1) * 0.3).toFixed(2);
      const baseE = idx * 4;
      return [
        `;LAYER:${idx}`,
        `G1 Z${z} F600`,
        `G1 X${c - h} Y${c - h} E${(baseE + 0.5).toFixed(1)} F2400`,
        `G1 X${c + h} Y${c - h} E${(baseE + 1.5).toFixed(1)}`,
        `G1 X${c + h} Y${c + h} E${(baseE + 2.5).toFixed(1)}`,
        `G1 X${c - h} Y${c + h} E${(baseE + 3.5).toFixed(1)}`,
      ].join('\n');
    }),
    `;Sample ${name}`,
    'M104 S0',
    'M140 S0',
    'M84',
  ];
  return lines.join('\n');
}

export class VirtualM500Adapter implements PrinterAdapter {
  readonly mode = 'simulator' as const;
  private uploadsDir: string;
  private timer: NodeJS.Timeout | null = null;
  private consoleSeq = 1;
  private lastHistoryPush = 0;
  private levelingStep = 0;
  private levelingTimer = 0;
  private activeJobMeta: ParsedJobMeta | null = null;
  private jobSimSpeed = 12; // accelerates virtual layer preview so progress visibly moves
  private status: PrinterStatus;
  private onUpdate?: (status: PrinterStatus) => void;

  constructor(uploadsDir: string, onUpdate?: (status: PrinterStatus) => void) {
    this.uploadsDir = uploadsDir;
    this.onUpdate = onUpdate;
    fs.mkdirSync(this.uploadsDir, { recursive: true });
    this.seedSampleFiles();

    const now = Date.now();
    this.status = {
      mode: 'simulator',
      connected: true,
      host: '127.0.0.1',
      port: 3001,
      cameraUrl: null,
      state: 'IDLE',
      statusMessage: 'Virtual Sermoon M500 ready',
      model: 'Creality Sermoon M500 (Virtual)',
      firmware: 'M500-OS v2.4.8-sim',
      macAddress: 'C0:98:E5:M5:00:01',
      totalPrintHours: 142.6,
      temps: {
        nozzle: { current: AMBIENT_C, target: 0 },
        bed: { current: AMBIENT_C, target: 0 },
        chamber: { current: AMBIENT_C, target: 0 },
      },
      position: { x: 255, y: 255, z: 120, e: 0 },
      homed: { x: true, y: true, z: true },
      fans: { model: 0, chamber: 25 },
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
      bedMesh: makeInitialMesh(),
      tempHistory: [],
      console: [],
      auxLevelingPoint: null,
      printPreviewHeightMm: 0,
      printFootprintMm: { w: 120, d: 120, cx: 255, cy: 255 },
    };

    // Pre-seed 20 seconds of ambient history so chart renders immediately
    for (let i = 19; i >= 0; i--) {
      this.status.tempHistory.push({
        timestamp: now - i * 1000,
        nozzle: AMBIENT_C,
        nozzleTarget: 0,
        bed: AMBIENT_C,
        bedTarget: 0,
        chamber: AMBIENT_C,
        chamberTarget: 0,
      });
    }
    this.log('info', 'Virtual Sermoon M500 emulator initialized (510×510×610 mm, 0.6mm nozzle).');
    this.log('rx', 'echo:CR-Touch mesh loaded (range 0.260mm)');
  }

  private seedSampleFiles(): void {
    const f1 = path.join(this.uploadsDir, 'M500_Calibration_Cube_PLA.gcode');
    const f2 = path.join(this.uploadsDir, 'Flange_Bracket_ABS_55C.gcode');
    if (!fs.existsSync(f1)) {
      fs.writeFileSync(f1, createSampleGcode('M500 Calibration Cube', 133, 215, 60, 0, 40), 'utf8');
    }
    if (!fs.existsSync(f2)) {
      fs.writeFileSync(f2, createSampleGcode('Flange Bracket ABS', 216, 260, 105, 55, 180), 'utf8');
    }
  }

  private log(direction: ConsoleEntry['direction'], text: string): void {
    this.status.console.push({
      id: this.consoleSeq++,
      timestamp: Date.now(),
      direction,
      text,
    });
    if (this.status.console.length > 150) {
      this.status.console.splice(0, this.status.console.length - 150);
    }
  }

  async connect(): Promise<void> {
    this.status.connected = true;
    if (this.status.state === 'DISCONNECTED') this.status.state = 'IDLE';
    if (!this.timer) {
      this.timer = setInterval(() => this.tick(0.5), 500);
    }
    this.onUpdate?.(this.getStatus());
  }

  async disconnect(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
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

  private stepTemp(reading: { current: number; target: number }, heatRate: number, coolRate: number, dt: number): void {
    const goal = reading.target > 0 ? reading.target : AMBIENT_C;
    const diff = goal - reading.current;
    if (Math.abs(diff) < 0.15) {
      reading.current = Number(goal.toFixed(1));
      return;
    }
    if (diff > 0) {
      reading.current = Number((reading.current + Math.min(diff, heatRate * dt)).toFixed(1));
    } else {
      reading.current = Number((reading.current + Math.max(diff, -coolRate * dt)).toFixed(1));
    }
  }

  private tick(dt: number): void {
    if (!this.status.connected) return;

    if (this.status.state !== 'ESTOP') {
      // Realistic M500 thermal dynamics (slightly accelerated in sim so users see live heating smoothly)
      this.stepTemp(this.status.temps.nozzle, 4.5, 1.4, dt);
      this.stepTemp(this.status.temps.bed, 1.9, 0.55, dt);
      this.stepTemp(this.status.temps.chamber, 0.9, 0.25, dt);
    }

    // Handle CR-Touch 5x5 Auto Leveling sequence
    if (this.status.state === 'LEVELING') {
      this.levelingTimer += dt;
      if (this.levelingTimer >= 0.45) {
        this.levelingTimer = 0;
        const idx = this.levelingStep;
        if (idx < 25) {
          const row = Math.floor(idx / 5);
          const col = row % 2 === 0 ? idx % 5 : 4 - (idx % 5);
          const px = 40 + col * ((BED_W - 80) / 4);
          const py = 40 + row * ((BED_D - 80) / 4);
          this.status.position.x = Number(px.toFixed(1));
          this.status.position.y = Number(py.toFixed(1));
          this.status.position.z = 4.2;
          // Realistic subtle dome + tiny noise
          const dx = (col - 2) / 2;
          const dy = (row - 2) / 2;
          const val = Number((0.12 - (dx * dx + dy * dy) * 0.14 + (Math.random() - 0.5) * 0.03).toFixed(3));
          this.status.bedMesh.points[row][col] = val;
          this.status.bedMesh.probingIndex = row * 5 + col;
          this.status.statusMessage = `CR-Touch probing point ${idx + 1}/25 (${Math.round(px)}, ${Math.round(py)})`;
          this.levelingStep++;
        } else {
          const flat = this.status.bedMesh.points.flat();
          this.status.bedMesh.min = Math.min(...flat);
          this.status.bedMesh.max = Math.max(...flat);
          this.status.bedMesh.range = Number((this.status.bedMesh.max - this.status.bedMesh.min).toFixed(3));
          this.status.bedMesh.updatedAt = Date.now();
          this.status.bedMesh.probingIndex = null;
          this.status.position = { x: 255, y: 255, z: 25, e: this.status.position.e };
          this.status.state = 'IDLE';
          this.status.statusMessage = `Auto leveling complete (mesh range ${this.status.bedMesh.range.toFixed(3)} mm)`;
          this.log('rx', `ok Bilinear Leveling Grid saved. Variance: ${this.status.bedMesh.range.toFixed(3)} mm`);
        }
      }
    }

    // Handle active print job execution
    if (this.status.state === 'HEATING' && this.activeJobMeta) {
      const nOk = this.status.temps.nozzle.current >= this.status.temps.nozzle.target - 3;
      const bOk = this.status.temps.bed.current >= this.status.temps.bed.target - 2;
      const cOk =
        this.status.temps.chamber.target <= 0 ||
        this.status.temps.chamber.current >= this.status.temps.chamber.target - 2;
      this.status.job.elapsedSeconds += dt;
      if (nOk && bOk && cOk) {
        this.status.state = 'PRINTING';
        this.status.statusMessage = `Printing ${this.status.job.fileName}`;
        this.log('rx', `ok Targets reached. Starting print: ${this.status.job.fileName}`);
      } else {
        const parts: string[] = [];
        if (!cOk) parts.push(`Chamber ${this.status.temps.chamber.current.toFixed(0)}/${this.status.temps.chamber.target}°C`);
        if (!bOk) parts.push(`Bed ${this.status.temps.bed.current.toFixed(0)}/${this.status.temps.bed.target}°C`);
        if (!nOk) parts.push(`Nozzle ${this.status.temps.nozzle.current.toFixed(0)}/${this.status.temps.nozzle.target}°C`);
        this.status.statusMessage = `Heating: ${parts.join(' · ')}`;
      }
    } else if (this.status.state === 'PRINTING' && this.activeJobMeta) {
      if (this.status.filamentRunout) {
        this.status.state = 'PAUSED';
        this.status.statusMessage = 'PAUSED: Filament runout sensor triggered';
        this.log('error', 'Error: Filament runout detected! Replace spool and resume.');
      } else {
        const meta = this.activeJobMeta;
        const factor = this.status.speedFactor / 100;
        this.status.job.elapsedSeconds += dt * this.jobSimSpeed * factor;
        const progress = Math.min(100, (this.status.job.elapsedSeconds / meta.estimatedSeconds) * 100);
        this.status.job.progress = Number(progress.toFixed(1));
        this.status.job.currentLayer = Math.min(
          meta.layerCount,
          Math.max(1, Math.ceil((progress / 100) * meta.layerCount))
        );
        this.status.job.remainingSeconds = Math.max(
          0,
          Math.round((meta.estimatedSeconds - this.status.job.elapsedSeconds) / Math.max(0.2, factor))
        );
        this.status.job.filamentUsedMm = Number(((progress / 100) * meta.filamentUsedMm).toFixed(1));
        this.status.printPreviewHeightMm = Number(((progress / 100) * meta.maxZ).toFixed(2));

        // Orbit nozzle smoothly across model footprint
        const angle = this.status.job.elapsedSeconds * 0.65;
        const rx = meta.w * 0.36;
        const ry = meta.d * 0.36;
        this.status.position.x = Number((meta.cx + Math.cos(angle) * rx).toFixed(1));
        this.status.position.y = Number((meta.cy + Math.sin(angle * 1.3) * ry).toFixed(1));
        this.status.position.z = Number(Math.max(0.3, this.status.printPreviewHeightMm).toFixed(2));
        this.status.position.e = this.status.job.filamentUsedMm;

        if (progress >= 100) {
          const doneFile = this.status.job.fileName;
          this.status.totalPrintHours = Number((this.status.totalPrintHours + meta.estimatedSeconds / 3600).toFixed(2));
          this.status.state = 'IDLE';
          this.status.temps.nozzle.target = 0;
          this.status.temps.bed.target = 0;
          this.status.temps.chamber.target = 0;
          this.status.fans.model = 0;
          this.status.airPurifierOn = false;
          this.status.position = { x: 0, y: 500, z: Math.min(BUILD_H, meta.maxZ + 15), e: this.status.position.e };
          this.status.statusMessage = this.status.printAndTurnOff
            ? `Completed ${doneFile} — Auto power-off triggered`
            : `Completed ${doneFile}`;
          this.log('info', `Print completed: ${doneFile}. Parked bed at front (X0 Y500).`);
          if (this.status.printAndTurnOff) {
            this.log('info', 'M81 executed: Sermoon M500 Print-and-Turn-Off standby.');
          }
          this.activeJobMeta = null;
        }
      }
    }

    // Record temperature history once per second
    const now = Date.now();
    if (now - this.lastHistoryPush >= 1000) {
      this.lastHistoryPush = now;
      this.status.tempHistory.push({
        timestamp: now,
        nozzle: this.status.temps.nozzle.current,
        nozzleTarget: this.status.temps.nozzle.target,
        bed: this.status.temps.bed.current,
        bedTarget: this.status.temps.bed.target,
        chamber: this.status.temps.chamber.current,
        chamberTarget: this.status.temps.chamber.target,
      });
      if (this.status.tempHistory.length > 180) {
        this.status.tempHistory.shift();
      }
    }

    this.onUpdate?.(this.getStatus());
  }

  private assertNotEstop(): void {
    if (this.status.state === 'ESTOP') {
      throw new Error('Printer is in Emergency Stop (M112). Reset E-Stop to resume control.');
    }
  }

  async sendGcode(rawCmd: string): Promise<string> {
    const cmd = rawCmd.trim().toUpperCase();
    if (!cmd) return 'ok';
    this.log('tx', cmd);

    if (cmd.startsWith('M112')) {
      await this.emergencyStop();
      return 'Error: Emergency Stop triggered';
    }
    if (cmd.startsWith('M999')) {
      await this.resetEmergencyStop();
      return 'ok Reset complete';
    }
    if (this.status.state === 'ESTOP') {
      const msg = 'Error: Halted (M112). Send M999 or Reset E-Stop.';
      this.log('error', msg);
      return msg;
    }

    let reply = 'ok';
    if (cmd.startsWith('M105')) {
      const { nozzle, bed, chamber } = this.status.temps;
      reply = `ok T:${nozzle.current.toFixed(1)} /${nozzle.target.toFixed(1)} B:${bed.current.toFixed(1)} /${bed.target.toFixed(1)} C:${chamber.current.toFixed(1)} /${chamber.target.toFixed(1)}`;
    } else if (cmd.startsWith('M114')) {
      const { x, y, z, e } = this.status.position;
      reply = `X:${x.toFixed(2)} Y:${y.toFixed(2)} Z:${z.toFixed(2)} E:${e.toFixed(2)} ok`;
    } else if (cmd.startsWith('M503')) {
      reply = `echo:M92 X80 Y80 Z400 E424.9 | M203 X150 Y150 Z15 E45 | M851 Z${this.status.zOffset.toFixed(2)} | ok`;
    } else if (cmd.startsWith('G28')) {
      const hasX = cmd.includes('X'), hasY = cmd.includes('Y'), hasZ = cmd.includes('Z');
      if (!hasX && !hasY && !hasZ) await this.homeAxes('ALL');
      else if (hasZ && !hasX && !hasY) await this.homeAxes('Z');
      else await this.homeAxes('XY');
      reply = 'ok Homing done';
    } else if (cmd.startsWith('G29')) {
      await this.runAutoLeveling();
      reply = 'ok CR-Touch auto leveling started';
    } else if (cmd.startsWith('M84')) {
      await this.releaseSteppers();
      reply = 'ok Steppers disabled';
    } else if (cmd.startsWith('M104') || cmd.startsWith('M109')) {
      const m = /S([-\d.]+)/.exec(cmd);
      if (m) await this.setTemperature('nozzle', Number(m[1]));
    } else if (cmd.startsWith('M140') || cmd.startsWith('M190')) {
      const m = /S([-\d.]+)/.exec(cmd);
      if (m) await this.setTemperature('bed', Number(m[1]));
    } else if (cmd.startsWith('M141') || cmd.startsWith('M191')) {
      const m = /S([-\d.]+)/.exec(cmd);
      if (m) await this.setTemperature('chamber', Number(m[1]));
    } else if (cmd.startsWith('M106')) {
      const sM = /S(\d+)/.exec(cmd);
      const pM = /P(\d+)/.exec(cmd);
      const pct = sM ? Math.round((Number(sM[1]) / 255) * 100) : 100;
      const idx = pM ? Number(pM[1]) : 0;
      if (idx === 3) await this.setAirPurifier(pct > 0);
      else if (idx === 2) await this.setFan('chamber', pct);
      else await this.setFan('model', pct);
    } else if (cmd.startsWith('M107')) {
      await this.setFan('model', 0);
    } else {
      reply = `ok (virtual executed: ${cmd})`;
    }

    this.log('rx', reply);
    this.onUpdate?.(this.getStatus());
    return reply;
  }

  async setTemperature(target: 'nozzle' | 'bed' | 'chamber', value: number): Promise<void> {
    this.assertNotEstop();
    const limits = { nozzle: 300, bed: 120, chamber: 60 };
    const clamped = Math.max(0, Math.min(limits[target], Math.round(value)));
    this.status.temps[target].target = clamped;
    this.log('info', `Target ${target} temperature set to ${clamped}°C`);
    this.onUpdate?.(this.getStatus());
  }

  async jogAxis(axis: 'X' | 'Y' | 'Z', deltaMm: number): Promise<void> {
    this.assertNotEstop();
    if (axis === 'X') {
      this.status.position.x = Number(Math.max(0, Math.min(BED_W, this.status.position.x + deltaMm)).toFixed(2));
    } else if (axis === 'Y') {
      this.status.position.y = Number(Math.max(0, Math.min(BED_D, this.status.position.y + deltaMm)).toFixed(2));
    } else {
      this.status.position.z = Number(Math.max(0, Math.min(BUILD_H, this.status.position.z + deltaMm)).toFixed(2));
    }
    this.log('tx', `G91; G0 ${axis}${deltaMm > 0 ? '+' : ''}${deltaMm} F3000; G90`);
    this.onUpdate?.(this.getStatus());
  }

  async homeAxes(axes: 'ALL' | 'XY' | 'Z'): Promise<void> {
    this.assertNotEstop();
    if (axes === 'ALL' || axes === 'XY') {
      this.status.position.x = 0;
      this.status.position.y = 0;
      this.status.homed.x = true;
      this.status.homed.y = true;
    }
    if (axes === 'ALL' || axes === 'Z') {
      this.status.position.z = 0;
      this.status.homed.z = true;
    }
    this.log('info', `Homed ${axes} axes.`);
    this.onUpdate?.(this.getStatus());
  }

  async releaseSteppers(): Promise<void> {
    this.status.homed = { x: false, y: false, z: false };
    this.log('info', 'Steppers released (M84).');
    this.onUpdate?.(this.getStatus());
  }

  async extrudeFilament(lengthMm: number): Promise<void> {
    this.assertNotEstop();
    if (this.status.temps.nozzle.current < 170) {
      const msg = `Cold extrusion prevented (${this.status.temps.nozzle.current.toFixed(0)}°C < 170°C). Preheat nozzle first.`;
      this.log('error', msg);
      throw new Error(msg);
    }
    this.status.position.e = Number((this.status.position.e + lengthMm).toFixed(2));
    this.log('info', lengthMm >= 0 ? `Fed +${lengthMm} mm filament.` : `Retracted ${lengthMm} mm filament.`);
    this.onUpdate?.(this.getStatus());
  }

  async setFan(fan: 'model' | 'chamber', percent: number): Promise<void> {
    this.assertNotEstop();
    this.status.fans[fan] = Math.max(0, Math.min(100, Math.round(percent)));
    this.onUpdate?.(this.getStatus());
  }

  async setAirPurifier(enabled: boolean): Promise<void> {
    this.assertNotEstop();
    this.status.airPurifierOn = enabled;
    this.log('info', `HEPA / Carbon air purifier ${enabled ? 'ON' : 'OFF'}`);
    this.onUpdate?.(this.getStatus());
  }

  async setChamberLed(enabled: boolean): Promise<void> {
    this.status.chamberLedOn = enabled;
    this.onUpdate?.(this.getStatus());
  }

  async setZOffset(offsetMm: number): Promise<void> {
    this.assertNotEstop();
    this.status.zOffset = Number(Math.max(-2, Math.min(2, offsetMm)).toFixed(2));
    this.log('info', `Baby-step Z-Offset set to ${this.status.zOffset >= 0 ? '+' : ''}${this.status.zOffset.toFixed(2)} mm`);
    this.onUpdate?.(this.getStatus());
  }

  async setSpeedFactor(percent: number): Promise<void> {
    this.assertNotEstop();
    this.status.speedFactor = Math.max(20, Math.min(200, Math.round(percent)));
    this.onUpdate?.(this.getStatus());
  }

  async setFlowFactor(percent: number): Promise<void> {
    this.assertNotEstop();
    this.status.flowFactor = Math.max(50, Math.min(150, Math.round(percent)));
    this.onUpdate?.(this.getStatus());
  }

  async setPrintAndTurnOff(enabled: boolean): Promise<void> {
    this.status.printAndTurnOff = enabled;
    this.log('info', `Print & Auto Power-Off ${enabled ? 'ENABLED' : 'DISABLED'}`);
    this.onUpdate?.(this.getStatus());
  }

  async runAutoLeveling(): Promise<void> {
    this.assertNotEstop();
    if (this.status.state === 'PRINTING' || this.status.state === 'HEATING') {
      throw new Error('Cannot run CR-Touch bed leveling while printing.');
    }
    this.status.state = 'LEVELING';
    this.levelingStep = 0;
    this.levelingTimer = 0.5;
    this.status.auxLevelingPoint = null;
    this.status.statusMessage = 'CR-Touch 5×5 auto leveling starting...';
    this.log('info', 'Starting CR-Touch 25-point auto leveling across 510×510 mm bed...');
    this.onUpdate?.(this.getStatus());
  }

  async runAuxLevelingPoint(point: 1 | 2 | 3 | null): Promise<void> {
    this.assertNotEstop();
    this.status.auxLevelingPoint = point;
    if (point === 1) {
      this.status.position = { x: 45, y: 45, z: 0.2, e: this.status.position.e };
      this.log('info', 'Aux Leveling Point 1 (Front-Left): adjust front-left hand nut.');
    } else if (point === 2) {
      this.status.position = { x: 465, y: 45, z: 0.2, e: this.status.position.e };
      this.log('info', 'Aux Leveling Point 2 (Front-Right): adjust front-right hand nut.');
    } else if (point === 3) {
      this.status.position = { x: 255, y: 465, z: 0.2, e: this.status.position.e };
      this.log('info', 'Aux Leveling Point 3 (Rear-Center): adjust rear leveling nut.');
    } else {
      this.status.position.z = 25;
      this.log('info', 'Exited 3-point auxiliary leveling.');
    }
    this.onUpdate?.(this.getStatus());
  }

  async emergencyStop(): Promise<void> {
    this.activeJobMeta = null;
    this.status.state = 'ESTOP';
    this.status.temps.nozzle.target = 0;
    this.status.temps.bed.target = 0;
    this.status.temps.chamber.target = 0;
    this.status.fans.model = 0;
    this.status.fans.chamber = 0;
    this.status.airPurifierOn = false;
    this.status.bedMesh.probingIndex = null;
    this.status.statusMessage = 'EMERGENCY STOP (M112) — Heaters & motors killed';
    this.log('error', '!!! EMERGENCY STOP (M112) ACTIVATED !!! All outputs disabled.');
    this.onUpdate?.(this.getStatus());
  }

  async resetEmergencyStop(): Promise<void> {
    this.status.state = 'IDLE';
    this.status.statusMessage = 'Virtual Sermoon M500 reset and ready';
    this.log('info', 'E-Stop cleared (M999). Ready.');
    this.onUpdate?.(this.getStatus());
  }

  async uploadGcode(fileName: string, content: Buffer): Promise<PrinterFile> {
    const safeName = path.basename(fileName).replace(/[^a-zA-Z0-9._-]/g, '_');
    const finalName = safeName.toLowerCase().endsWith('.gcode') ? safeName : `${safeName}.gcode`;
    const filePath = path.join(this.uploadsDir, finalName);
    fs.writeFileSync(filePath, content);
    const meta = parseGcodeMeta(content.toString('utf8'));
    this.log('info', `Uploaded ${finalName} (${(content.length / 1024).toFixed(1)} KB, ${meta.layerCount} layers)`);
    return {
      name: finalName,
      sizeBytes: content.length,
      modifiedAt: Date.now(),
      layerCount: meta.layerCount,
      estimatedSeconds: meta.estimatedSeconds,
      filamentWeightG: meta.filamentWeightG,
    };
  }

  async listFiles(): Promise<PrinterFile[]> {
    const entries = fs.readdirSync(this.uploadsDir);
    const files: PrinterFile[] = [];
    for (const name of entries) {
      if (!name.toLowerCase().endsWith('.gcode')) continue;
      const fp = path.join(this.uploadsDir, name);
      const st = fs.statSync(fp);
      const text = fs.readFileSync(fp, 'utf8');
      const meta = parseGcodeMeta(text);
      files.push({
        name,
        sizeBytes: st.size,
        modifiedAt: st.mtimeMs,
        layerCount: meta.layerCount,
        estimatedSeconds: meta.estimatedSeconds,
        filamentWeightG: meta.filamentWeightG,
      });
    }
    return files.sort((a, b) => b.modifiedAt - a.modifiedAt);
  }

  async deleteFile(fileName: string): Promise<void> {
    const safe = path.basename(fileName);
    const fp = path.join(this.uploadsDir, safe);
    if (fs.existsSync(fp)) {
      fs.unlinkSync(fp);
      this.log('info', `Deleted ${safe}`);
    }
  }

  async startPrint(fileName: string): Promise<void> {
    this.assertNotEstop();
    const safe = path.basename(fileName);
    const fp = path.join(this.uploadsDir, safe);
    if (!fs.existsSync(fp)) {
      throw new Error(`File not found on printer: ${safe}`);
    }
    const meta = parseGcodeMeta(fs.readFileSync(fp, 'utf8'));
    this.activeJobMeta = meta;
    this.status.temps.nozzle.target = meta.nozzleTemp;
    this.status.temps.bed.target = meta.bedTemp;
    this.status.temps.chamber.target = meta.chamberTemp;
    this.status.airPurifierOn = meta.airPurifier;
    this.status.printPreviewHeightMm = 0;
    this.status.printFootprintMm = { w: meta.w, d: meta.d, cx: meta.cx, cy: meta.cy };
    this.status.filamentRunout = false;
    this.status.state = 'HEATING';
    this.status.job = {
      fileName: safe,
      progress: 0,
      currentLayer: 0,
      totalLayers: meta.layerCount,
      elapsedSeconds: 0,
      remainingSeconds: meta.estimatedSeconds,
      filamentUsedMm: 0,
      startedAt: Date.now(),
    };
    this.status.statusMessage = `Heating for ${safe}`;
    this.log('info', `Job started: ${safe} (Nozzle ${meta.nozzleTemp}°C / Bed ${meta.bedTemp}°C / Chamber ${meta.chamberTemp}°C)`);
    this.onUpdate?.(this.getStatus());
  }

  async pausePrint(): Promise<void> {
    if (this.status.state === 'PRINTING' || this.status.state === 'HEATING') {
      this.status.state = 'PAUSED';
      this.status.statusMessage = `Paused ${this.status.job.fileName}`;
      this.log('info', 'Print paused.');
      this.onUpdate?.(this.getStatus());
    }
  }

  async resumePrint(): Promise<void> {
    this.assertNotEstop();
    if (this.status.state === 'PAUSED') {
      if (this.status.filamentRunout) {
        this.status.filamentRunout = false;
        this.log('info', 'Filament reloaded; sensor cleared.');
      }
      this.status.state = this.activeJobMeta && this.status.job.currentLayer === 0 ? 'HEATING' : 'PRINTING';
      this.status.statusMessage = `Resumed ${this.status.job.fileName}`;
      this.log('info', 'Print resumed.');
      this.onUpdate?.(this.getStatus());
    }
  }

  async cancelPrint(): Promise<void> {
    this.activeJobMeta = null;
    this.status.state = 'IDLE';
    this.status.temps.nozzle.target = 0;
    this.status.temps.bed.target = 0;
    this.status.temps.chamber.target = 0;
    this.status.fans.model = 0;
    this.status.job = {
      fileName: null,
      progress: 0,
      currentLayer: 0,
      totalLayers: 0,
      elapsedSeconds: 0,
      remainingSeconds: 0,
      filamentUsedMm: 0,
      startedAt: null,
    };
    this.status.printPreviewHeightMm = 0;
    this.status.position = { x: 0, y: 500, z: Math.min(BUILD_H, this.status.position.z + 10), e: this.status.position.e };
    this.status.statusMessage = 'Print cancelled — cooled & parked';
    this.log('info', 'Print cancelled by user.');
    this.onUpdate?.(this.getStatus());
  }

  async setRunoutSimulated(runout: boolean): Promise<void> {
    this.status.filamentRunout = runout;
    this.log(runout ? 'error' : 'info', runout ? 'Simulated filament runout triggered.' : 'Simulated filament sensor restored.');
    this.onUpdate?.(this.getStatus());
  }
}

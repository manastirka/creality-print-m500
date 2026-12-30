import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Fan,
  Home,
  Pause,
  Play,
  Plug,
  Power,
  ShieldCheck,
  Square,
  Trash2,
  Unlock,
  Upload,
  XCircle,
} from 'lucide-react';
import type { PrinterConnectionConfig, PrinterFile, PrinterStatus } from '../types/printer.ts';
import { printerApi } from '../services/printerApi.ts';
import { formatBytes, formatDuration } from '../utils/format.ts';
import { TemperatureChart } from './TemperatureChart.tsx';
import { CameraFeed } from './CameraFeed.tsx';
import { ConnectionModal } from './ConnectionModal.tsx';

interface DeviceStageProps {
  status: PrinterStatus | null;
  onStatusUpdate: (s: PrinterStatus) => void;
  onNotify: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

function meshColor(val: number): string {
  // Blue (-0.25mm) -> Emerald (0mm) -> Orange/Red (+0.25mm)
  const t = Math.max(-1, Math.min(1, val / 0.22));
  const hue = t >= 0 ? 155 - t * 145 : 155 + Math.abs(t) * 65;
  return `hsl(${hue}, 62%, 34%)`;
}

export function DeviceStage({ status, onStatusUpdate, onNotify }: DeviceStageProps) {
  const [files, setFiles] = useState<PrinterFile[]>([]);
  const [jogStep, setJogStep] = useState(10);
  const [extrudeLen, setExtrudeLen] = useState(25);
  const [consoleCmd, setConsoleCmd] = useState('');
  const [showConnModal, setShowConnModal] = useState(false);

  const [nozzleInput, setNozzleInput] = useState('200');
  const [bedInput, setBedInput] = useState('50');
  const [chamberInput, setChamberInput] = useState('55');

  const loadFiles = async () => {
    try {
      const res = await printerApi.listFiles();
      setFiles(res.files);
    } catch {
      // ignore if disconnected
    }
  };

  useEffect(() => {
    void loadFiles();
  }, [status?.job.fileName, status?.mode]);

  if (!status) {
    return (
      <div className="device-stage" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ color: 'var(--text-secondary)' }}>Connecting to Sermoon M500 control server...</div>
      </div>
    );
  }

  const run = async (fn: () => Promise<PrinterStatus | unknown>, okMsg?: string) => {
    try {
      const res = await fn();
      if (res && typeof res === 'object' && 'temps' in res) {
        onStatusUpdate(res as PrinterStatus);
      }
      if (okMsg) onNotify(okMsg, 'success');
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'Printer command failed', 'error');
    }
  };

  const handleUploadLocal = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await printerApi.uploadGcodeText(file.name, text);
      await loadFiles();
      onNotify(`Uploaded ${file.name}`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Upload failed', 'error');
    }
    e.target.value = '';
  };

  const handleConnect = async (cfg: PrinterConnectionConfig) => {
    const next = await printerApi.connect(cfg);
    onStatusUpdate(next);
    await loadFiles();
    onNotify(`Connected: ${next.model}`, 'success');
  };

  const badgeClass =
    status.state === 'ESTOP'
      ? 'estop'
      : status.state === 'ERROR'
        ? 'error'
        : status.state === 'HEATING'
          ? 'heating'
          : status.state === 'LEVELING'
            ? 'leveling'
            : status.state === 'PAUSED'
              ? 'paused'
              : '';

  const isCold = status.temps.nozzle.current < 170;

  return (
    <div className="device-stage" id="device-stage">
      {/* Top Connection & Machine Bar */}
      <div className="device-conn-strip">
        <div className="device-conn-left">
          <span className={`state-badge ${badgeClass}`}>{status.state}</span>
          <div>
            <strong style={{ fontSize: 13 }}>{status.model}</strong>
            <span className="printer-card-meta" style={{ marginLeft: 10 }}>
              {status.firmware} · {status.host}:{status.port} · {status.totalPrintHours.toFixed(1)}h total
            </span>
          </div>
          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>— {status.statusMessage}</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {status.mode === 'simulator' && (
            <button
              id="btn-sim-runout"
              className={`btn btn-sm ${status.filamentRunout ? 'btn-danger' : 'btn-secondary'}`}
              onClick={() => run(() => printerApi.setRunoutSim(!status.filamentRunout))}
            >
              <AlertTriangle size={13} />
              {status.filamentRunout ? 'Restore Filament' : 'Sim Runout'}
            </button>
          )}
          <button id="btn-open-conn" className="btn btn-secondary btn-sm" onClick={() => setShowConnModal(true)}>
            <Plug size={13} /> Connection
          </button>
          {status.state === 'ESTOP' ? (
            <button id="btn-reset-estop" className="btn btn-primary btn-sm" onClick={() => run(printerApi.resetEstop, 'E-Stop reset')}>
              Reset E-Stop
            </button>
          ) : (
            <button className="btn btn-danger btn-sm" onClick={() => run(printerApi.estop)}>
              E-STOP (M112)
            </button>
          )}
        </div>
      </div>

      {/* 3-Column Control Grid */}
      <div className="device-grid">
        {/* LEFT COLUMN: Camera + Active Job + Files */}
        <div className="device-col">
          <CameraFeed
            status={status}
            onStatusUpdate={onStatusUpdate}
            onToggleLed={() => run(() => printerApi.setFans({ chamberLed: !status.chamberLedOn }))}
          />

          <section className="panel-card">
            <div className="panel-card-header">
              <span className="panel-card-title">Active Print Job</span>
              <span className="mono" style={{ fontSize: 12, color: 'var(--accent)' }}>
                {status.job.progress.toFixed(1)}%
              </span>
            </div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>
              {status.job.fileName || 'No active print job'}
            </div>
            <div className="progress-bar-track">
              <div className="progress-bar-fill" style={{ width: `${status.job.progress}%` }} />
            </div>
            <div className="printer-card-meta" style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Layer {status.job.currentLayer}/{status.job.totalLayers}</span>
              <span>Elapsed {formatDuration(status.job.elapsedSeconds)}</span>
              <span>ETA {formatDuration(status.job.remainingSeconds)}</span>
            </div>

            <div style={{ display: 'flex', gap: 6 }}>
              {status.state === 'PAUSED' ? (
                <button className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => run(printerApi.resumePrint)}>
                  <Play size={13} /> Resume
                </button>
              ) : (
                <button
                  className="btn btn-secondary btn-sm"
                  style={{ flex: 1 }}
                  disabled={status.state !== 'PRINTING' && status.state !== 'HEATING'}
                  onClick={() => run(printerApi.pausePrint)}
                >
                  <Pause size={13} /> Pause
                </button>
              )}
              <button
                className="btn btn-danger btn-sm"
                style={{ flex: 1 }}
                disabled={!status.job.fileName}
                onClick={() => run(printerApi.cancelPrint)}
              >
                <Square size={12} /> Stop
              </button>
            </div>

            <div className="field-row">
              <span className="field-label">Speed Override</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="range"
                  className="range-slider"
                  min={20}
                  max={200}
                  value={status.speedFactor}
                  onChange={(e) => run(() => printerApi.setTuning({ speedFactor: Number(e.target.value) }))}
                />
                <span className="mono" style={{ width: 38, textAlign: 'right', fontSize: 11 }}>{status.speedFactor}%</span>
              </div>
            </div>
            <div className="field-row">
              <span className="field-label">Flow Rate</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="range"
                  className="range-slider"
                  min={50}
                  max={150}
                  value={status.flowFactor}
                  onChange={(e) => run(() => printerApi.setTuning({ flowFactor: Number(e.target.value) }))}
                />
                <span className="mono" style={{ width: 38, textAlign: 'right', fontSize: 11 }}>{status.flowFactor}%</span>
              </div>
            </div>
            <div className="field-row">
              <span className="field-label">Z-Offset Baby-step</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, justifyContent: 'flex-end' }}>
                <button className="chip-btn" onClick={() => run(() => printerApi.setTuning({ zOffset: status.zOffset - 0.05 }))}>-0.05</button>
                <span className="mono" style={{ fontSize: 11, minWidth: 46, textAlign: 'center' }}>
                  {status.zOffset >= 0 ? '+' : ''}{status.zOffset.toFixed(2)}
                </span>
                <button className="chip-btn" onClick={() => run(() => printerApi.setTuning({ zOffset: status.zOffset + 0.05 }))}>+0.05</button>
              </div>
            </div>
            <div
              className="checkbox-row"
              onClick={() => run(() => printerApi.setTuning({ printAndTurnOff: !status.printAndTurnOff }))}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Power size={13} /> Print &amp; Auto Power-Off
              </span>
              <span className={`toggle ${status.printAndTurnOff ? 'on' : ''}`} />
            </div>
          </section>

          <section className="panel-card">
            <div className="panel-card-header">
              <span className="panel-card-title">On-Printer Files &amp; Queue</span>
              <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer' }}>
                <Upload size={12} /> Upload
                <input type="file" accept=".gcode" hidden onChange={handleUploadLocal} />
              </label>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 190, overflowY: 'auto' }}>
              {files.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No .gcode files stored yet.</div>
              ) : (
                files.map((f) => (
                  <div key={f.name} className="file-row">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="object-name" style={{ fontSize: 12 }}>{f.name}</div>
                      <div className="printer-card-meta">
                        {formatBytes(f.sizeBytes)}
                        {f.layerCount ? ` · ${f.layerCount}L` : ''}
                        {f.estimatedSeconds ? ` · ${formatDuration(f.estimatedSeconds)}` : ''}
                      </div>
                    </div>
                    <button
                      className="btn btn-primary btn-sm"
                      title="Start Print"
                      onClick={() => run(() => printerApi.startPrint(f.name), `Started ${f.name}`)}
                    >
                      <Play size={12} />
                    </button>
                    <button
                      className="icon-btn danger"
                      title="Delete File"
                      onClick={async () => {
                        await printerApi.deleteFile(f.name);
                        await loadFiles();
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>

        {/* CENTER COLUMN: Thermal Graph + Controls + Chamber & Cooling + Console */}
        <div className="device-col">
          <section className="panel-card">
            <div className="panel-card-header">
              <span className="panel-card-title">Thermal Control &amp; Graph</span>
              <span className="field-unit">1600W Thermostatic</span>
            </div>
            <TemperatureChart history={status.tempHistory} />

            <div className="temp-control-grid">
              <div className="temp-card temp-card-nozzle">
                <div className="temp-card-label" style={{ color: 'var(--thermal-nozzle)' }}>NOZZLE</div>
                <div className="temp-card-val">{status.temps.nozzle.current.toFixed(1)}°</div>
                <div className="printer-card-meta">Target: {status.temps.nozzle.target}°C</div>
                <div style={{ display: 'flex', gap: 3 }}>
                  <input className="input mono" value={nozzleInput} onChange={(e) => setNozzleInput(e.target.value)} />
                  <button className="chip-btn" onClick={() => run(() => printerApi.setTemperature('nozzle', Number(nozzleInput)))}>Set</button>
                </div>
              </div>
              <div className="temp-card temp-card-bed">
                <div className="temp-card-label" style={{ color: 'var(--thermal-bed)' }}>HOTBED</div>
                <div className="temp-card-val">{status.temps.bed.current.toFixed(1)}°</div>
                <div className="printer-card-meta">Target: {status.temps.bed.target}°C</div>
                <div style={{ display: 'flex', gap: 3 }}>
                  <input className="input mono" value={bedInput} onChange={(e) => setBedInput(e.target.value)} />
                  <button className="chip-btn" onClick={() => run(() => printerApi.setTemperature('bed', Number(bedInput)))}>Set</button>
                </div>
              </div>
              <div className="temp-card temp-card-chamber">
                <div className="temp-card-label" style={{ color: 'var(--thermal-chamber)' }}>CHAMBER</div>
                <div className="temp-card-val">{status.temps.chamber.current.toFixed(1)}°</div>
                <div className="printer-card-meta">Target: {status.temps.chamber.target}°C</div>
                <div style={{ display: 'flex', gap: 3 }}>
                  <input className="input mono" value={chamberInput} onChange={(e) => setChamberInput(e.target.value)} />
                  <button className="chip-btn" onClick={() => run(() => printerApi.setTemperature('chamber', Number(chamberInput)))}>Set</button>
                </div>
              </div>
            </div>

            <div className="chip-row">
              {(
                [
                  ['PLA', 200, 50, 0],
                  ['PETG', 245, 80, 35],
                  ['ABS', 260, 105, 55],
                  ['PA-CF', 285, 100, 60],
                  ['PC', 285, 115, 60],
                ] as [string, number, number, number][]
              ).map(([label, n, b, c]) => (
                <button
                  key={label}
                  className="chip-btn"
                  onClick={() => {
                    void run(async () => {
                      await printerApi.setTemperature('nozzle', n);
                      await printerApi.setTemperature('bed', b);
                      return printerApi.setTemperature('chamber', c);
                    }, `Preheat preset: ${label}`);
                  }}
                >
                  {label}
                </button>
              ))}
              <button
                className="chip-btn"
                style={{ color: '#93c5fd' }}
                onClick={() => {
                  void run(async () => {
                    await printerApi.setTemperature('nozzle', 0);
                    await printerApi.setTemperature('bed', 0);
                    return printerApi.setTemperature('chamber', 0);
                  }, 'Cooldown started');
                }}
              >
                Cooldown
              </button>
            </div>
          </section>

          <section className="panel-card">
            <div className="panel-card-header">
              <span className="panel-card-title">
                <Fan size={12} /> Chamber Environment &amp; Safety
              </span>
            </div>
            <div className="field-row">
              <span className="field-label">Model Cooling Fan</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="range"
                  className="range-slider"
                  min={0}
                  max={100}
                  value={status.fans.model}
                  onChange={(e) => run(() => printerApi.setFans({ model: Number(e.target.value) }))}
                />
                <span className="mono" style={{ width: 34, textAlign: 'right', fontSize: 11 }}>{status.fans.model}%</span>
              </div>
            </div>
            <div className="field-row">
              <span className="field-label">Chamber Circulation Fan</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="range"
                  className="range-slider"
                  min={0}
                  max={100}
                  value={status.fans.chamber}
                  onChange={(e) => run(() => printerApi.setFans({ chamber: Number(e.target.value) }))}
                />
                <span className="mono" style={{ width: 34, textAlign: 'right', fontSize: 11 }}>{status.fans.chamber}%</span>
              </div>
            </div>
            <div
              className="checkbox-row"
              onClick={() => run(() => printerApi.setFans({ airPurifier: !status.airPurifierOn }))}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <ShieldCheck size={13} /> HEPA / Carbon Air Purifier
              </span>
              <span className={`toggle ${status.airPurifierOn ? 'on' : ''}`} />
            </div>
            <div className="filament-tags">
              <span className={`mini-tag ${status.filamentRunout ? 'warn' : 'ok'}`}>
                Filament Sensor: {status.filamentRunout ? 'RUNOUT' : 'LOADED'}
              </span>
              <span className="mini-tag ok">Power-Loss Recovery: READY</span>
            </div>
          </section>

          <section className="panel-card">
            <div className="panel-card-header">
              <span className="panel-card-title">G-code Console</span>
              <div style={{ display: 'flex', gap: 3 }}>
                {['M105', 'M114', 'M503'].map((c) => (
                  <button
                    key={c}
                    className="chip-btn"
                    style={{ padding: '2px 6px', fontSize: 10 }}
                    onClick={() => run(() => printerApi.sendCommand(c).then((r) => r.status))}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>
            <div className="console-log">
              {status.console.slice(-40).map((line) => (
                <div key={line.id} className={`console-line ${line.direction}`}>
                  {line.direction === 'tx' ? '> ' : ''}{line.text}
                </div>
              ))}
            </div>
            <form
              style={{ display: 'flex', gap: 6 }}
              onSubmit={(e) => {
                e.preventDefault();
                if (!consoleCmd.trim()) return;
                const cmd = consoleCmd.trim();
                setConsoleCmd('');
                void run(() => printerApi.sendCommand(cmd).then((r) => r.status));
              }}
            >
              <input
                id="inp-console-cmd"
                className="input mono"
                value={consoleCmd}
                onChange={(e) => setConsoleCmd(e.target.value)}
                placeholder="Enter G-code (e.g. G28, M141 S55)..."
              />
              <button className="btn btn-secondary btn-sm" type="submit">Send</button>
            </form>
          </section>
        </div>

        {/* RIGHT COLUMN: Jog Pad + Extruder + CR-Touch Bed Mesh */}
        <div className="device-col">
          <section className="panel-card">
            <div className="panel-card-header">
              <span className="panel-card-title">XYZ Axis Control</span>
              <button className="chip-btn" onClick={() => run(printerApi.releaseSteppers)}>
                <Unlock size={11} style={{ verticalAlign: 'middle', marginRight: 3 }} />M84
              </button>
            </div>
            <div className="printer-card-meta" style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>X: {status.position.x.toFixed(1)}</span>
              <span>Y: {status.position.y.toFixed(1)}</span>
              <span>Z: {status.position.z.toFixed(1)}</span>
            </div>
            <div className="segmented">
              {[0.1, 1, 10, 50, 100].map((s) => (
                <button key={s} className={jogStep === s ? 'active' : ''} onClick={() => setJogStep(s)}>
                  {s}
                </button>
              ))}
            </div>
            <div className="jog-layout">
              <div className="jog-xy-grid">
                <div />
                <button className="jog-btn" onClick={() => run(() => printerApi.jog('Y', jogStep))} title="Y+"><ArrowUp size={15} /></button>
                <div />
                <button className="jog-btn" onClick={() => run(() => printerApi.jog('X', -jogStep))} title="X-"><ArrowLeft size={15} /></button>
                <button className="jog-btn home" onClick={() => run(() => printerApi.home('XY'))} title="Home XY"><Home size={14} /></button>
                <button className="jog-btn" onClick={() => run(() => printerApi.jog('X', jogStep))} title="X+"><ArrowRight size={15} /></button>
                <div />
                <button className="jog-btn" onClick={() => run(() => printerApi.jog('Y', -jogStep))} title="Y-"><ArrowDown size={15} /></button>
                <div />
              </div>
              <div className="jog-z-col">
                <button className="jog-btn" onClick={() => run(() => printerApi.jog('Z', jogStep))}>Z+</button>
                <button className="jog-btn home" onClick={() => run(() => printerApi.home('Z'))}>Home Z</button>
                <button className="jog-btn" onClick={() => run(() => printerApi.jog('Z', -jogStep))}>Z-</button>
              </div>
            </div>
            <button className="btn btn-secondary btn-sm" onClick={() => run(() => printerApi.home('ALL'))}>
              <Home size={13} /> Home All Axes (G28)
            </button>
          </section>

          <section className="panel-card">
            <div className="panel-card-header">
              <span className="panel-card-title">Sprite Extruder Feed / Retract</span>
              <span className="field-unit">{isCold ? 'COLD <170°C' : 'READY'}</span>
            </div>
            <div className="segmented">
              {[10, 25, 50, 100].map((len) => (
                <button key={len} className={extrudeLen === len ? 'active' : ''} onClick={() => setExtrudeLen(len)}>
                  {len}mm
                </button>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                className="btn btn-secondary btn-sm"
                style={{ flex: 1 }}
                disabled={isCold}
                onClick={() => run(() => printerApi.extrude(-extrudeLen), `Retracted ${extrudeLen}mm`)}
              >
                Retract
              </button>
              <button
                className="btn btn-primary btn-sm"
                style={{ flex: 1 }}
                disabled={isCold}
                onClick={() => run(() => printerApi.extrude(extrudeLen), `Extruded ${extrudeLen}mm`)}
              >
                Extrude
              </button>
            </div>
            {isCold && (
              <button
                className="chip-btn"
                style={{ width: '100%' }}
                onClick={() => run(() => printerApi.setTemperature('nozzle', 230), 'Heating nozzle to 230°C')}
              >
                Preheat Nozzle to 230°C for Loading
              </button>
            )}
          </section>

          <section className="panel-card">
            <div className="panel-card-header">
              <span className="panel-card-title">CR-Touch Platform Calibration</span>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                Δ {status.bedMesh.range.toFixed(3)} mm
              </span>
            </div>
            <div className="mesh-grid">
              {status.bedMesh.points.map((row, rIdx) =>
                row.map((val, cIdx) => {
                  const flatIdx = rIdx * 5 + cIdx;
                  const isProbing = status.bedMesh.probingIndex === flatIdx;
                  return (
                    <div
                      key={flatIdx}
                      className={`mesh-cell ${isProbing ? 'probing' : ''}`}
                      style={{ backgroundColor: meshColor(val) }}
                    >
                      {val >= 0 ? '+' : ''}{val.toFixed(2)}
                    </div>
                  );
                })
              )}
            </div>
            <div className="printer-card-meta" style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span>Min {status.bedMesh.min.toFixed(3)}</span>
              <span>Max +{status.bedMesh.max.toFixed(3)}</span>
            </div>
            <button
              id="btn-auto-level"
              className="btn btn-primary btn-sm"
              disabled={status.state === 'LEVELING' || status.state === 'PRINTING'}
              onClick={() => run(printerApi.autoLevel, 'CR-Touch 5×5 leveling started')}
            >
              {status.state === 'LEVELING' ? 'Probing 25 Points...' : 'Auto Level (CR-Touch 5×5)'}
            </button>
            <div style={{ display: 'flex', gap: 4 }}>
              {([1, 2, 3] as (1 | 2 | 3)[]).map((pt) => (
                <button
                  key={pt}
                  className={`chip-btn ${status.auxLevelingPoint === pt ? 'active' : ''}`}
                  style={{ flex: 1, borderColor: status.auxLevelingPoint === pt ? 'var(--accent)' : undefined }}
                  onClick={() => run(() => printerApi.auxLevel(pt))}
                >
                  Aux Pt {pt}
                </button>
              ))}
              {status.auxLevelingPoint && (
                <button className="icon-btn" onClick={() => run(() => printerApi.auxLevel(null))} title="Exit Aux">
                  <XCircle size={14} />
                </button>
              )}
            </div>
          </section>
        </div>
      </div>

      {showConnModal && (
        <ConnectionModal
          currentMode={status.mode}
          currentHost={status.host}
          currentPort={status.port}
          onClose={() => setShowConnModal(false)}
          onConnect={handleConnect}
        />
      )}
    </div>
  );
}

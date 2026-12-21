import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileCode2,
  Info,
  Pause,
  Play,
  Send,
  ShieldAlert,
} from 'lucide-react';
import { FEATURE_COLORS, PreviewViewport, type PreviewColorMode } from '../engine/PreviewViewport.ts';
import type { PreflightFix, SliceResult, ToolpathFeature } from '../types/slicer.ts';
import { downloadTextFile, formatDuration } from '../utils/format.ts';

interface PreviewStageProps {
  sliceResult: SliceResult | null;
  sending: boolean;
  onApplyPreflightFix: (fix: PreflightFix) => void;
  onSendAndPrint: (result: SliceResult) => void;
  onGoPrepare: () => void;
}

const FEATURE_LABELS: Record<ToolpathFeature, string> = {
  outer_wall: 'Outer Wall',
  inner_wall: 'Inner Wall',
  top_bottom: 'Top / Bottom',
  infill: 'Sparse Infill',
  support: 'Support',
  brim_skirt: 'Brim / Skirt',
  travel: 'Travel Moves',
};

export function PreviewStage({
  sliceResult,
  sending,
  onApplyPreflightFix,
  onSendAndPrint,
  onGoPrepare,
}: PreviewStageProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const vpRef = useRef<PreviewViewport | null>(null);

  const [colorMode, setColorMode] = useState<PreviewColorMode>('feature');
  const [visibleFeatures, setVisibleFeatures] = useState<Record<ToolpathFeature, boolean>>({
    outer_wall: true,
    inner_wall: true,
    top_bottom: true,
    infill: true,
    support: true,
    brim_skirt: true,
    travel: false,
  });

  const [activeLayer, setActiveLayer] = useState(0);
  const [stepRatio, setStepRatio] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [playSpeed, setPlaySpeed] = useState(1);
  const [showGcodeModal, setShowGcodeModal] = useState(false);

  const layerCount = sliceResult?.layers.length ?? 0;

  useEffect(() => {
    if (!hostRef.current) return;
    const vp = new PreviewViewport(hostRef.current);
    vpRef.current = vp;
    return () => {
      vp.dispose();
      vpRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!sliceResult) return;
    vpRef.current?.loadLayers(sliceResult.layers);
    setActiveLayer(Math.max(0, sliceResult.layers.length - 1));
    setStepRatio(1);
    setPlaying(false);
  }, [sliceResult]);

  useEffect(() => {
    vpRef.current?.setColorMode(colorMode);
  }, [colorMode]);

  useEffect(() => {
    vpRef.current?.setFeatureVisibility(visibleFeatures);
  }, [visibleFeatures]);

  useEffect(() => {
    if (!sliceResult) return;
    vpRef.current?.setLayerRange(activeLayer, stepRatio);
  }, [activeLayer, stepRatio, sliceResult]);

  useEffect(() => {
    if (!playing || !sliceResult) return;
    const id = window.setInterval(() => {
      setStepRatio((prev) => {
        const next = prev + 0.04 * playSpeed;
        if (next >= 1) {
          setActiveLayer((l) => (l + 1 < layerCount ? l + 1 : 0));
          return 0;
        }
        return next;
      });
    }, 60);
    return () => clearInterval(id);
  }, [playing, playSpeed, layerCount, sliceResult]);

  if (!sliceResult) {
    return (
      <div className="stage-container" style={{ alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 14 }}>
        <div style={{ color: 'var(--text-secondary)', fontSize: 15, fontWeight: 600 }}>
          No sliced toolpaths yet
        </div>
        <div style={{ color: 'var(--text-muted)', fontSize: 12.5 }}>
          Slice a model in Prepare or open an existing .gcode file to inspect Sermoon M500 toolpaths.
        </div>
        <button className="btn btn-primary" onClick={onGoPrepare}>Return to Prepare</button>
      </div>
    );
  }

  const { stats } = sliceResult;
  const currentZ = sliceResult.layers[activeLayer]?.z ?? 0;

  return (
    <div className="stage-container">
      {/* Left Preview Analysis Sidebar */}
      <aside className="sidebar" aria-label="Slice Summary and Preflight Advisor">
        <div className="sidebar-scroll">
          <section className="panel-card">
            <div className="panel-card-header">
              <span className="panel-card-title">Slicing Summary</span>
              <span className="mini-tag ok">{stats.filamentId}</span>
            </div>
            <div className="stats-grid">
              <div className="stat-box">
                <div className="stat-label">Est. Time</div>
                <div className="stat-val">{formatDuration(stats.printTimeSeconds)}</div>
              </div>
              <div className="stat-box">
                <div className="stat-label">Layers</div>
                <div className="stat-val">{stats.layerCount}</div>
              </div>
              <div className="stat-box">
                <div className="stat-label">Filament</div>
                <div className="stat-val">{stats.filamentWeightG.toFixed(1)} g</div>
              </div>
              <div className="stat-box">
                <div className="stat-label">Est. Cost</div>
                <div className="stat-val">${stats.filamentCost.toFixed(2)}</div>
              </div>
            </div>
            <div className="printer-card-meta">
              Length: {(stats.filamentLengthMm / 1000).toFixed(2)} m · 1kg: {stats.spoolPercent1kg}% · 2.5kg: {stats.spoolPercent2500g}%
            </div>
            <div className="printer-card-meta">
              Peak Flow: {stats.peakFlowMm3s} mm³/s · Max Speed: {stats.maxSpeedMmS} mm/s
            </div>
          </section>

          <section className="panel-card">
            <div className="panel-card-header">
              <span className="panel-card-title">Color Scheme</span>
            </div>
            <div className="segmented">
              <button className={colorMode === 'feature' ? 'active' : ''} onClick={() => setColorMode('feature')}>Line Type</button>
              <button className={colorMode === 'speed' ? 'active' : ''} onClick={() => setColorMode('speed')}>Speed</button>
              <button className={colorMode === 'flow' ? 'active' : ''} onClick={() => setColorMode('flow')}>Flow</button>
            </div>
            <div>
              {(Object.keys(FEATURE_LABELS) as ToolpathFeature[]).map((feat) => (
                <label key={feat} className="legend-item" style={{ cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={visibleFeatures[feat]}
                    onChange={(e) => setVisibleFeatures((prev) => ({ ...prev, [feat]: e.target.checked }))}
                  />
                  <span className="legend-swatch" style={{ backgroundColor: FEATURE_COLORS[feat] }} />
                  <span>{FEATURE_LABELS[feat]}</span>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                    {formatDuration(stats.timeByFeature[feat])}
                  </span>
                </label>
              ))}
            </div>
          </section>

          <section className="panel-card">
            <div className="panel-card-header">
              <span className="panel-card-title">M500 Thermal Plan</span>
            </div>
            <div className="filament-tags">
              <span className="mini-tag">Nozzle {stats.nozzleTemp}°C</span>
              <span className="mini-tag">Bed {stats.bedTemp}°C</span>
              <span className="mini-tag">Chamber {stats.chamberTemp}°C</span>
              <span className="mini-tag">Ø {stats.nozzleDiameter.toFixed(1)}mm</span>
            </div>
          </section>

          <section className="panel-card">
            <div className="panel-card-header">
              <span className="panel-card-title">Preflight Advisor</span>
              <span className="field-unit">{stats.warnings.length} notes</span>
            </div>
            {stats.warnings.length === 0 ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, color: 'var(--accent)' }}>
                <CheckCircle2 size={14} /> Optimal Sermoon M500 parameters.
              </div>
            ) : (
              stats.warnings.map((w) => (
                <div key={w.id} className={`warning-card ${w.severity}`}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                    {w.severity === 'critical' ? (
                      <ShieldAlert size={13} color="#ef4444" />
                    ) : w.severity === 'warning' ? (
                      <AlertTriangle size={13} color="#f59e0b" />
                    ) : (
                      <Info size={13} color="#38bdf8" />
                    )}
                    {w.title}
                  </div>
                  <div style={{ color: 'var(--text-secondary)', fontSize: 11 }}>{w.message}</div>
                  {w.fix && (
                    <button
                      className="btn btn-secondary btn-sm"
                      style={{ alignSelf: 'flex-start', marginTop: 2 }}
                      onClick={() => onApplyPreflightFix(w.fix!)}
                    >
                      {w.fix.label} &amp; Re-slice
                    </button>
                  )}
                </div>
              ))
            )}
          </section>
        </div>
      </aside>

      {/* Main 3D Toolpath Viewport */}
      <main className="viewport-wrap" id="preview-viewport">
        <div className="viewport-canvas-host" ref={hostRef} />

        <div className="viewport-hint">
          Layer {activeLayer + 1} / {layerCount} · Z {currentZ.toFixed(2)} mm
        </div>

        {/* Vertical Layer Scrubber */}
        <div className="layer-slider-rail" aria-label="Layer Inspector">
          <button
            className="icon-btn"
            onClick={() => setActiveLayer((l) => Math.min(layerCount - 1, l + 1))}
            title="Next Layer"
          >
            <ChevronUp size={16} />
          </button>
          <input
            id="preview-layer-slider"
            type="range"
            className="vertical-range"
            min={0}
            max={Math.max(0, layerCount - 1)}
            value={activeLayer}
            onChange={(e) => {
              setActiveLayer(Number(e.target.value));
              setStepRatio(1);
            }}
          />
          <button
            className="icon-btn"
            onClick={() => setActiveLayer((l) => Math.max(0, l - 1))}
            title="Previous Layer"
          >
            <ChevronDown size={16} />
          </button>
          <span className="mono" style={{ fontSize: 10, color: 'var(--text-secondary)' }}>
            {activeLayer + 1}
          </span>
        </div>

        {/* Bottom Horizontal Step Playback */}
        <div className="playback-bar">
          <button
            id="btn-preview-play"
            className="icon-btn"
            onClick={() => setPlaying(!playing)}
            title={playing ? 'Pause Nozzle Simulation' : 'Play Nozzle Simulation'}
          >
            {playing ? <Pause size={15} /> : <Play size={15} />}
          </button>
          <input
            type="range"
            className="range-slider"
            min={0}
            max={1}
            step={0.01}
            value={stepRatio}
            onChange={(e) => setStepRatio(parseFloat(e.target.value))}
            style={{ width: 150 }}
          />
          <button
            className="chip-btn"
            onClick={() => setPlaySpeed((s) => (s === 1 ? 3 : s === 3 ? 8 : 1))}
          >
            {playSpeed}×
          </button>
          <button className="chip-btn" onClick={() => vpRef.current?.fitToToolpaths()}>Fit</button>
        </div>

        {/* Bottom-Right Export & Send Dock */}
        <div className="action-dock">
          <button id="btn-inspect-gcode" className="btn btn-secondary btn-sm" onClick={() => setShowGcodeModal(true)}>
            <FileCode2 size={14} /> G-code
          </button>
          <button
            id="btn-export-gcode"
            className="btn btn-secondary btn-sm"
            onClick={() => downloadTextFile(sliceResult.jobName, sliceResult.gcode)}
          >
            <Download size={14} /> Export .gcode
          </button>
          <button
            id="btn-send-print"
            className="btn btn-primary"
            disabled={sending}
            onClick={() => onSendAndPrint(sliceResult)}
          >
            <Send size={14} /> {sending ? 'Uploading...' : 'Send to M500 & Print'}
          </button>
        </div>
      </main>

      {/* G-code Inspector Modal */}
      {showGcodeModal && (
        <div className="modal-backdrop" onClick={() => setShowGcodeModal(false)}>
          <div className="modal-card wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>G-code Inspector — {sliceResult.jobName} ({stats.lineCount.toLocaleString()} lines)</h2>
              <button className="btn btn-secondary btn-sm" onClick={() => setShowGcodeModal(false)}>Close</button>
            </div>
            <div className="modal-body">
              <pre className="gcode-viewer">
                {sliceResult.gcode.split('\n').slice(0, 600).join('\n')}
                {stats.lineCount > 600 ? `\n\n... (${stats.lineCount - 600} more lines; click Export .gcode to download full file)` : ''}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

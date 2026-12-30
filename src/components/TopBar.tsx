import { useState, useRef, useEffect } from 'react';
import {
  Box,
  ChevronDown,
  Cpu,
  Eye,
  FileCode2,
  FolderOpen,
  OctagonX,
  Plug,
  Save,
  Sliders,
  Trash2,
  Upload,
} from 'lucide-react';
import type { PrinterStatus } from '../types/printer.ts';
import type { SampleModelId } from '../geometry/sampleModels.ts';
import { SAMPLE_MODELS } from '../geometry/sampleModels.ts';

export type AppStage = 'prepare' | 'preview' | 'device';

interface TopBarProps {
  stage: AppStage;
  onStageChange: (stage: AppStage) => void;
  hasSliceResult: boolean;
  layerCount: number;
  printerStatus: PrinterStatus | null;
  onImportModel: () => void;
  onImportGcode: () => void;
  onLoadSample: (id: SampleModelId) => void;
  onExportProject: () => void;
  onClearPlate: () => void;
  onOpenSpecs: () => void;
  onOpenConnection: () => void;
  onEstop: () => void;
}

export function TopBar({
  stage,
  onStageChange,
  hasSliceResult,
  layerCount,
  printerStatus,
  onImportModel,
  onImportGcode,
  onLoadSample,
  onExportProject,
  onClearPlate,
  onOpenSpecs,
  onOpenConnection,
  onEstop,
}: TopBarProps) {
  const [openMenu, setOpenMenu] = useState<'file' | 'cal' | null>(null);
  const groupRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (groupRef.current && !groupRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const isEstop = printerStatus?.state === 'ESTOP';
  const dotClass = !printerStatus?.connected
    ? 'live-dot err'
    : printerStatus.state === 'ESTOP' || printerStatus.state === 'ERROR'
      ? 'live-dot err'
      : printerStatus.state === 'HEATING' || printerStatus.state === 'LEVELING'
        ? 'live-dot warn'
        : 'live-dot';

  const connLabel = !printerStatus
    ? 'Connecting...'
    : printerStatus.mode === 'simulator'
      ? 'Virtual M500'
      : printerStatus.host;

  return (
    <header className="topbar" id="app-topbar">
      <div className="topbar-left" ref={groupRef}>
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <Box size={16} strokeWidth={2.4} />
          </div>
          <div>
            <h1 className="brand-title">Creality Print M500</h1>
            <div className="brand-sub">510×510×610 mm · 0.6mm</div>
          </div>
        </div>

        <div className="menu-group">
          <div className="menu-anchor">
            <button
              id="menu-file-btn"
              className={`menu-btn ${openMenu === 'file' ? 'active' : ''}`}
              onClick={() => setOpenMenu(openMenu === 'file' ? null : 'file')}
            >
              File <ChevronDown size={13} />
            </button>
            {openMenu === 'file' && (
              <div className="dropdown-menu" role="menu">
                <button
                  id="menu-import-model"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onImportModel();
                  }}
                >
                  <span className="dropdown-item-left">
                    <Upload size={14} /> Import 3D Model
                  </span>
                  <span className="dropdown-meta">STL/OBJ/3MF</span>
                </button>
                <button
                  id="menu-import-gcode"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onImportGcode();
                  }}
                >
                  <span className="dropdown-item-left">
                    <FileCode2 size={14} /> Open G-code Preview
                  </span>
                  <span className="dropdown-meta">.gcode</span>
                </button>
                <div className="dropdown-sep" />
                {SAMPLE_MODELS.map((s) => (
                  <button
                    key={s.id}
                    id={`menu-sample-${s.id}`}
                    className="dropdown-item"
                    onClick={() => {
                      setOpenMenu(null);
                      onLoadSample(s.id);
                    }}
                  >
                    <span className="dropdown-item-left">
                      <FolderOpen size={13} /> {s.name}
                    </span>
                  </button>
                ))}
                <div className="dropdown-sep" />
                <button
                  id="menu-export-project"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onExportProject();
                  }}
                >
                  <span className="dropdown-item-left">
                    <Save size={14} /> Export Project JSON
                  </span>
                </button>
                <button
                  id="menu-clear-plate"
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onClearPlate();
                  }}
                >
                  <span className="dropdown-item-left" style={{ color: '#fca5a5' }}>
                    <Trash2 size={14} /> Clear Build Plate
                  </span>
                </button>
              </div>
            )}
          </div>

          <div className="menu-anchor">
            <button
              id="menu-cal-btn"
              className={`menu-btn ${openMenu === 'cal' ? 'active' : ''}`}
              onClick={() => setOpenMenu(openMenu === 'cal' ? null : 'cal')}
            >
              Calibration <ChevronDown size={13} />
            </button>
            {openMenu === 'cal' && (
              <div className="dropdown-menu" role="menu">
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onLoadSample('calibration_cube');
                    onStageChange('prepare');
                  }}
                >
                  <span>Load 40mm Calibration Cube</span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onLoadSample('bed_level_test');
                    onStageChange('prepare');
                  }}
                >
                  <span>Load 460mm 5-Point Bed Test</span>
                </button>
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onLoadSample('overhang_arch');
                    onStageChange('prepare');
                  }}
                >
                  <span>Load Overhang Stress Arch</span>
                </button>
                <div className="dropdown-sep" />
                <button
                  className="dropdown-item"
                  onClick={() => {
                    setOpenMenu(null);
                    onStageChange('device');
                  }}
                >
                  <span>CR-Touch Auto Bed Leveling</span>
                  <span className="dropdown-meta">Device</span>
                </button>
              </div>
            )}
          </div>

          <button id="menu-specs-btn" className="menu-btn" onClick={onOpenSpecs}>
            M500 Specs
          </button>
        </div>
      </div>

      <nav className="stage-nav" aria-label="Workflow Stages">
        <button
          id="tab-prepare"
          className={`stage-tab ${stage === 'prepare' ? 'active' : ''}`}
          onClick={() => onStageChange('prepare')}
        >
          <Sliders size={14} /> Prepare
        </button>
        <button
          id="tab-preview"
          className={`stage-tab ${stage === 'preview' ? 'active' : ''}`}
          onClick={() => onStageChange('preview')}
        >
          <Eye size={14} /> Preview
          {hasSliceResult && <span className="stage-badge">{layerCount}L</span>}
        </button>
        <button
          id="tab-device"
          className={`stage-tab ${stage === 'device' ? 'active' : ''}`}
          onClick={() => onStageChange('device')}
        >
          <Cpu size={14} /> Device
          <span className={dotClass} title={printerStatus?.statusMessage || 'Printer status'} />
          {printerStatus?.state === 'PRINTING' && (
            <span className="stage-badge">{Math.round(printerStatus.job.progress)}%</span>
          )}
        </button>
      </nav>

      <div className="topbar-right">
        <button
          id="topbar-conn-btn"
          className="conn-pill"
          onClick={onOpenConnection}
          title={printerStatus?.statusMessage || 'Configure Sermoon M500 LAN Connection'}
        >
          <span className={dotClass} />
          <Plug size={12} />
          <span className="conn-pill-text">{connLabel}</span>
        </button>
        {printerStatus && (
          <div className="temp-pills" aria-label="Live Sermoon M500 Temperatures">
            <span className="temp-pill-item" title="Nozzle Temperature">
              <span className="temp-dot-nozzle" />
              {printerStatus.temps.nozzle.current.toFixed(0)}°
            </span>
            <span className="temp-pill-item" title="Hotbed Temperature">
              <span className="temp-dot-bed" />
              {printerStatus.temps.bed.current.toFixed(0)}°
            </span>
            <span className="temp-pill-item" title="Active Chamber Temperature">
              <span className="temp-dot-chamber" />
              {printerStatus.temps.chamber.current.toFixed(0)}°
            </span>
          </div>
        )}
        <button
          id="topbar-estop-btn"
          className={`estop-btn ${isEstop ? 'active' : ''}`}
          onClick={onEstop}
          title="Emergency Stop (M112)"
        >
          <OctagonX size={13} />
          {isEstop ? 'HALTED' : 'E-STOP'}
        </button>
      </div>
    </header>
  );
}

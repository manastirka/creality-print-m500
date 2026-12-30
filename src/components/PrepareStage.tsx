import { useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  Copy,
  FlipHorizontal,
  Grid2x2,
  LayoutGrid,
  Maximize2,
  MousePointer2,
  Move,
  Redo2,
  Rotate3D,
  Ruler,
  Scissors,
  Trash2,
  TriangleAlert,
  Undo2,
  Upload,
} from 'lucide-react';
import { PrepareViewport, type DisplayMode, type PrepareToolMode, type ViewPreset } from '../engine/PrepareViewport.ts';
import { M500_SPECS } from '../config/m500Profile.ts';
import type { ModelTransform, PrinterBounds } from '../types/slicer.ts';
import type * as THREE from 'three';

export interface ActiveModelInfo {
  id: string;
  name: string;
  transform: ModelTransform;
  bounds: PrinterBounds;
}

interface PrepareStageProps {
  models: {
    id: string;
    geometry: THREE.BufferGeometry;
    transform: ModelTransform;
    color: string;
    visible: boolean;
    locked: boolean;
    inBounds: boolean;
  }[];
  selectedId: string | null;
  selectedModel: ActiveModelInfo | null;
  showOverhangs: boolean;
  overhangAngle: number;
  canUndo: boolean;
  canRedo: boolean;
  slicing: boolean;
  sliceProgress: number;
  sliceStageText: string;
  onSelect: (id: string | null) => void;
  onTransformChange: (id: string, next: ModelTransform, recordHistory?: boolean) => void;
  onLayFlatFace: (id: string, worldNormal: THREE.Vector3) => void;
  onImport: () => void;
  onDropFile?: (file: File) => void;
  onMirror: (axis: 'x' | 'y' | 'z') => void;
  onClone: () => void;
  onBatchClone: (count: number) => void;
  onAutoArrange: () => void;
  onPlanarCut: (cutHeightMm: number) => void;
  onDropToBed: () => void;
  onToggleOverhangs: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onDelete: () => void;
  onSlice: () => void;
}

export function PrepareStage({
  models,
  selectedId,
  selectedModel,
  showOverhangs,
  overhangAngle,
  canUndo,
  canRedo,
  slicing,
  sliceProgress,
  sliceStageText,
  onSelect,
  onTransformChange,
  onLayFlatFace,
  onImport,
  onDropFile,
  onMirror,
  onClone,
  onBatchClone,
  onAutoArrange,
  onPlanarCut,
  onDropToBed,
  onToggleOverhangs,
  onUndo,
  onRedo,
  onDelete,
  onSlice,
}: PrepareStageProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const vpRef = useRef<PrepareViewport | null>(null);

  const [tool, setTool] = useState<PrepareToolMode>('select');
  const [displayMode, setDisplayMode] = useState<DisplayMode>('solid');
  const [cageVisible, setCageVisible] = useState(true);
  const [measureMm, setMeasureMm] = useState<number | null>(null);
  const [cutHeightMm, setCutHeightMm] = useState(20);
  const [batchCount, setBatchCount] = useState(4);
  const [showBatchPop, setShowBatchPop] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const callbacksRef = useRef({ onSelect, onTransformChange, onLayFlatFace });
  callbacksRef.current = { onSelect, onTransformChange, onLayFlatFace };

  useEffect(() => {
    if (!hostRef.current) return;
    const vp = new PrepareViewport(hostRef.current, {
      onSelect: (id) => callbacksRef.current.onSelect(id),
      onTransformChange: (id, next) => callbacksRef.current.onTransformChange(id, next, false),
      onLayFlatFace: (id, normal) => {
        callbacksRef.current.onLayFlatFace(id, normal);
        setTool('select');
      },
      onMeasureUpdate: (d) => setMeasureMm(d),
    });
    vpRef.current = vp;
    return () => {
      vp.dispose();
      vpRef.current = null;
    };
  }, []);

  useEffect(() => {
    vpRef.current?.syncModels(models, selectedId, showOverhangs, overhangAngle);
  }, [models, selectedId, showOverhangs, overhangAngle]);

  useEffect(() => {
    vpRef.current?.setToolMode(tool);
    if (tool === 'cut') {
      vpRef.current?.setCutPlaneHeight(cutHeightMm);
    } else {
      vpRef.current?.setCutPlaneHeight(null);
    }
  }, [tool, cutHeightMm]);

  useEffect(() => {
    if (selectedModel && tool === 'cut') {
      setCutHeightMm(Number((selectedModel.bounds.sizeZ * 0.5).toFixed(1)));
    }
  }, [selectedId, tool, selectedModel]);

  useEffect(() => {
    vpRef.current?.setDisplayMode(displayMode);
  }, [displayMode]);

  useEffect(() => {
    vpRef.current?.setCageVisible(cageVisible);
  }, [cageVisible]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) onRedo();
        else onUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        onRedo();
        return;
      }
      if (e.key === 'g' || e.key === 'G') setTool('translate');
      else if (e.key === 'r' || e.key === 'R') setTool('rotate');
      else if (e.key === 's' || e.key === 'S') setTool('scale');
      else if (e.key === 'f' || e.key === 'F') vpRef.current?.setViewPreset('fit');
      else if (e.key === 'Escape') setTool('select');
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) onDelete();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId, onDelete, onUndo, onRedo]);

  const setView = (preset: ViewPreset) => vpRef.current?.setViewPreset(preset);

  const patchNum = (field: keyof ModelTransform, val: string) => {
    if (!selectedModel) return;
    const p = parseFloat(val);
    if (!Number.isFinite(p)) return;
    onTransformChange(selectedModel.id, { ...selectedModel.transform, [field]: p }, true);
  };

  return (
    <main
      className="viewport-wrap"
      id="prepare-viewport"
      onDragOver={(e) => {
        e.preventDefault();
        if (!isDraggingFile) setIsDraggingFile(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingFile(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDraggingFile(false);
        const file = e.dataTransfer.files?.[0];
        if (file && onDropFile) onDropFile(file);
      }}
    >
      <div className="viewport-canvas-host" ref={hostRef} />
      {isDraggingFile && (
        <div className="dropzone-overlay">
          <div className="dropzone-card">
            <Upload size={26} />
            <strong>Drop 3D Model or G-code onto Sermoon M500 Plate</strong>
            <span>Supports .STL, .OBJ, .3MF, and .GCODE files</span>
          </div>
        </div>
      )}

      {/* Floating Manipulation Toolbar */}
      <div className="float-toolbar" role="toolbar" aria-label="Model Manipulation Tools">
        <button id="tool-import" className="tool-btn" onClick={onImport} title="Import STL / OBJ / 3MF">
          <Upload size={14} /> Import
        </button>
        <div className="tool-sep" />
        <button
          id="tool-select"
          className={`tool-btn ${tool === 'select' ? 'active' : ''}`}
          onClick={() => setTool('select')}
          title="Select (Esc)"
        >
          <MousePointer2 size={14} />
        </button>
        <button
          id="tool-move"
          className={`tool-btn ${tool === 'translate' ? 'active' : ''}`}
          onClick={() => setTool('translate')}
          title="Move (G)"
        >
          <Move size={14} />
        </button>
        <button
          id="tool-rotate"
          className={`tool-btn ${tool === 'rotate' ? 'active' : ''}`}
          onClick={() => setTool('rotate')}
          title="Rotate (R)"
        >
          <Rotate3D size={14} />
        </button>
        <button
          id="tool-scale"
          className={`tool-btn ${tool === 'scale' ? 'active' : ''}`}
          onClick={() => setTool('scale')}
          title="Scale (S)"
        >
          <Maximize2 size={14} />
        </button>
        <button
          id="tool-lay-flat"
          className={`tool-btn ${tool === 'lay_flat' ? 'active' : ''}`}
          onClick={() => setTool('lay_flat')}
          title="Lay Flat on Clicked Face"
        >
          <ArrowDownToLine size={14} />
        </button>
        <div className="tool-sep" />
        <button id="tool-mirror" className="tool-btn" onClick={() => onMirror('x')} title="Mirror X" disabled={!selectedModel}>
          <FlipHorizontal size={14} />
        </button>
        <button id="tool-clone" className="tool-btn" onClick={onClone} title="Duplicate Selected" disabled={!selectedModel}>
          <Copy size={14} />
        </button>
        <button
          id="tool-batch"
          className={`tool-btn ${showBatchPop ? 'active' : ''}`}
          onClick={() => setShowBatchPop(!showBatchPop)}
          title="Batch Array Fill on 510×510 Bed"
          disabled={!selectedModel}
        >
          <Grid2x2 size={14} />
        </button>
        <button id="tool-arrange" className="tool-btn" onClick={onAutoArrange} title="Auto-Arrange on 510×510 Plate">
          <LayoutGrid size={14} /> Arrange
        </button>
        <button
          id="tool-cut"
          className={`tool-btn ${tool === 'cut' ? 'active' : ''}`}
          onClick={() => setTool(tool === 'cut' ? 'select' : 'cut')}
          title="Planar Z Cut"
          disabled={!selectedModel}
        >
          <Scissors size={14} />
        </button>
        <button
          id="tool-measure"
          className={`tool-btn ${tool === 'measure' ? 'active' : ''}`}
          onClick={() => setTool(tool === 'measure' ? 'select' : 'measure')}
          title="2-Point Distance Measure"
        >
          <Ruler size={14} />
        </button>
        <button
          id="tool-overhangs"
          className={`tool-btn ${showOverhangs ? 'active' : ''}`}
          onClick={onToggleOverhangs}
          title={`Toggle Overhang Inspector (>${overhangAngle}°)`}
        >
          <TriangleAlert size={14} />
        </button>
        <div className="tool-sep" />
        <button id="tool-undo" className="tool-btn" onClick={onUndo} disabled={!canUndo} title="Undo">
          <Undo2 size={14} />
        </button>
        <button id="tool-redo" className="tool-btn" onClick={onRedo} disabled={!canRedo} title="Redo">
          <Redo2 size={14} />
        </button>
        <button id="tool-delete" className="tool-btn" onClick={onDelete} disabled={!selectedModel} title="Delete (Del)">
          <Trash2 size={14} />
        </button>
      </div>

      {/* Contextual Transform Popover */}
      {selectedModel && (tool === 'translate' || tool === 'rotate' || tool === 'scale') && (
        <div className="transform-popover">
          <div className="panel-card-header">
            <span className="panel-card-title">
              {tool === 'translate' ? 'Move Position (mm)' : tool === 'rotate' ? 'Rotation (deg)' : 'Scale Factor'}
            </span>
            {tool === 'translate' && (
              <button className="chip-btn" onClick={onDropToBed}>Drop Z=0</button>
            )}
          </div>
          {tool === 'translate' && (
            <>
              <div className="field-row">
                <label className="field-label">X (0–510)</label>
                <input className="input mono" type="number" value={selectedModel.transform.x} onChange={(e) => patchNum('x', e.target.value)} />
              </div>
              <div className="field-row">
                <label className="field-label">Y (0–510)</label>
                <input className="input mono" type="number" value={selectedModel.transform.y} onChange={(e) => patchNum('y', e.target.value)} />
              </div>
              <div className="field-row">
                <label className="field-label">Z (0–610)</label>
                <input className="input mono" type="number" value={selectedModel.transform.z} onChange={(e) => patchNum('z', e.target.value)} />
              </div>
            </>
          )}
          {tool === 'rotate' && (
            <>
              <div className="field-row">
                <label className="field-label">Rot X</label>
                <input className="input mono" type="number" step={15} value={selectedModel.transform.rotX} onChange={(e) => patchNum('rotX', e.target.value)} />
              </div>
              <div className="field-row">
                <label className="field-label">Rot Y</label>
                <input className="input mono" type="number" step={15} value={selectedModel.transform.rotY} onChange={(e) => patchNum('rotY', e.target.value)} />
              </div>
              <div className="field-row">
                <label className="field-label">Rot Z</label>
                <input className="input mono" type="number" step={15} value={selectedModel.transform.rotZ} onChange={(e) => patchNum('rotZ', e.target.value)} />
              </div>
            </>
          )}
          {tool === 'scale' && (
            <>
              <div className="field-row">
                <label className="field-label">Uniform %</label>
                <input
                  className="input mono"
                  type="number"
                  step={10}
                  min={10}
                  max={500}
                  value={Math.round(selectedModel.transform.scaleX * 100)}
                  onChange={(e) => {
                    const f = Math.max(0.1, Number(e.target.value) / 100);
                    onTransformChange(selectedModel.id, { ...selectedModel.transform, scaleX: f, scaleY: f, scaleZ: f }, true);
                  }}
                />
              </div>
              <div className="printer-card-meta">
                Size: {selectedModel.bounds.sizeX.toFixed(1)} × {selectedModel.bounds.sizeY.toFixed(1)} × {selectedModel.bounds.sizeZ.toFixed(1)} mm
              </div>
            </>
          )}
        </div>
      )}

      {/* Planar Cut Popover */}
      {selectedModel && tool === 'cut' && (
        <div className="transform-popover">
          <div className="panel-card-header">
            <span className="panel-card-title">Planar Z Cut</span>
            <span className="mono" style={{ fontSize: 11 }}>{cutHeightMm.toFixed(1)} mm</span>
          </div>
          <input
            type="range"
            className="range-slider"
            min={1}
            max={Math.max(2, selectedModel.bounds.sizeZ - 1)}
            step={0.5}
            value={cutHeightMm}
            onChange={(e) => setCutHeightMm(parseFloat(e.target.value))}
          />
          <button
            id="btn-apply-cut"
            className="btn btn-primary btn-sm"
            onClick={() => {
              onPlanarCut(cutHeightMm);
              setTool('select');
            }}
          >
            Perform Split &amp; Cap Halves
          </button>
        </div>
      )}

      {/* Batch Array Clone Popover */}
      {selectedModel && showBatchPop && (
        <div className="transform-popover" style={{ left: 'auto', right: 14, top: 88 }}>
          <div className="panel-card-header">
            <span className="panel-card-title">Batch Production Array</span>
          </div>
          <div className="field-row">
            <label className="field-label">Total Copies</label>
            <input
              id="inp-batch-count"
              className="input mono"
              type="number"
              min={2}
              max={16}
              value={batchCount}
              onChange={(e) => setBatchCount(Math.max(2, Math.min(16, Number(e.target.value) || 2)))}
            />
          </div>
          <button
            id="btn-run-batch"
            className="btn btn-primary btn-sm"
            onClick={() => {
              onBatchClone(batchCount);
              setShowBatchPop(false);
            }}
          >
            Clone &amp; Auto-Arrange
          </button>
        </div>
      )}

      {/* Viewport Hint */}
      <div className="viewport-hint">
        {M500_SPECS.buildVolume.x}×{M500_SPECS.buildVolume.y}×{M500_SPECS.buildVolume.z} mm · {models.length} object{models.length === 1 ? '' : 's'}
      </div>

      {/* Interactive Mode Banners */}
      {tool === 'lay_flat' && (
        <div className="viewport-mode-banner">Click any face on a model to align it flush onto the build plate</div>
      )}
      {tool === 'measure' && (
        <div className="viewport-mode-banner">
          {measureMm !== null ? `Measured Distance: ${measureMm.toFixed(2)} mm` : 'Click two points on models to measure distance'}
        </div>
      )}

      {/* Camera & Display Mode HUD */}
      <div className="view-hud">
        <button onClick={() => setView('iso')}>ISO</button>
        <button onClick={() => setView('top')}>Top</button>
        <button onClick={() => setView('front')}>Front</button>
        <button onClick={() => setView('right')}>Right</button>
        <button onClick={() => setView('fit')}>Fit</button>
        <div className="tool-sep" style={{ height: 14 }} />
        <button className={displayMode === 'solid' ? 'active' : ''} onClick={() => setDisplayMode('solid')}>Solid</button>
        <button className={displayMode === 'wireframe' ? 'active' : ''} onClick={() => setDisplayMode('wireframe')}>Wire</button>
        <button className={displayMode === 'xray' ? 'active' : ''} onClick={() => setDisplayMode('xray')}>X-Ray</button>
        <button className={cageVisible ? 'active' : ''} onClick={() => setCageVisible(!cageVisible)}>Cage</button>
      </div>

      {/* Bottom-Right Slice Dock */}
      <div className="action-dock">
        {slicing ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 210 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
              <span>{sliceStageText}</span>
              <span className="mono">{sliceProgress}%</span>
            </div>
            <div className="progress-bar-track">
              <div className="progress-bar-fill" style={{ width: `${sliceProgress}%` }} />
            </div>
          </div>
        ) : (
          <button
            id="btn-slice-plate"
            className="btn btn-primary"
            style={{ padding: '0 22px', fontSize: 13 }}
            onClick={onSlice}
            disabled={models.length === 0}
          >
            Slice Plate
          </button>
        )}
      </div>
    </main>
  );
}

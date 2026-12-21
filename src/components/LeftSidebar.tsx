import {
  AlertTriangle,
  ArrowDownToLine,
  Copy,
  Eye,
  EyeOff,
  Flame,
  Layers,
  Lock,
  ShieldCheck,
  Trash2,
  Unlock,
  Wind,
} from 'lucide-react';
import { useState } from 'react';
import { FILAMENT_LIST, FILAMENT_PRESETS, M500_SPECS, PROCESS_PRESETS } from '../config/m500Profile.ts';
import type {
  FilamentId,
  InfillPattern,
  NozzleDiameter,
  PrinterBounds,
  SliceSettings,
} from '../types/slicer.ts';

export interface PlateObjectSummary {
  id: string;
  name: string;
  triangleCount: number;
  visible: boolean;
  locked: boolean;
  bounds: PrinterBounds;
}

type CategoryTab = 'quality' | 'strength' | 'speed' | 'support' | 'chamber';

interface LeftSidebarProps {
  settings: SliceSettings;
  onUpdateSettings: (patch: Partial<SliceSettings>) => void;
  onSelectFilament: (id: FilamentId) => void;
  onApplyPreset: (presetId: string) => void;
  objects: PlateObjectSummary[];
  selectedId: string | null;
  onSelectObject: (id: string) => void;
  onToggleVisible: (id: string) => void;
  onToggleLocked: (id: string) => void;
  onDuplicateObject: (id: string) => void;
  onDeleteObject: (id: string) => void;
  onDropToBed: (id: string) => void;
}

export function LeftSidebar({
  settings,
  onUpdateSettings,
  onSelectFilament,
  onApplyPreset,
  objects,
  selectedId,
  onSelectObject,
  onToggleVisible,
  onToggleLocked,
  onDuplicateObject,
  onDeleteObject,
  onDropToBed,
}: LeftSidebarProps) {
  const [section, setSection] = useState<'process' | 'objects'>('process');
  const [cat, setCat] = useState<CategoryTab>('quality');
  const [advanced, setAdvanced] = useState(false);

  const filament = FILAMENT_PRESETS[settings.filamentId];
  const num = (val: string, fallback: number) => {
    const p = parseFloat(val);
    return Number.isFinite(p) ? p : fallback;
  };

  return (
    <aside className="sidebar" aria-label="Printer, Filament, and Slicing Settings">
      <div className="sidebar-scroll">
        {/* Printer Card */}
        <section className="panel-card">
          <div className="panel-card-header">
            <span className="panel-card-title">Printer Profile</span>
            <span className="mini-tag ok">M500 Tuned</span>
          </div>
          <div>
            <div className="printer-card-name">{M500_SPECS.model}</div>
            <div className="printer-card-meta">510×510×610 mm · 158.7L Enclosed</div>
          </div>
          <div className="field-row">
            <label htmlFor="select-nozzle" className="field-label">
              Nozzle Diameter
            </label>
            <select
              id="select-nozzle"
              className="select mono"
              value={settings.nozzleDiameter}
              onChange={(e) => {
                const nd = Number(e.target.value) as NozzleDiameter;
                onUpdateSettings({
                  nozzleDiameter: nd,
                  lineWidth: Number((nd * 1.05).toFixed(2)),
                });
              }}
            >
              {M500_SPECS.nozzleOptions.map((n) => (
                <option key={n} value={n}>
                  {n.toFixed(1)} mm {n === 0.6 ? '(Std)' : ''}
                </option>
              ))}
            </select>
          </div>
        </section>

        {/* Filament Selector */}
        <section className="panel-card">
          <div className="panel-card-header">
            <span className="panel-card-title">Filament (1.75mm)</span>
            <span className="field-unit">{filament.category}</span>
          </div>
          <div className="filament-chip">
            <span className="filament-dot" style={{ backgroundColor: filament.colorHex }} />
            <select
              id="select-filament"
              className="select"
              style={{ border: 'none', background: 'transparent', padding: 0, height: 22 }}
              value={settings.filamentId}
              onChange={(e) => onSelectFilament(e.target.value as FilamentId)}
            >
              {FILAMENT_LIST.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>
          <div className="filament-tags">
            <span className="mini-tag">N {settings.nozzleTemp}°C</span>
            <span className="mini-tag">B {settings.bedTemp}°C</span>
            <span className="mini-tag">C {settings.chamberTemp}°C</span>
            {filament.airPurifier && <span className="mini-tag warn">HEPA</span>}
            {filament.hardenedNozzleRequired && (
              <span className={`mini-tag ${settings.nozzleDiameter < 0.6 ? 'warn' : 'ok'}`}>
                Hardened ≥0.6
              </span>
            )}
          </div>
        </section>

        {/* Process vs Objects Switch */}
        <div className="segmented" role="tablist">
          <button
            id="sidebar-tab-process"
            className={section === 'process' ? 'active' : ''}
            onClick={() => setSection('process')}
          >
            Process
          </button>
          <button
            id="sidebar-tab-objects"
            className={section === 'objects' ? 'active' : ''}
            onClick={() => setSection('objects')}
          >
            Objects ({objects.length})
          </button>
        </div>

        {section === 'process' ? (
          <section className="panel-card">
            <div className="panel-card-header">
              <span className="panel-card-title">
                <Layers size={12} /> Slice Preset
              </span>
              <button
                id="toggle-advanced"
                className={`mini-tag ${advanced ? 'ok' : ''}`}
                style={{ cursor: 'pointer' }}
                onClick={() => setAdvanced(!advanced)}
              >
                {advanced ? 'Advanced ON' : 'Basic'}
              </button>
            </div>

            <select
              id="select-process-preset"
              className="select"
              defaultValue="standard-0.30"
              onChange={(e) => onApplyPreset(e.target.value)}
            >
              {PROCESS_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>

            <div className="cat-tabs" role="tablist">
              {(
                [
                  ['quality', 'Quality'],
                  ['strength', 'Strength'],
                  ['speed', 'Speed'],
                  ['support', 'Support'],
                  ['chamber', 'Chamber'],
                ] as [CategoryTab, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  id={`cat-tab-${id}`}
                  className={`cat-tab ${cat === id ? 'active' : ''}`}
                  onClick={() => setCat(id)}
                >
                  {label}
                </button>
              ))}
            </div>

            {cat === 'quality' && (
              <>
                <div className="field-row">
                  <label htmlFor="inp-layer-h" className="field-label">Layer Height</label>
                  <div className="input-with-unit">
                    <input
                      id="inp-layer-h"
                      type="number"
                      className="input"
                      step={0.04}
                      min={0.1}
                      max={0.4}
                      value={settings.layerHeight}
                      onChange={(e) => onUpdateSettings({ layerHeight: num(e.target.value, 0.3) })}
                    />
                    <span className="input-suffix">mm</span>
                  </div>
                </div>
                <div className="field-row">
                  <label htmlFor="inp-init-lh" className="field-label">Initial Layer</label>
                  <div className="input-with-unit">
                    <input
                      id="inp-init-lh"
                      type="number"
                      className="input"
                      step={0.05}
                      min={0.1}
                      max={0.4}
                      value={settings.initialLayerHeight}
                      onChange={(e) => onUpdateSettings({ initialLayerHeight: num(e.target.value, 0.35) })}
                    />
                    <span className="input-suffix">mm</span>
                  </div>
                </div>
                <div className="field-row">
                  <label htmlFor="inp-line-w" className="field-label">Line Width</label>
                  <div className="input-with-unit">
                    <input
                      id="inp-line-w"
                      type="number"
                      className="input"
                      step={0.02}
                      min={0.3}
                      max={1.2}
                      value={settings.lineWidth}
                      onChange={(e) => onUpdateSettings({ lineWidth: num(e.target.value, 0.63) })}
                    />
                    <span className="input-suffix">mm</span>
                  </div>
                </div>
                <div className="field-row">
                  <label htmlFor="select-adhesion" className="field-label">Bed Adhesion</label>
                  <select
                    id="select-adhesion"
                    className="select"
                    value={settings.adhesionType}
                    onChange={(e) =>
                      onUpdateSettings({ adhesionType: e.target.value as SliceSettings['adhesionType'] })
                    }
                  >
                    <option value="none">None</option>
                    <option value="skirt">Skirt</option>
                    <option value="brim">Brim (Warp)</option>
                  </select>
                </div>
                {settings.adhesionType === 'brim' && (
                  <div className="field-row">
                    <label htmlFor="inp-brim-w" className="field-label">Brim Width</label>
                    <div className="input-with-unit">
                      <input
                        id="inp-brim-w"
                        type="number"
                        className="input"
                        min={2}
                        max={25}
                        value={settings.brimWidth}
                        onChange={(e) => onUpdateSettings({ brimWidth: num(e.target.value, 8) })}
                      />
                      <span className="input-suffix">mm</span>
                    </div>
                  </div>
                )}
                {advanced && (
                  <div className="field-row">
                    <label htmlFor="select-seam" className="field-label">Seam Position</label>
                    <select
                      id="select-seam"
                      className="select"
                      value={settings.seamPosition}
                      onChange={(e) =>
                        onUpdateSettings({ seamPosition: e.target.value as SliceSettings['seamPosition'] })
                      }
                    >
                      <option value="aligned">Aligned</option>
                      <option value="nearest">Nearest</option>
                      <option value="rear">Rear</option>
                      <option value="random">Random</option>
                    </select>
                  </div>
                )}
              </>
            )}

            {cat === 'strength' && (
              <>
                <div className="field-row">
                  <label htmlFor="inp-walls" className="field-label">Wall Loops</label>
                  <input
                    id="inp-walls"
                    type="number"
                    className="input mono"
                    min={1}
                    max={10}
                    value={settings.wallLoops}
                    onChange={(e) => onUpdateSettings({ wallLoops: Math.round(num(e.target.value, 3)) })}
                  />
                </div>
                <div className="field-row">
                  <label htmlFor="inp-top-layers" className="field-label">Top Shell Layers</label>
                  <input
                    id="inp-top-layers"
                    type="number"
                    className="input mono"
                    min={1}
                    max={12}
                    value={settings.topShellLayers}
                    onChange={(e) => onUpdateSettings({ topShellLayers: Math.round(num(e.target.value, 4)) })}
                  />
                </div>
                <div className="field-row">
                  <label htmlFor="inp-bot-layers" className="field-label">Bottom Shell Layers</label>
                  <input
                    id="inp-bot-layers"
                    type="number"
                    className="input mono"
                    min={1}
                    max={12}
                    value={settings.bottomShellLayers}
                    onChange={(e) => onUpdateSettings({ bottomShellLayers: Math.round(num(e.target.value, 3)) })}
                  />
                </div>
                <div className="field-row">
                  <label htmlFor="inp-infill-pct" className="field-label">Sparse Infill</label>
                  <div className="input-with-unit">
                    <input
                      id="inp-infill-pct"
                      type="number"
                      className="input"
                      min={0}
                      max={100}
                      step={5}
                      value={settings.infillDensity}
                      onChange={(e) => onUpdateSettings({ infillDensity: num(e.target.value, 15) })}
                    />
                    <span className="input-suffix">%</span>
                  </div>
                </div>
                <div className="field-row">
                  <label htmlFor="select-infill-pat" className="field-label">Infill Pattern</label>
                  <select
                    id="select-infill-pat"
                    className="select"
                    value={settings.infillPattern}
                    onChange={(e) => onUpdateSettings({ infillPattern: e.target.value as InfillPattern })}
                  >
                    <option value="grid">Grid</option>
                    <option value="gyroid">Gyroid</option>
                    <option value="honeycomb">Honeycomb</option>
                    <option value="rectilinear">Rectilinear</option>
                    <option value="cubic">Cubic</option>
                    <option value="lightning">Lightning</option>
                  </select>
                </div>
              </>
            )}

            {cat === 'speed' && (
              <>
                <div className="field-row">
                  <label htmlFor="inp-speed" className="field-label">Print Speed</label>
                  <div className="input-with-unit">
                    <input
                      id="inp-speed"
                      type="number"
                      className="input"
                      min={15}
                      max={150}
                      value={settings.printSpeed}
                      onChange={(e) => {
                        const v = Math.min(150, num(e.target.value, 80));
                        onUpdateSettings({ printSpeed: v, innerWallSpeed: v, infillSpeed: Math.min(150, v + 20) });
                      }}
                    />
                    <span className="input-suffix">mm/s</span>
                  </div>
                </div>
                <div className="field-row">
                  <label htmlFor="inp-outer-spd" className="field-label">Outer Wall</label>
                  <div className="input-with-unit">
                    <input
                      id="inp-outer-spd"
                      type="number"
                      className="input"
                      min={15}
                      max={150}
                      value={settings.outerWallSpeed}
                      onChange={(e) => onUpdateSettings({ outerWallSpeed: Math.min(150, num(e.target.value, 60)) })}
                    />
                    <span className="input-suffix">mm/s</span>
                  </div>
                </div>
                <div className="field-row">
                  <label htmlFor="inp-infill-spd" className="field-label">Infill Speed</label>
                  <div className="input-with-unit">
                    <input
                      id="inp-infill-spd"
                      type="number"
                      className="input"
                      min={15}
                      max={150}
                      value={settings.infillSpeed}
                      onChange={(e) => onUpdateSettings({ infillSpeed: Math.min(150, num(e.target.value, 110)) })}
                    />
                    <span className="input-suffix">mm/s</span>
                  </div>
                </div>
                <div className="field-row">
                  <label htmlFor="inp-first-spd" className="field-label">First Layer</label>
                  <div className="input-with-unit">
                    <input
                      id="inp-first-spd"
                      type="number"
                      className="input"
                      min={10}
                      max={80}
                      value={settings.firstLayerSpeed}
                      onChange={(e) => onUpdateSettings({ firstLayerSpeed: num(e.target.value, 35) })}
                    />
                    <span className="input-suffix">mm/s</span>
                  </div>
                </div>
                {advanced && (
                  <>
                    <div className="field-row">
                      <label htmlFor="inp-retract" className="field-label">Retraction</label>
                      <div className="input-with-unit">
                        <input
                          id="inp-retract"
                          type="number"
                          className="input"
                          step={0.1}
                          min={0}
                          max={4}
                          value={settings.retractLength}
                          onChange={(e) => onUpdateSettings({ retractLength: num(e.target.value, 0.8) })}
                        />
                        <span className="input-suffix">mm</span>
                      </div>
                    </div>
                    <div className="field-row">
                      <label htmlFor="inp-zhop" className="field-label">Z-Hop</label>
                      <div className="input-with-unit">
                        <input
                          id="inp-zhop"
                          type="number"
                          className="input"
                          step={0.1}
                          min={0}
                          max={2}
                          value={settings.zHop}
                          onChange={(e) => onUpdateSettings({ zHop: num(e.target.value, 0.4) })}
                        />
                        <span className="input-suffix">mm</span>
                      </div>
                    </div>
                  </>
                )}
              </>
            )}

            {cat === 'support' && (
              <>
                <div className="checkbox-row" onClick={() => onUpdateSettings({ enableSupport: !settings.enableSupport })}>
                  <span>Enable Support Structures</span>
                  <span className={`toggle ${settings.enableSupport ? 'on' : ''}`} role="switch" aria-checked={settings.enableSupport} />
                </div>
                <div className="field-row">
                  <label htmlFor="select-sup-type" className="field-label">Support Style</label>
                  <select
                    id="select-sup-type"
                    className="select"
                    value={settings.supportType}
                    onChange={(e) => onUpdateSettings({ supportType: e.target.value as SliceSettings['supportType'] })}
                  >
                    <option value="normal">Normal (Zigzag Grid)</option>
                    <option value="tree">Tree (Tapered Clusters)</option>
                  </select>
                </div>
                <div className="field-row">
                  <label htmlFor="select-sup-place" className="field-label">Placement</label>
                  <select
                    id="select-sup-place"
                    className="select"
                    value={settings.supportPlacement}
                    onChange={(e) =>
                      onUpdateSettings({ supportPlacement: e.target.value as SliceSettings['supportPlacement'] })
                    }
                  >
                    <option value="touching_buildplate">Build Plate Only</option>
                    <option value="everywhere">Everywhere</option>
                  </select>
                </div>
                <div className="field-row">
                  <label htmlFor="inp-overhang" className="field-label">Overhang Angle</label>
                  <div className="input-with-unit">
                    <input
                      id="inp-overhang"
                      type="number"
                      className="input"
                      min={20}
                      max={75}
                      value={settings.supportOverhangAngle}
                      onChange={(e) => onUpdateSettings({ supportOverhangAngle: num(e.target.value, 50) })}
                    />
                    <span className="input-suffix">deg</span>
                  </div>
                </div>
              </>
            )}

            {cat === 'chamber' && (
              <>
                <div className="field-row">
                  <label htmlFor="inp-ntemp" className="field-label">
                    <Flame size={12} color="#f97316" /> Nozzle Temp
                  </label>
                  <div className="input-with-unit">
                    <input
                      id="inp-ntemp"
                      type="number"
                      className="input"
                      min={170}
                      max={300}
                      value={settings.nozzleTemp}
                      onChange={(e) => {
                        const v = Math.min(300, num(e.target.value, 215));
                        onUpdateSettings({ nozzleTemp: v, nozzleTempFirstLayer: Math.min(300, v + 5) });
                      }}
                    />
                    <span className="input-suffix">°C</span>
                  </div>
                </div>
                <div className="field-row">
                  <label htmlFor="inp-btemp" className="field-label">
                    <Flame size={12} color="#f59e0b" /> Bed Temp
                  </label>
                  <div className="input-with-unit">
                    <input
                      id="inp-btemp"
                      type="number"
                      className="input"
                      min={0}
                      max={120}
                      value={settings.bedTemp}
                      onChange={(e) => {
                        const v = Math.min(120, num(e.target.value, 60));
                        onUpdateSettings({ bedTemp: v, bedTempFirstLayer: v });
                      }}
                    />
                    <span className="input-suffix">°C</span>
                  </div>
                </div>
                <div className="field-row">
                  <label htmlFor="inp-ctemp" className="field-label">
                    <Wind size={12} color="#06b6d4" /> Active Chamber
                  </label>
                  <div className="input-with-unit">
                    <input
                      id="inp-ctemp"
                      type="number"
                      className="input"
                      min={0}
                      max={60}
                      value={settings.chamberTemp}
                      onChange={(e) => onUpdateSettings({ chamberTemp: Math.min(60, num(e.target.value, 0)) })}
                    />
                    <span className="input-suffix">°C</span>
                  </div>
                </div>
                <div className="field-row">
                  <label htmlFor="inp-soak" className="field-label">Heat Soak Dwell</label>
                  <div className="input-with-unit">
                    <input
                      id="inp-soak"
                      type="number"
                      className="input"
                      min={0}
                      max={30}
                      value={settings.heatSoakMinutes}
                      onChange={(e) => onUpdateSettings({ heatSoakMinutes: num(e.target.value, 0) })}
                    />
                    <span className="input-suffix">min</span>
                  </div>
                </div>
                <div className="field-row">
                  <label htmlFor="inp-mfan" className="field-label">Model Cooling Fan</label>
                  <div className="input-with-unit">
                    <input
                      id="inp-mfan"
                      type="number"
                      className="input"
                      min={0}
                      max={100}
                      value={settings.modelFanSpeed}
                      onChange={(e) => onUpdateSettings({ modelFanSpeed: num(e.target.value, 100) })}
                    />
                    <span className="input-suffix">%</span>
                  </div>
                </div>
                <div
                  className="checkbox-row"
                  onClick={() => onUpdateSettings({ enableAirPurifier: !settings.enableAirPurifier })}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <ShieldCheck size={13} /> HEPA Air Purifier
                  </span>
                  <span className={`toggle ${settings.enableAirPurifier ? 'on' : ''}`} />
                </div>
                <div
                  className="checkbox-row"
                  onClick={() => onUpdateSettings({ enableAutoLeveling: !settings.enableAutoLeveling })}
                >
                  <span>CR-Touch Level Before Print</span>
                  <span className={`toggle ${settings.enableAutoLeveling ? 'on' : ''}`} />
                </div>
                <div
                  className="checkbox-row"
                  onClick={() => onUpdateSettings({ printAndTurnOff: !settings.printAndTurnOff })}
                >
                  <span>Print &amp; Auto Power-Off</span>
                  <span className={`toggle ${settings.printAndTurnOff ? 'on' : ''}`} />
                </div>
              </>
            )}
          </section>
        ) : (
          <section className="panel-card">
            <div className="panel-card-header">
              <span className="panel-card-title">Build Plate Objects</span>
              <span className="field-unit">{objects.length} total</span>
            </div>
            {objects.length === 0 ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 12, padding: '8px 0' }}>
                No models on the 510×510 mm plate. Import STL/OBJ/3MF or load a sample.
              </div>
            ) : (
              objects.map((obj) => (
                <div
                  key={obj.id}
                  className={`object-item ${selectedId === obj.id ? 'selected' : ''} ${!obj.bounds.inBounds ? 'oob' : ''}`}
                  onClick={() => onSelectObject(obj.id)}
                >
                  <div className="object-info">
                    <div className="object-name" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      {!obj.bounds.inBounds && <AlertTriangle size={12} color="#ef4444" />}
                      {obj.name}
                    </div>
                    <div className="object-dims">
                      {obj.bounds.sizeX.toFixed(0)}×{obj.bounds.sizeY.toFixed(0)}×{obj.bounds.sizeZ.toFixed(0)} mm
                      {' · '}
                      {(obj.triangleCount / 1000).toFixed(1)}k tris
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 1 }}>
                    <button
                      className="icon-btn"
                      title="Drop to Bed (Z=0)"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDropToBed(obj.id);
                      }}
                    >
                      <ArrowDownToLine size={13} />
                    </button>
                    <button
                      className="icon-btn"
                      title="Duplicate"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDuplicateObject(obj.id);
                      }}
                    >
                      <Copy size={13} />
                    </button>
                    <button
                      className="icon-btn"
                      title={obj.visible ? 'Hide' : 'Show'}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleVisible(obj.id);
                      }}
                    >
                      {obj.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                    </button>
                    <button
                      className="icon-btn"
                      title={obj.locked ? 'Unlock' : 'Lock'}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleLocked(obj.id);
                      }}
                    >
                      {obj.locked ? <Lock size={13} /> : <Unlock size={13} />}
                    </button>
                    <button
                      className="icon-btn danger"
                      title="Delete"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteObject(obj.id);
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))
            )}
          </section>
        )}
      </div>
    </aside>
  );
}

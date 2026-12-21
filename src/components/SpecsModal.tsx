import { X } from 'lucide-react';
import { M500_SPECS } from '../config/m500Profile.ts';

interface SpecsModalProps {
  onClose: () => void;
}

export function SpecsModal({ onClose }: SpecsModalProps) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>{M500_SPECS.model} — Hardware Specifications</h2>
          <button className="icon-btn" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="modal-body">
          <table className="specs-table">
            <tbody>
              <tr><th>Build Volume</th><td className="mono">510 × 510 × 610 mm ({M500_SPECS.buildVolumeLiters} L)</td></tr>
              <tr><th>Motion System</th><td>{M500_SPECS.motionSystem}</td></tr>
              <tr><th>Enclosure</th><td>{M500_SPECS.enclosure}</td></tr>
              <tr><th>Build Surface</th><td>{M500_SPECS.bedSurface}</td></tr>
              <tr><th>Extruder</th><td>{M500_SPECS.extruder}</td></tr>
              <tr><th>Default Nozzle</th><td className="mono">0.6 mm Hardened Steel (0.4–1.0 mm)</td></tr>
              <tr><th>Thermal Limits</th><td className="mono">Nozzle 300°C · Bed 120°C · Chamber 60°C</td></tr>
              <tr><th>Print Speed</th><td className="mono">80 mm/s std · 150 mm/s max</td></tr>
              <tr><th>Layer Thickness</th><td className="mono">0.1 – 0.4 mm</td></tr>
              <tr><th>Dimensional Accuracy</th><td className="mono">{M500_SPECS.accuracySpec}</td></tr>
              <tr><th>Power Rating</th><td className="mono">{M500_SPECS.ratedPowerW} W ({M500_SPECS.voltage})</td></tr>
              <tr><th>Leveling</th><td>{M500_SPECS.leveling}</td></tr>
              <tr><th>Machine Weight</th><td className="mono">{M500_SPECS.weightKg} kg (925×950×1280 mm)</td></tr>
              <tr><th>Connectivity</th><td>{M500_SPECS.connectivity.join(' · ')}</td></tr>
            </tbody>
          </table>
          <div>
            <div className="panel-card-title" style={{ marginBottom: 6 }}>Industrial Features</div>
            <div className="filament-tags">
              {M500_SPECS.features.map((f) => (
                <span key={f} className="mini-tag ok">{f}</span>
              ))}
            </div>
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn btn-primary btn-sm" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}

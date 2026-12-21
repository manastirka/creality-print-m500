import { useState } from 'react';
import { Radar, X } from 'lucide-react';
import type { ConnectionMode, DiscoveredPrinter, PrinterConnectionConfig } from '../types/printer.ts';
import { printerApi } from '../services/printerApi.ts';

interface ConnectionModalProps {
  currentMode: ConnectionMode;
  currentHost: string;
  currentPort: number;
  onClose: () => void;
  onConnect: (cfg: PrinterConnectionConfig) => Promise<void>;
}

export function ConnectionModal({
  currentMode,
  currentHost,
  currentPort,
  onClose,
  onConnect,
}: ConnectionModalProps) {
  const [mode, setMode] = useState<ConnectionMode>(currentMode);
  const [host, setHost] = useState(currentHost || '192.168.1.100');
  const [port, setPort] = useState(currentPort || (currentMode === 'moonraker' ? 7125 : 9999));
  const [apiKey, setApiKey] = useState('');
  const [cameraUrl, setCameraUrl] = useState('');
  const [scanning, setScanning] = useState(false);
  const [found, setFound] = useState<DiscoveredPrinter[]>([]);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleScan = async () => {
    setScanning(true);
    setError(null);
    try {
      const res = await printerApi.scan();
      setFound(res.printers);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Scan failed');
    } finally {
      setScanning(false);
    }
  };

  const handleSave = async () => {
    setConnecting(true);
    setError(null);
    try {
      await onConnect({
        mode,
        host: mode === 'simulator' ? '127.0.0.1' : host.trim(),
        port: mode === 'simulator' ? 3001 : port,
        apiKey: apiKey.trim() || undefined,
        cameraUrl: cameraUrl.trim() || undefined,
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Connection failed');
    } finally {
      setConnecting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Connect to Creality Sermoon M500</h2>
          <button className="icon-btn" onClick={onClose}><X size={16} /></button>
        </div>
        <div className="modal-body">
          <div className="segmented">
            <button
              className={mode === 'simulator' ? 'active' : ''}
              onClick={() => { setMode('simulator'); setPort(3001); }}
            >
              Virtual Simulator
            </button>
            <button
              className={mode === 'creality_ws' ? 'active' : ''}
              onClick={() => { setMode('creality_ws'); setPort(9999); }}
            >
              Creality LAN (WS:9999)
            </button>
            <button
              className={mode === 'moonraker' ? 'active' : ''}
              onClick={() => { setMode('moonraker'); setPort(7125); }}
            >
              Moonraker (7125)
            </button>
          </div>

          {mode !== 'simulator' && (
            <>
              <div className="field-row wide-input">
                <label className="field-label">Printer IP / Hostname</label>
                <input className="input mono" value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.1.100" />
              </div>
              <div className="field-row wide-input">
                <label className="field-label">Port</label>
                <input className="input mono" type="number" value={port} onChange={(e) => setPort(Number(e.target.value))} />
              </div>
              <div className="field-row wide-input">
                <label className="field-label">Camera Stream URL (optional)</label>
                <input className="input mono" value={cameraUrl} onChange={(e) => setCameraUrl(e.target.value)} placeholder={`http://${host}:8080/?action=stream`} />
              </div>
              {mode === 'moonraker' && (
                <div className="field-row wide-input">
                  <label className="field-label">Moonraker API Key (optional)</label>
                  <input className="input mono" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="Optional" />
                </div>
              )}
            </>
          )}

          <div className="panel-card">
            <div className="panel-card-header">
              <span className="panel-card-title">LAN Discovery</span>
              <button className="btn btn-secondary btn-sm" onClick={handleScan} disabled={scanning}>
                <Radar size={13} /> {scanning ? 'Scanning Subnet...' : 'Scan LAN'}
              </button>
            </div>
            {found.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {found.map((p) => (
                  <button
                    key={`${p.mode}-${p.host}-${p.port}`}
                    className="file-row"
                    style={{ textAlign: 'left', width: '100%' }}
                    onClick={() => {
                      setMode(p.mode);
                      setHost(p.host);
                      setPort(p.port);
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 600 }}>{p.label}</div>
                      <div className="printer-card-meta">{p.mode} · {p.host}:{p.port}</div>
                    </div>
                    <span className="mini-tag ok">{p.latencyMs}ms</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {error && (
            <div className="warning-card critical">
              <strong>Connection Error:</strong> {error}
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={handleSave} disabled={connecting}>
            {connecting ? 'Connecting...' : 'Connect Printer'}
          </button>
        </div>
      </div>
    </div>
  );
}

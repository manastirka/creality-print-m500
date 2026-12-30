import { useEffect, useState } from 'react';
import { Radar, Search, X } from 'lucide-react';
import type {
  ConnectionMode,
  DiscoveredPrinter,
  HostProbeReport,
  PrinterConnectionConfig,
} from '../types/printer.ts';
import { printerApi } from '../services/printerApi.ts';

interface ConnectionModalProps {
  currentMode: ConnectionMode;
  currentHost: string;
  currentPort: number;
  onClose: () => void;
  onConnect: (cfg: PrinterConnectionConfig) => Promise<void>;
}

interface SavedConn {
  mode?: ConnectionMode;
  host?: string;
  port?: number;
  cameraUrl?: string;
}

const STORAGE_KEY = 'm500_last_conn';

function loadSavedConn(): SavedConn {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as SavedConn;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveConn(cfg: SavedConn): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage quota/privacy errors
  }
}

function defaultPortForMode(m: ConnectionMode): number {
  if (m === 'creality_box') return 81;
  if (m === 'creality_ws') return 9999;
  if (m === 'moonraker') return 7125;
  return 3001;
}

function deriveSubnetFromIp(ip: string): string {
  const m = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(ip.trim());
  return m && !ip.trim().startsWith('127.') ? m[1] : '';
}

export function ConnectionModal({
  currentMode,
  currentHost,
  currentPort,
  onClose,
  onConnect,
}: ConnectionModalProps) {
  const saved = loadSavedConn();
  const initialMode: ConnectionMode = currentMode;
  const initialHost =
    currentHost && currentHost !== '127.0.0.1' && currentHost !== 'offline'
      ? currentHost
      : saved.host || '';
  const initialPort =
    currentMode !== 'simulator' && currentPort
      ? currentPort
      : saved.port || defaultPortForMode(initialMode);

  const [mode, setMode] = useState<ConnectionMode>(initialMode);
  const [host, setHost] = useState(initialHost);
  const [port, setPort] = useState(initialPort);
  const [apiKey, setApiKey] = useState('');
  const [cameraUrl, setCameraUrl] = useState(saved.cameraUrl || '');
  const [secure, setSecure] = useState(false);
  const [wsPath, setWsPath] = useState('');
  const [subnet, setSubnet] = useState(deriveSubnetFromIp(initialHost));

  const [probing, setProbing] = useState(false);
  const [probeReport, setProbeReport] = useState<HostProbeReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [found, setFound] = useState<DiscoveredPrinter[]>([]);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const selectMode = (nextMode: ConnectionMode) => {
    setMode(nextMode);
    setPort(defaultPortForMode(nextMode));
    if (nextMode !== 'creality_ws') {
      setSecure(false);
      setWsPath('');
    }
    setError(null);
  };

  const applyCandidate = (p: DiscoveredPrinter) => {
    setMode(p.mode);
    setHost(p.host);
    setPort(p.port);
    setSecure(Boolean(p.secure));
    setWsPath(p.wsPath || '');
    if (p.cameraUrl) setCameraUrl(p.cameraUrl);
    if (p.mode !== 'simulator') {
      const derived = deriveSubnetFromIp(p.host);
      if (derived) setSubnet(derived);
    }
    setError(null);
  };

  const connectWith = async (cfg: PrinterConnectionConfig) => {
    setConnecting(true);
    setError(null);
    try {
      if (cfg.mode !== 'simulator') {
        saveConn({
          mode: cfg.mode,
          host: cfg.host,
          port: cfg.port,
          cameraUrl: cfg.cameraUrl,
        });
      }
      await onConnect(cfg);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Connection failed');
    } finally {
      setConnecting(false);
    }
  };

  const handleProbe = async () => {
    const cleanHost = host.trim();
    if (!cleanHost) {
      setError('Enter the printer IP address or hostname before running Auto-Detect.');
      return;
    }
    setProbing(true);
    setError(null);
    setProbeReport(null);
    try {
      const report = await printerApi.probe(cleanHost);
      setProbeReport(report);
      const derived = deriveSubnetFromIp(cleanHost);
      if (derived && !subnet) setSubnet(derived);
      if (report.recommended) {
        applyCandidate(report.recommended);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Auto-detect failed');
    } finally {
      setProbing(false);
    }
  };

  const handleScan = async () => {
    setScanning(true);
    setError(null);
    try {
      const targetSubnet = subnet.trim() || deriveSubnetFromIp(host) || undefined;
      const res = await printerApi.scan(targetSubnet);
      setFound(res.printers);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Scan failed');
    } finally {
      setScanning(false);
    }
  };

  const handleSave = async () => {
    if (mode !== 'simulator' && !host.trim()) {
      setError('Enter a printer IP address or hostname.');
      return;
    }
    await connectWith({
      mode,
      host: mode === 'simulator' ? '127.0.0.1' : host.trim(),
      port: mode === 'simulator' ? 3001 : port,
      apiKey: apiKey.trim() || undefined,
      cameraUrl: cameraUrl.trim() || undefined,
      secure: mode === 'creality_ws' ? secure || undefined : undefined,
      wsPath: mode === 'creality_ws' ? wsPath.trim() || undefined : undefined,
    });
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Connect to Creality Sermoon M500</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="mode-grid">
            <button
              type="button"
              className={`mode-btn ${mode === 'simulator' ? 'active' : ''}`}
              onClick={() => selectMode('simulator')}
            >
              <span>Virtual Simulator</span>
              <span className="mode-sub">Built-in M500 emulator</span>
            </button>
            <button
              type="button"
              className={`mode-btn ${mode === 'creality_box' ? 'active' : ''}`}
              onClick={() => selectMode('creality_box')}
            >
              <span>Sermoon / Creality Box</span>
              <span className="mode-sub">HTTP:81 + FTP:21 (Marlin)</span>
            </button>
            <button
              type="button"
              className={`mode-btn ${mode === 'creality_ws' ? 'active' : ''}`}
              onClick={() => selectMode('creality_ws')}
            >
              <span>Creality OS (K1/K2)</span>
              <span className="mode-sub">WebSocket:9999 / WSS</span>
            </button>
            <button
              type="button"
              className={`mode-btn ${mode === 'moonraker' ? 'active' : ''}`}
              onClick={() => selectMode('moonraker')}
            >
              <span>Moonraker / Klipper</span>
              <span className="mode-sub">HTTP + WS:7125</span>
            </button>
          </div>

          {mode !== 'simulator' && (
            <>
              <div className="field-row wide-input">
                <label className="field-label">Printer IP / Hostname</label>
                <div className="input-with-btn">
                  <input
                    id="inp-printer-host"
                    className="input mono"
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    placeholder="192.168.1.100"
                  />
                  <button
                    id="btn-probe-host"
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={handleProbe}
                    disabled={probing || !host.trim()}
                  >
                    <Search size={13} /> {probing ? 'Probing...' : 'Auto-Detect IP'}
                  </button>
                </div>
              </div>
              <div className="field-row wide-input">
                <label className="field-label">Port</label>
                <input
                  id="inp-printer-port"
                  className="input mono"
                  type="number"
                  value={port}
                  onChange={(e) => setPort(Number(e.target.value))}
                />
              </div>
              <div className="field-row wide-input">
                <label className="field-label">Camera Stream URL (optional)</label>
                <input
                  className="input mono"
                  value={cameraUrl}
                  onChange={(e) => setCameraUrl(e.target.value)}
                  placeholder={`http://${host.trim() || '192.168.1.100'}:8080/?action=stream`}
                />
              </div>
              {mode === 'moonraker' && (
                <div className="field-row wide-input">
                  <label className="field-label">Moonraker API Key (optional)</label>
                  <input
                    className="input mono"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="Optional"
                  />
                </div>
              )}
              {mode === 'creality_box' && (
                <div className="printer-card-meta">
                  Sermoon M500 uses Creality Legacy Box HTTP (<code>/protocal.csp</code> on port 81) and passive FTP (port 21) for G-code files.
                </div>
              )}
            </>
          )}

          {probeReport && (
            <div className={`probe-report ${probeReport.recommended ? 'ok' : probeReport.openPorts.length > 0 ? 'warn' : 'fail'}`}>
              <div className="probe-diagnosis">{probeReport.diagnosis}</div>
              {probeReport.openPorts.length > 0 && (
                <div className="probe-ports">
                  {probeReport.openPorts.map((p) => (
                    <span key={p.port} className="mini-tag" title={p.detail || ''}>
                      :{p.port} {p.service || 'open'}
                    </span>
                  ))}
                </div>
              )}
              {probeReport.candidates.length > 0 && (
                <div className="probe-candidates">
                  {probeReport.candidates.map((c) => (
                    <div key={`${c.mode}-${c.host}-${c.port}-${c.wsPath || ''}`} className="file-row">
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 12, fontWeight: 600 }}>{c.label}</div>
                        <div className="printer-card-meta">
                          {c.mode} · {c.host}:{c.port}
                          {c.mac ? ` · ${c.mac}` : ''}
                        </div>
                      </div>
                      <span className={`mini-tag ${c.verified ? 'ok' : 'warn'}`}>
                        {c.verified ? 'VERIFIED' : 'UNVERIFIED'}
                      </span>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={connecting}
                        onClick={() => {
                          applyCandidate(c);
                          void connectWith({
                            mode: c.mode,
                            host: c.host,
                            port: c.port,
                            cameraUrl: c.cameraUrl,
                            secure: c.secure,
                            wsPath: c.wsPath,
                          });
                        }}
                      >
                        Use &amp; Connect
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="panel-card">
            <div className="panel-card-header">
              <span className="panel-card-title">LAN Discovery (mDNS + Protocol Check)</span>
              <div className="scan-controls">
                <input
                  id="inp-scan-subnet"
                  className="input mono subnet-input"
                  value={subnet}
                  onChange={(e) => setSubnet(e.target.value)}
                  placeholder="Subnet (auto)"
                  title="Optional /24 prefix, e.g. 192.168.1"
                />
                <button
                  id="btn-scan-lan"
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleScan}
                  disabled={scanning}
                >
                  <Radar size={13} /> {scanning ? 'Scanning...' : 'Scan LAN'}
                </button>
              </div>
            </div>
            {found.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {found.map((p) => (
                  <button
                    key={`${p.mode}-${p.host}-${p.port}-${p.wsPath || ''}`}
                    type="button"
                    className="file-row"
                    style={{ textAlign: 'left', width: '100%' }}
                    onClick={() => applyCandidate(p)}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 12, fontWeight: 600 }}>{p.label}</div>
                      <div className="printer-card-meta">
                        {p.mode} · {p.host}:{p.port}
                        {p.mac ? ` · ${p.mac}` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span className={`mini-tag ${p.verified === false ? 'warn' : 'ok'}`}>
                        {p.verified === false ? 'UNVERIFIED' : 'VERIFIED'}
                      </span>
                      <span className="mini-tag">{p.latencyMs}ms</span>
                    </div>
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
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            id="btn-connect-printer"
            type="button"
            className="btn btn-primary"
            onClick={handleSave}
            disabled={connecting}
          >
            {connecting ? 'Connecting...' : 'Connect Printer'}
          </button>
        </div>
      </div>
    </div>
  );
}

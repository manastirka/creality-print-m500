import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Lightbulb, LightbulbOff, RefreshCw, Video, VideoOff } from 'lucide-react';
import type { CameraProbeReport, CameraTransport, PrinterStatus } from '../types/printer.ts';
import { printerApi } from '../services/printerApi.ts';

interface CameraFeedProps {
  status: PrinterStatus;
  onToggleLed: () => void;
  onStatusUpdate?: (s: PrinterStatus) => void;
}

type SourcePreset = 'auto' | 'rtsp' | 'mjpeg' | 'webrtc';

function resolveTransport(status: PrinterStatus): CameraTransport {
  if (status.cameraTransport) return status.cameraTransport;
  const u = (status.cameraUrl || '').toLowerCase();
  if (!u) return 'none';
  if (u.startsWith('rtsp://')) return 'rtsp';
  if (u.includes('/call/webrtc_local')) return 'webrtc';
  if (u.startsWith('http://') || u.startsWith('https://')) return 'mjpeg';
  return 'none';
}

export function CameraFeed({ status, onToggleLed, onStatusUpdate }: CameraFeedProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);

  const isRealPrinter = status.mode !== 'simulator';
  const transport = resolveTransport(status);

  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [streamNonce, setStreamNonce] = useState(0);
  const [streamState, setStreamState] = useState<'idle' | 'connecting' | 'live' | 'error'>('idle');
  const [streamError, setStreamError] = useState<string | null>(null);
  const [probeReport, setProbeReport] = useState<CameraProbeReport | null>(null);
  const [probing, setProbing] = useState(false);

  const activePreset: SourcePreset = !status.cameraUrl
    ? 'auto'
    : transport === 'rtsp'
      ? 'rtsp'
      : transport === 'webrtc'
        ? 'webrtc'
        : 'mjpeg';

  const runProbe = useCallback(async (applyRecommended = false) => {
    if (!isRealPrinter) return null;
    setProbing(true);
    try {
      const report = await printerApi.probeCamera();
      setProbeReport(report);
      if (applyRecommended && report.recommended) {
        const nextStatus = await printerApi.setCameraConfig(report.recommended.url);
        onStatusUpdate?.(nextStatus);
        setStreamState('connecting');
        setStreamError(null);
        setStreamNonce((n) => n + 1);
      }
      return report;
    } catch (err) {
      setStreamError(err instanceof Error ? err.message : 'Camera probe failed');
      return null;
    } finally {
      setProbing(false);
    }
  }, [isRealPrinter, onStatusUpdate]);

  const switchSource = async (preset: SourcePreset) => {
    setStreamError(null);
    setCameraEnabled(true);
    if (preset === 'auto') {
      const report = await runProbe(true);
      if (report && !report.recommended) {
        setStreamState('error');
        setStreamError(report.diagnosis);
      }
      return;
    }
    const url =
      preset === 'rtsp'
        ? `rtsp://${status.host}:554/ch0_0`
        : preset === 'webrtc'
          ? `http://${status.host}:8000/call/webrtc_local`
          : `http://${status.host}:8080/?action=stream`;
    try {
      const nextStatus = await printerApi.setCameraConfig(url);
      onStatusUpdate?.(nextStatus);
      setStreamState('connecting');
      setStreamNonce((n) => n + 1);
    } catch (err) {
      setStreamState('error');
      setStreamError(err instanceof Error ? err.message : 'Failed to switch camera source');
    }
  };

  const toggleCamera = () => {
    if (cameraEnabled) {
      pcRef.current?.close();
      pcRef.current = null;
      setCameraEnabled(false);
      setStreamState('idle');
      setStreamError(null);
    } else {
      setCameraEnabled(true);
      setStreamState('connecting');
      setStreamError(null);
      setStreamNonce((n) => n + 1);
    }
  };

  // WebRTC signaling session when active transport is 'webrtc'
  useEffect(() => {
    if (!isRealPrinter || !cameraEnabled || transport !== 'webrtc' || !status.cameraUrl) {
      pcRef.current?.close();
      pcRef.current = null;
      return;
    }
    let cancelled = false;
    const pc = new RTCPeerConnection({ iceServers: [] });
    pcRef.current = pc;

    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.ontrack = (ev) => {
      if (cancelled || !videoRef.current) return;
      videoRef.current.srcObject = ev.streams[0] || new MediaStream([ev.track]);
      setStreamState('live');
      setStreamError(null);
    };
    pc.onconnectionstatechange = () => {
      if (cancelled) return;
      if (pc.connectionState === 'connected') {
        setStreamState('live');
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        setStreamState('error');
        setStreamError('WebRTC video connection failed.');
      }
    };

    const start = async () => {
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        const res = await printerApi.webrtcOffer(offer.sdp || '', status.cameraUrl || undefined);
        if (cancelled) return;
        await pc.setRemoteDescription({ type: 'answer', sdp: res.answerSdp });
      } catch (err) {
        if (cancelled) return;
        setStreamState('error');
        setStreamError(err instanceof Error ? err.message : 'WebRTC signaling error');
        void runProbe(false);
      }
    };
    void start();

    return () => {
      cancelled = true;
      pc.close();
      if (pcRef.current === pc) pcRef.current = null;
    };
  }, [isRealPrinter, cameraEnabled, transport, status.cameraUrl, streamNonce, runProbe]);

  // Live procedural 1080p-style chamber camera visualizer when running Virtual Sermoon M500
  useEffect(() => {
    if (isRealPrinter) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    const led = status.chamberLedOn;

    // Chamber enclosure backdrop
    const bgGrad = ctx.createRadialGradient(w / 2, led ? 40 : h * 0.6, 20, w / 2, h / 2, w * 0.85);
    if (led) {
      bgGrad.addColorStop(0, '#2a3342');
      bgGrad.addColorStop(0.5, '#19202b');
      bgGrad.addColorStop(1, '#0e1218');
    } else {
      bgGrad.addColorStop(0, '#131820');
      bgGrad.addColorStop(1, '#080a0e');
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle LED bar at top inside chamber
    if (led) {
      ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
      ctx.fillRect(w * 0.14, 14, w * 0.72, 5);
      const glow = ctx.createLinearGradient(0, 18, 0, 120);
      glow.addColorStop(0, 'rgba(226, 232, 240, 0.16)');
      glow.addColorStop(1, 'rgba(226, 232, 240, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(w * 0.1, 19, w * 0.8, 100);
    }

    // Back structural vertical rails
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.18)';
    ctx.lineWidth = 4;
    ctx.strokeRect(54, 34, w - 108, h - 76);

    // Perspective 510x510 Carborundum Glass Bed
    const bedBottomY = h - 38;
    const bedTopY = h - 148;
    ctx.fillStyle = status.temps.bed.current > 45 ? '#2d2621' : '#1e242e';
    ctx.beginPath();
    ctx.moveTo(42, bedBottomY);
    ctx.lineTo(w - 42, bedBottomY);
    ctx.lineTo(w - 110, bedTopY);
    ctx.lineTo(110, bedTopY);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = status.temps.bed.current > 45 ? 'rgba(245,158,11,0.55)' : 'rgba(0,196,140,0.45)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Subtle grid lines on bed perspective
    ctx.strokeStyle = 'rgba(148,163,184,0.14)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 6; i++) {
      const t = i / 6;
      const gy = bedTopY + t * (bedBottomY - bedTopY);
      const lx = 110 + t * (42 - 110);
      const rx = w - 110 + t * (w - 42 - (w - 110));
      ctx.beginPath();
      ctx.moveTo(lx, gy);
      ctx.lineTo(rx, gy);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(110 + t * (w - 220), bedTopY);
      ctx.lineTo(42 + t * (w - 84), bedBottomY);
      ctx.stroke();
    }

    // Active print silhouette growing on bed
    const project = (px: number, py: number, pz: number) => {
      const nx = Math.max(0, Math.min(1, px / 510));
      const ny = Math.max(0, Math.min(1, 1 - py / 510)); // front=1
      const yBed = bedTopY + ny * (bedBottomY - bedTopY);
      const leftX = 110 + ny * (42 - 110);
      const rightX = w - 110 + ny * (w - 42 - (w - 110));
      const sx = leftX + nx * (rightX - leftX);
      const sy = yBed - Math.min(155, pz * 1.15);
      return { sx, sy };
    };

    if (status.printPreviewHeightMm > 0.2) {
      const { cx, cy, w: pw, d: pd } = status.printFootprintMm;
      const hPrint = Math.min(95, status.printPreviewHeightMm * 1.0);
      const bl = project(cx - pw / 2, cy - pd / 2, 0);
      const br = project(cx + pw / 2, cy - pd / 2, 0);
      const tl = project(cx - pw / 2, cy - pd / 2, hPrint);
      const tr = project(cx + pw / 2, cy - pd / 2, hPrint);

      ctx.fillStyle = '#00c48c';
      ctx.globalAlpha = 0.85;
      ctx.fillRect(tl.sx, tl.sy, Math.max(18, br.sx - bl.sx), Math.max(3, bl.sy - tl.sy));
      ctx.globalAlpha = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      for (let ly = bl.sy; ly > tl.sy; ly -= 5) {
        ctx.beginPath();
        ctx.moveTo(tl.sx, ly);
        ctx.lineTo(tr.sx, ly);
        ctx.stroke();
      }
    }

    // Gantry rail & Sprite Direct Drive Printhead tracking live XYZ
    const head = project(status.position.x, status.position.y, Math.max(8, status.position.z));
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(46, head.sy - 26);
    ctx.lineTo(w - 46, head.sy - 26);
    ctx.stroke();

    // Extruder carriage
    ctx.fillStyle = '#334155';
    ctx.fillRect(head.sx - 18, head.sy - 40, 36, 30);
    ctx.fillStyle = '#00c48c';
    ctx.fillRect(head.sx - 18, head.sy - 14, 36, 6);
    // Nozzle cone with thermal glow
    ctx.fillStyle = status.temps.nozzle.current > 100 ? '#f97316' : '#94a3b8';
    ctx.beginPath();
    ctx.moveTo(head.sx - 5, head.sy - 8);
    ctx.lineTo(head.sx + 5, head.sy - 8);
    ctx.lineTo(head.sx, head.sy + 2);
    ctx.closePath();
    ctx.fill();

    if (status.state === 'PRINTING') {
      ctx.fillStyle = 'rgba(249, 115, 22, 0.5)';
      ctx.beginPath();
      ctx.arc(head.sx, head.sy + 2, 7, 0, Math.PI * 2);
      ctx.fill();
    }

    // subtle vignette / scanline timestamp
    ctx.fillStyle = 'rgba(226, 232, 240, 0.55)';
    ctx.font = '500 11px JetBrains Mono, monospace';
    ctx.fillText(
      `X:${status.position.x.toFixed(1)} Y:${status.position.y.toFixed(1)} Z:${status.position.z.toFixed(1)}`,
      12,
      h - 12
    );
  }, [isRealPrinter, status]);

  const handleSnapshot = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `M500_cam_${Date.now()}.png`;
    a.click();
  };

  const badgeLabel = !isRealPrinter
    ? 'SIM 1080p'
    : !cameraEnabled
      ? 'CAMERA OFF'
      : streamState === 'live'
        ? `LIVE ${transport.toUpperCase()}`
        : streamState === 'error'
          ? 'NO SIGNAL'
          : `CONNECTING ${transport.toUpperCase()}...`;

  return (
    <section className="panel-card">
      <div className="panel-card-header">
        <span className="panel-card-title">1080p Chamber Camera</span>
        <div style={{ display: 'flex', gap: 4 }}>
          {isRealPrinter && (
            <>
              <button
                id="btn-cam-toggle"
                className={`icon-btn ${cameraEnabled ? 'active' : ''}`}
                onClick={toggleCamera}
                title={cameraEnabled ? 'Turn Camera Off' : 'Turn Camera On'}
              >
                {cameraEnabled ? <Video size={14} /> : <VideoOff size={14} />}
              </button>
              <button
                id="btn-cam-detect"
                className="icon-btn"
                onClick={() => void runProbe(true)}
                disabled={probing}
                title="Auto-Detect & Reconnect Camera"
              >
                <RefreshCw size={13} />
              </button>
            </>
          )}
          <button
            id="btn-cam-led"
            className={`icon-btn ${status.chamberLedOn ? 'active' : ''}`}
            onClick={onToggleLed}
            title="Toggle Chamber LED"
            style={{ color: status.chamberLedOn ? '#fde68a' : undefined }}
          >
            {status.chamberLedOn ? <Lightbulb size={14} /> : <LightbulbOff size={14} />}
          </button>
          {!isRealPrinter && (
            <button className="icon-btn" onClick={handleSnapshot} title="Download Snapshot PNG">
              <Camera size={14} />
            </button>
          )}
        </div>
      </div>

      {isRealPrinter && (
        <div className="camera-controls-bar">
          {([
            ['auto', 'Auto'],
            ['rtsp', 'RTSP (ch0_0)'],
            ['mjpeg', 'MJPEG (:8080)'],
            ['webrtc', 'WebRTC (:8000)'],
          ] as [SourcePreset, string][]).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`cam-source-btn ${activePreset === key ? 'active' : ''}`}
              disabled={probing}
              onClick={() => void switchSource(key)}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      <div className="camera-box">
        {!isRealPrinter ? (
          <canvas ref={canvasRef} width={520} height={325} />
        ) : !cameraEnabled ? (
          <div className="camera-status-overlay">
            <VideoOff size={22} />
            <span>Camera is turned off</span>
            <button type="button" className="btn btn-primary btn-sm" onClick={toggleCamera}>
              Turn Camera On
            </button>
          </div>
        ) : transport === 'webrtc' ? (
          <video ref={videoRef} autoPlay muted playsInline />
        ) : status.cameraUrl ? (
          <img
            key={`${status.cameraUrl}-${streamNonce}`}
            src={`/api/camera/stream?t=${streamNonce}`}
            alt="Live Sermoon M500 Chamber Camera"
            onLoad={() => {
              setStreamState('live');
              setStreamError(null);
            }}
            onError={() => {
              setStreamState('error');
              setStreamError(`Could not open ${transport.toUpperCase()} stream (${status.cameraUrl}).`);
              void runProbe(false);
            }}
          />
        ) : null}

        {isRealPrinter && cameraEnabled && streamState === 'error' && (
          <div className="camera-status-overlay error">
            <strong>Camera offline</strong>
            <span>{probeReport?.diagnosis || streamError || 'Stream unavailable.'}</span>
            {status.cameraUrl && (
              <code className="camera-url-hint">{status.cameraUrl}</code>
            )}
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={probing}
              onClick={() => void runProbe(true)}
            >
              <RefreshCw size={12} /> {probing ? 'Probing...' : 'Retry / Auto-Detect'}
            </button>
          </div>
        )}

        <div className="camera-overlay">
          <span className="cam-tag">{badgeLabel}</span>
          <span className="cam-tag">
            C {status.temps.chamber.current.toFixed(0)}°C · LED {status.chamberLedOn ? 'ON' : 'OFF'}
          </span>
        </div>
      </div>
    </section>
  );
}

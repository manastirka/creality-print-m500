import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Copy,
  Lightbulb,
  LightbulbOff,
  Link2,
  Maximize2,
  RefreshCw,
  RotateCw,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import type {
  CameraProbeReport,
  CameraStreamStatus,
  CameraTransport,
  PrinterStatus,
} from '../types/printer.ts';
import { printerApi } from '../services/printerApi.ts';

interface CameraFeedProps {
  status: PrinterStatus;
  onToggleLed: () => void;
  onStatusUpdate?: (s: PrinterStatus) => void;
}

type SourcePreset = 'auto' | 'rtsp' | 'mjpeg' | 'webrtc' | 'snapshot';

const ROTATE_STORAGE_KEY = 'm500_cam_rotate180';

function resolveTransport(status: PrinterStatus): CameraTransport {
  if (status.cameraTransport) return status.cameraTransport;
  const u = (status.cameraUrl || '').toLowerCase();
  if (!u) return 'none';
  if (u.startsWith('rtsp://')) return 'rtsp';
  if (u.includes('/call/webrtc_local') || u.includes('webrtc')) return 'webrtc';
  if (u.includes('action=snapshot') || u.includes('/snapshot') || /\.(jpe?g)(\?|$)/i.test(u)) {
    return 'snapshot';
  }
  if (u.startsWith('http://') || u.startsWith('https://')) return 'mjpeg';
  return 'none';
}

function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 1800): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      pc.removeEventListener('icegatheringstatechange', onState);
      clearTimeout(timer);
      resolve();
    };
    const onState = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    const timer = window.setTimeout(done, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onState);
  });
}

export function CameraFeed({ status, onToggleLed, onStatusUpdate }: CameraFeedProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const expandedVideoRef = useRef<HTMLVideoElement>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const retryCountRef = useRef(0);

  const isRealPrinter = status.mode !== 'simulator';
  const transport = resolveTransport(status);

  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [streamNonce, setStreamNonce] = useState(0);
  const [streamState, setStreamState] = useState<'idle' | 'connecting' | 'live' | 'reconnecting' | 'error'>('idle');
  const [streamError, setStreamError] = useState<string | null>(null);
  const [probeReport, setProbeReport] = useState<CameraProbeReport | null>(null);
  const [camStatus, setCamStatus] = useState<CameraStreamStatus | null>(null);
  const [probing, setProbing] = useState(false);

  const [showCustomUrl, setShowCustomUrl] = useState(false);
  const [customUrlInput, setCustomUrlInput] = useState(status.cameraUrl || '');
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [simModalUrl, setSimModalUrl] = useState<string | null>(null);
  const [rotate180, setRotate180] = useState(() => {
    try {
      return window.localStorage.getItem(ROTATE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });

  const activePreset: SourcePreset = !status.cameraUrl
    ? 'auto'
    : transport === 'rtsp'
      ? 'rtsp'
      : transport === 'webrtc'
        ? 'webrtc'
        : transport === 'snapshot'
          ? 'snapshot'
          : 'mjpeg';

  const toggleRotate = () => {
    setRotate180((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(ROTATE_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded]);

  const refreshCamStatus = useCallback(async () => {
    if (!isRealPrinter) return null;
    try {
      const st = await printerApi.getCameraStatus();
      setCamStatus(st);
      return st;
    } catch {
      return null;
    }
  }, [isRealPrinter]);

  // Periodically poll backend camera bridge health (FPS, TCP/UDP fallback, exact error)
  useEffect(() => {
    if (!isRealPrinter || !cameraEnabled) return;
    let active = true;
    const poll = () => {
      void printerApi
        .getCameraStatus()
        .then((st) => {
          if (active) setCamStatus(st);
        })
        .catch(() => {});
    };
    const initTimer = window.setTimeout(poll, 120);
    const id = window.setInterval(poll, 2500);
    return () => {
      active = false;
      window.clearTimeout(initTimer);
      window.clearInterval(id);
    };
  }, [isRealPrinter, cameraEnabled, streamNonce]);

  const runProbe = useCallback(
    async (applyRecommended = false, specificUrl?: string) => {
      if (!isRealPrinter) return null;
      setProbing(true);
      try {
        const report = await printerApi.probeCamera(specificUrl);
        setProbeReport(report);
        if (applyRecommended && report.recommended) {
          retryCountRef.current = 0;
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
    },
    [isRealPrinter, onStatusUpdate]
  );

  const switchSource = async (preset: SourcePreset) => {
    setStreamError(null);
    setCameraEnabled(true);
    retryCountRef.current = 0;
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
          : preset === 'snapshot'
            ? `http://${status.host}:8080/?action=snapshot`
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

  const applyCustomUrl = async (testFirst = false) => {
    const clean = customUrlInput.trim();
    if (!clean) return;
    setStreamError(null);
    setCameraEnabled(true);
    retryCountRef.current = 0;
    if (testFirst) {
      const report = await runProbe(true, clean);
      if (report && !report.recommended) {
        setStreamState('error');
        setStreamError(report.diagnosis);
      }
      return;
    }
    try {
      const nextStatus = await printerApi.setCameraConfig(clean);
      onStatusUpdate?.(nextStatus);
      setStreamState('connecting');
      setStreamNonce((n) => n + 1);
      setShowCustomUrl(false);
    } catch (err) {
      setStreamState('error');
      setStreamError(err instanceof Error ? err.message : 'Invalid camera URL');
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
      retryCountRef.current = 0;
      setCameraEnabled(true);
      setStreamState('connecting');
      setStreamError(null);
      setStreamNonce((n) => n + 1);
    }
  };

  // Auto-reconnect on transient WiFi stream drops (up to 3 attempts)
  const handleStreamError = useCallback(() => {
    void refreshCamStatus().then((st) => {
      if (st?.errorCode === 'FFMPEG_MISSING') {
        setStreamState('error');
        setStreamError(st.errorMessage || 'FFmpeg is required for RTSP streaming.');
        void runProbe(false);
        return;
      }
      if (retryCountRef.current < 3) {
        retryCountRef.current += 1;
        setStreamState('reconnecting');
        setStreamError(st?.errorMessage || `Stream interrupted — retrying (${retryCountRef.current}/3)...`);
        window.setTimeout(() => {
          setStreamNonce((n) => n + 1);
        }, 3200);
      } else {
        setStreamState('error');
        setStreamError(
          st?.errorMessage || `Could not open ${transport.toUpperCase()} stream (${status.cameraUrl}).`
        );
        void runProbe(false);
      }
    });
  }, [refreshCamStatus, runProbe, status.cameraUrl, transport]);

  // WebRTC signaling session with proper non-trickle ICE gathering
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
      if (cancelled) return;
      const mediaStream = ev.streams[0] || new MediaStream([ev.track]);
      if (videoRef.current) videoRef.current.srcObject = mediaStream;
      if (expandedVideoRef.current) expandedVideoRef.current.srcObject = mediaStream;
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
        // Wait for local ICE candidates so Creality WebRTC receives complete SDP
        await waitForIceGathering(pc, 1800);
        if (cancelled) return;
        const fullSdp = pc.localDescription?.sdp || offer.sdp || '';
        const res = await printerApi.webrtcOffer(fullSdp, status.cameraUrl || undefined);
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

  // Procedural 1080p-style chamber camera visualizer when running Virtual Sermoon M500
  useEffect(() => {
    if (isRealPrinter) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    const led = status.chamberLedOn;

    const bgGrad = ctx.createRadialGradient(w / 2, led ? 36 : h * 0.65, 24, w / 2, h / 2, w * 0.85);
    if (led) {
      bgGrad.addColorStop(0, '#273142');
      bgGrad.addColorStop(0.5, '#161d28');
      bgGrad.addColorStop(1, '#0b0e14');
    } else {
      bgGrad.addColorStop(0, '#121720');
      bgGrad.addColorStop(1, '#07090d');
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    if (led) {
      ctx.fillStyle = 'rgba(226, 232, 240, 0.9)';
      ctx.fillRect(w * 0.14, 14, w * 0.72, 4);
      const glow = ctx.createLinearGradient(0, 18, 0, 125);
      glow.addColorStop(0, 'rgba(226, 232, 240, 0.16)');
      glow.addColorStop(1, 'rgba(226, 232, 240, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(w * 0.1, 18, w * 0.8, 107);
    }

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 4;
    ctx.strokeRect(52, 32, w - 104, h - 72);

    const bedBottomY = h - 36;
    const bedTopY = h - 146;
    ctx.fillStyle = status.temps.bed.current > 45 ? '#2b241f' : '#1b222c';
    ctx.beginPath();
    ctx.moveTo(40, bedBottomY);
    ctx.lineTo(w - 40, bedBottomY);
    ctx.lineTo(w - 108, bedTopY);
    ctx.lineTo(108, bedTopY);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = status.temps.bed.current > 45 ? 'rgba(245,158,11,0.58)' : 'rgba(0,208,148,0.45)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.strokeStyle = 'rgba(148,163,184,0.13)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 6; i++) {
      const t = i / 6;
      const gy = bedTopY + t * (bedBottomY - bedTopY);
      const lx = 108 + t * (40 - 108);
      const rx = w - 108 + t * (w - 40 - (w - 108));
      ctx.beginPath();
      ctx.moveTo(lx, gy);
      ctx.lineTo(rx, gy);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(108 + t * (w - 216), bedTopY);
      ctx.lineTo(40 + t * (w - 80), bedBottomY);
      ctx.stroke();
    }

    const project = (px: number, py: number, pz: number) => {
      const nx = Math.max(0, Math.min(1, px / 510));
      const ny = Math.max(0, Math.min(1, 1 - py / 510));
      const yBed = bedTopY + ny * (bedBottomY - bedTopY);
      const leftX = 108 + ny * (40 - 108);
      const rightX = w - 108 + ny * (w - 40 - (w - 108));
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

      ctx.fillStyle = '#00d094';
      ctx.globalAlpha = 0.86;
      ctx.fillRect(tl.sx, tl.sy, Math.max(18, br.sx - bl.sx), Math.max(3, bl.sy - tl.sy));
      ctx.globalAlpha = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.24)';
      for (let ly = bl.sy; ly > tl.sy; ly -= 5) {
        ctx.beginPath();
        ctx.moveTo(tl.sx, ly);
        ctx.lineTo(tr.sx, ly);
        ctx.stroke();
      }
    }

    const head = project(status.position.x, status.position.y, Math.max(8, status.position.z));
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(44, head.sy - 26);
    ctx.lineTo(w - 44, head.sy - 26);
    ctx.stroke();

    ctx.fillStyle = '#334155';
    ctx.fillRect(head.sx - 18, head.sy - 40, 36, 30);
    ctx.fillStyle = '#00d094';
    ctx.fillRect(head.sx - 18, head.sy - 14, 36, 5);
    ctx.fillStyle = status.temps.nozzle.current > 100 ? '#f97316' : '#94a3b8';
    ctx.beginPath();
    ctx.moveTo(head.sx - 5, head.sy - 9);
    ctx.lineTo(head.sx + 5, head.sy - 9);
    ctx.lineTo(head.sx, head.sy + 2);
    ctx.closePath();
    ctx.fill();

    if (status.state === 'PRINTING') {
      ctx.fillStyle = 'rgba(249, 115, 22, 0.5)';
      ctx.beginPath();
      ctx.arc(head.sx, head.sy + 2, 7, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = 'rgba(226, 232, 240, 0.55)';
    ctx.font = '500 11px JetBrains Mono, monospace';
    ctx.fillText(
      `X:${status.position.x.toFixed(1)} Y:${status.position.y.toFixed(1)} Z:${status.position.z.toFixed(1)}`,
      12,
      h - 12
    );
  }, [isRealPrinter, status]);

  const handleSnapshot = async () => {
    if (!isRealPrinter) {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const a = document.createElement('a');
      a.href = canvas.toDataURL('image/png');
      a.download = `M500_cam_${Date.now()}.png`;
      a.click();
      return;
    }
    try {
      const res = await fetch(`/api/camera/snapshot?t=${Date.now()}`);
      if (!res.ok) return;
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = `M500_cam_${Date.now()}.jpg`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(objUrl), 3000);
    } catch {
      // ignore snapshot failure
    }
  };

  const copyCameraUrl = () => {
    if (!status.cameraUrl) return;
    void navigator.clipboard?.writeText(status.cameraUrl).then(() => {
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    });
  };

  const protoTag =
    transport === 'rtsp' && camStatus?.rtspProtocol ? `/${camStatus.rtspProtocol.toUpperCase()}` : '';
  const fpsTag = camStatus && camStatus.fps > 0 ? ` · ${camStatus.fps} fps` : '';

  const badgeLabel = !isRealPrinter
    ? 'SIM 1080p'
    : !cameraEnabled
      ? 'CAMERA OFF'
      : streamState === 'live'
        ? `LIVE ${transport.toUpperCase()}${protoTag}${fpsTag}`
        : streamState === 'reconnecting'
          ? 'RECONNECTING...'
          : streamState === 'error'
            ? 'NO SIGNAL'
            : `CONNECTING ${transport.toUpperCase()}...`;

  const badgeDotClass =
    !isRealPrinter || streamState === 'live'
      ? 'cam-dot live'
      : streamState === 'error'
        ? 'cam-dot err'
        : streamState === 'reconnecting' || streamState === 'connecting'
          ? 'cam-dot warn'
          : 'cam-dot';

  const mediaStyle = rotate180 ? { transform: 'rotate(180deg)' } : undefined;

  const openExpanded = () => {
    if (!isRealPrinter && canvasRef.current) {
      setSimModalUrl(canvasRef.current.toDataURL('image/png'));
    }
    setExpanded(true);
  };

  const renderViewportContent = (isModal = false) => {
    if (!isRealPrinter) {
      if (isModal) {
        return simModalUrl ? (
          <img src={simModalUrl} alt="Simulated Sermoon M500 Chamber Camera" style={mediaStyle} />
        ) : null;
      }
      return <canvas ref={canvasRef} width={520} height={310} style={mediaStyle} />;
    }
    if (!cameraEnabled) {
      return (
        <div className="camera-status-overlay">
          <VideoOff size={22} />
          <span>Camera stream paused</span>
          <button type="button" className="btn btn-primary btn-sm" onClick={toggleCamera}>
            Turn Camera On
          </button>
        </div>
      );
    }
    if (transport === 'webrtc') {
      return (
        <video
          ref={isModal ? expandedVideoRef : videoRef}
          autoPlay
          muted
          playsInline
          style={mediaStyle}
        />
      );
    }
    if (status.cameraUrl) {
      return (
        <img
          key={`${status.cameraUrl}-${streamNonce}-${isModal ? 'modal' : 'card'}`}
          src={`/api/camera/stream?t=${streamNonce}`}
          alt="Live Sermoon M500 Chamber Camera"
          style={mediaStyle}
          onLoad={() => {
            retryCountRef.current = 0;
            setStreamState('live');
            setStreamError(null);
          }}
          onError={handleStreamError}
        />
      );
    }
    return null;
  };

  return (
    <section className="panel-card camera-panel-card">
      <div className="panel-card-header">
        <span className="panel-card-title">1080p Chamber Camera</span>
        <div style={{ display: 'flex', gap: 3 }}>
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
                <RefreshCw size={13} className={probing ? 'spin' : ''} />
              </button>
              <button
                id="btn-cam-custom-url"
                className={`icon-btn ${showCustomUrl ? 'active' : ''}`}
                onClick={() => {
                  if (!showCustomUrl && status.cameraUrl) setCustomUrlInput(status.cameraUrl);
                  setShowCustomUrl((v) => !v);
                }}
                title="Custom Camera Stream URL"
              >
                <Link2 size={13} />
              </button>
            </>
          )}
          <button
            id="btn-cam-rotate"
            className={`icon-btn ${rotate180 ? 'active' : ''}`}
            onClick={toggleRotate}
            title="Rotate Camera 180°"
          >
            <RotateCw size={13} />
          </button>
          <button
            id="btn-cam-led"
            className={`icon-btn ${status.chamberLedOn ? 'active' : ''}`}
            onClick={onToggleLed}
            title="Toggle Chamber LED"
            style={{ color: status.chamberLedOn ? '#fde68a' : undefined }}
          >
            {status.chamberLedOn ? <Lightbulb size={14} /> : <LightbulbOff size={14} />}
          </button>
          <button
            id="btn-cam-snapshot"
            className="icon-btn"
            onClick={() => void handleSnapshot()}
            title="Save Camera Snapshot"
          >
            <Camera size={14} />
          </button>
          <button
            id="btn-cam-expand"
            className="icon-btn"
            onClick={openExpanded}
            title="Expand Camera View"
          >
            <Maximize2 size={13} />
          </button>
        </div>
      </div>

      {isRealPrinter && (
        <div className="camera-controls-bar">
          {(
            [
              ['auto', 'Auto'],
              ['rtsp', 'RTSP ch0_0'],
              ['mjpeg', 'MJPEG :8080'],
              ['webrtc', 'WebRTC :8000'],
              ['snapshot', 'Snapshot'],
            ] as [SourcePreset, string][]
          ).map(([key, label]) => (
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

      {isRealPrinter && showCustomUrl && (
        <form
          className="camera-custom-bar"
          onSubmit={(e) => {
            e.preventDefault();
            void applyCustomUrl(false);
          }}
        >
          <input
            id="inp-custom-cam-url"
            className="input mono"
            value={customUrlInput}
            onChange={(e) => setCustomUrlInput(e.target.value)}
            placeholder={`rtsp://${status.host}:554/ch0_0 or http://${status.host}:8080/?action=stream`}
          />
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={probing || !customUrlInput.trim()}
            onClick={() => void applyCustomUrl(true)}
          >
            Test
          </button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={!customUrlInput.trim()}>
            Apply
          </button>
        </form>
      )}

      <div className="camera-box">
        {renderViewportContent(false)}

        {isRealPrinter && cameraEnabled && (streamState === 'error' || streamState === 'reconnecting') && (
          <div className={`camera-status-overlay ${streamState === 'error' ? 'error' : ''}`}>
            <strong>
              {streamState === 'reconnecting' ? 'Reconnecting to camera...' : 'Camera offline'}
            </strong>
            <span>{streamError || probeReport?.diagnosis || 'Stream unavailable.'}</span>
            {status.cameraUrl && (
              <div className="camera-url-row">
                <code className="camera-url-hint">{status.cameraUrl}</code>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={copyCameraUrl}
                  title="Copy URL for VLC"
                >
                  {copiedUrl ? <Check size={12} /> : <Copy size={12} />}
                </button>
              </div>
            )}
            {probeReport && probeReport.sources.length > 0 && (
              <div className="camera-probe-pills">
                {probeReport.sources.map((src) => (
                  <button
                    key={src.url}
                    type="button"
                    className={`mini-tag ${src.available ? 'ok' : ''}`}
                    title={src.detail || src.url}
                    onClick={() => {
                      setCustomUrlInput(src.url);
                      void printerApi.setCameraConfig(src.url).then((next) => {
                        onStatusUpdate?.(next);
                        setStreamState('connecting');
                        setStreamError(null);
                        setStreamNonce((n) => n + 1);
                      });
                    }}
                  >
                    {src.label}: {src.available ? 'OK' : src.detail || 'OFF'}
                  </button>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={probing}
                onClick={() => void runProbe(true)}
              >
                <RefreshCw size={12} /> {probing ? 'Probing...' : 'Auto-Detect'}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setShowCustomUrl(true)}
              >
                <Link2 size={12} /> Custom URL
              </button>
            </div>
          </div>
        )}

        <div className="camera-overlay">
          <span className="cam-tag">
            <span className={badgeDotClass} />
            {badgeLabel}
          </span>
          <span className="cam-tag">
            C {status.temps.chamber.current.toFixed(0)}°C · LED {status.chamberLedOn ? 'ON' : 'OFF'}
          </span>
        </div>
      </div>

      {expanded && (
        <div className="modal-backdrop" onClick={() => setExpanded(false)}>
          <div className="modal-card wide camera-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <h2>Sermoon M500 Chamber Monitor</h2>
                <span className="mini-tag ok">{badgeLabel}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button className="btn btn-secondary btn-sm" onClick={onToggleLed}>
                  {status.chamberLedOn ? <Lightbulb size={13} /> : <LightbulbOff size={13} />} LED
                </button>
                <button className="btn btn-secondary btn-sm" onClick={() => void handleSnapshot()}>
                  <Camera size={13} /> Snapshot
                </button>
                <button className="icon-btn" onClick={() => setExpanded(false)} aria-label="Close">
                  <X size={16} />
                </button>
              </div>
            </div>
            <div className="camera-modal-body">
              <div className="camera-box camera-box-lg">
                {renderViewportContent(true)}
                <div className="camera-overlay">
                  <span className="cam-tag">
                    <span className={badgeDotClass} />
                    {badgeLabel}
                  </span>
                  <span className="cam-tag">
                    N {status.temps.nozzle.current.toFixed(0)}° · B {status.temps.bed.current.toFixed(0)}° · C{' '}
                    {status.temps.chamber.current.toFixed(0)}°
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

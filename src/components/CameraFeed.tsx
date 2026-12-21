import { useEffect, useRef } from 'react';
import { Camera, Lightbulb, LightbulbOff } from 'lucide-react';
import type { PrinterStatus } from '../types/printer.ts';

interface CameraFeedProps {
  status: PrinterStatus;
  onToggleLed: () => void;
}

export function CameraFeed({ status, onToggleLed }: CameraFeedProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // Live procedural 1080p-style chamber camera visualizer when running Virtual Sermoon M500
  useEffect(() => {
    if (status.cameraUrl) return;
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
  }, [status]);

  const handleSnapshot = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `M500_cam_${Date.now()}.png`;
    a.click();
  };

  return (
    <section className="panel-card">
      <div className="panel-card-header">
        <span className="panel-card-title">1080p Chamber Camera</span>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            id="btn-cam-led"
            className={`icon-btn ${status.chamberLedOn ? 'active' : ''}`}
            onClick={onToggleLed}
            title="Toggle Chamber LED"
            style={{ color: status.chamberLedOn ? '#fde68a' : undefined }}
          >
            {status.chamberLedOn ? <Lightbulb size={14} /> : <LightbulbOff size={14} />}
          </button>
          {!status.cameraUrl && (
            <button className="icon-btn" onClick={handleSnapshot} title="Download Snapshot PNG">
              <Camera size={14} />
            </button>
          )}
        </div>
      </div>

      <div className="camera-box">
        {status.cameraUrl ? (
          <img src="/api/camera/stream" alt="Live Sermoon M500 Chamber Camera" />
        ) : (
          <canvas ref={canvasRef} width={520} height={325} />
        )}
        <div className="camera-overlay">
          <span className="cam-tag">{status.cameraUrl ? 'LIVE MJPEG' : 'SIM 1080p'}</span>
          <span className="cam-tag">
            C {status.temps.chamber.current.toFixed(0)}°C · LED {status.chamberLedOn ? 'ON' : 'OFF'}
          </span>
        </div>
      </div>
    </section>
  );
}

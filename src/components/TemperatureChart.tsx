import { useState } from 'react';
import type { TemperatureHistoryPoint } from '../types/printer.ts';

interface TemperatureChartProps {
  history: TemperatureHistoryPoint[];
}

export function TemperatureChart({ history }: TemperatureChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const w = 480;
  const h = 158;
  const padL = 34;
  const padR = 10;
  const padT = 12;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxTemp = 310;

  const pts =
    history.length >= 2
      ? history
      : [
          { timestamp: 0, nozzle: 24, nozzleTarget: 0, bed: 24, bedTarget: 0, chamber: 24, chamberTarget: 0 },
          { timestamp: 1, nozzle: 24, nozzleTarget: 0, bed: 24, bedTarget: 0, chamber: 24, chamberTarget: 0 },
        ];

  const xAt = (i: number) => padL + (i / (pts.length - 1)) * plotW;
  const yAt = (temp: number) => padT + plotH - (Math.max(0, Math.min(maxTemp, temp)) / maxTemp) * plotH;

  const buildPath = (getter: (p: TemperatureHistoryPoint) => number) =>
    pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(getter(p)).toFixed(1)}`).join(' ');

  const buildAreaPath = (getter: (p: TemperatureHistoryPoint) => number) => {
    const line = buildPath(getter);
    const baseY = (padT + plotH).toFixed(1);
    return `${line} L${xAt(pts.length - 1).toFixed(1)},${baseY} L${xAt(0).toFixed(1)},${baseY} Z`;
  };

  const hoverPt = hoverIdx !== null && pts[hoverIdx] ? pts[hoverIdx] : null;
  const lastIdx = pts.length - 1;
  const latest = pts[lastIdx];

  return (
    <div style={{ position: 'relative' }}>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="temp-chart-svg"
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const rx = ((e.clientX - rect.left) / rect.width) * w;
          const idx = Math.round(((rx - padL) / plotW) * (pts.length - 1));
          if (idx >= 0 && idx < pts.length) setHoverIdx(idx);
        }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id="gradNozzle" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f97316" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#f97316" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="gradBed" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#f59e0b" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="gradChamber" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#06b6d4" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#06b6d4" stopOpacity="0" />
          </linearGradient>
        </defs>

        {[0, 60, 120, 200, 300].map((t) => (
          <g key={t}>
            <line
              x1={padL}
              x2={w - padR}
              y1={yAt(t)}
              y2={yAt(t)}
              stroke="rgba(148,163,184,0.1)"
              strokeDasharray="3 4"
            />
            <text
              x={padL - 5}
              y={yAt(t) + 3.5}
              fill="#64748b"
              fontSize="9.5"
              textAnchor="end"
              fontFamily="JetBrains Mono, monospace"
            >
              {t}°
            </text>
          </g>
        ))}

        {/* Soft area fills */}
        <path d={buildAreaPath((p) => p.nozzle)} fill="url(#gradNozzle)" />
        <path d={buildAreaPath((p) => p.bed)} fill="url(#gradBed)" />
        <path d={buildAreaPath((p) => p.chamber)} fill="url(#gradChamber)" />

        {/* Target dashed lines */}
        <path
          d={buildPath((p) => p.nozzleTarget)}
          fill="none"
          stroke="rgba(249,115,22,0.45)"
          strokeWidth="1.2"
          strokeDasharray="4 3"
        />
        <path
          d={buildPath((p) => p.bedTarget)}
          fill="none"
          stroke="rgba(245,158,11,0.45)"
          strokeWidth="1.2"
          strokeDasharray="4 3"
        />
        <path
          d={buildPath((p) => p.chamberTarget)}
          fill="none"
          stroke="rgba(6,182,212,0.45)"
          strokeWidth="1.2"
          strokeDasharray="4 3"
        />

        {/* Live current curves */}
        <path d={buildPath((p) => p.nozzle)} fill="none" stroke="#f97316" strokeWidth="2.1" strokeLinejoin="round" />
        <path d={buildPath((p) => p.bed)} fill="none" stroke="#f59e0b" strokeWidth="2.1" strokeLinejoin="round" />
        <path d={buildPath((p) => p.chamber)} fill="none" stroke="#06b6d4" strokeWidth="2.1" strokeLinejoin="round" />

        {/* Terminal live dots */}
        <circle cx={xAt(lastIdx)} cy={yAt(latest.nozzle)} r="3" fill="#f97316" />
        <circle cx={xAt(lastIdx)} cy={yAt(latest.bed)} r="3" fill="#f59e0b" />
        <circle cx={xAt(lastIdx)} cy={yAt(latest.chamber)} r="3" fill="#06b6d4" />

        {hoverIdx !== null && (
          <line
            x1={xAt(hoverIdx)}
            x2={xAt(hoverIdx)}
            y1={padT}
            y2={h - padB}
            stroke="rgba(255,255,255,0.28)"
            strokeWidth="1"
          />
        )}

        <text x={padL} y={h - 6} fill="#64748b" fontSize="9" fontFamily="JetBrains Mono, monospace">
          -{pts.length}s
        </text>
        <text x={w - padR} y={h - 6} fill="#64748b" fontSize="9" textAnchor="end" fontFamily="JetBrains Mono, monospace">
          LIVE
        </text>
      </svg>

      {hoverPt && (
        <div
          className="mono"
          style={{
            position: 'absolute',
            top: 8,
            right: 12,
            background: 'rgba(11,14,19,0.92)',
            border: '1px solid var(--border-strong)',
            borderRadius: 5,
            padding: '3px 8px',
            fontSize: 10.5,
            display: 'flex',
            gap: 8,
          }}
        >
          <span style={{ color: '#f97316' }}>N:{hoverPt.nozzle.toFixed(1)}°</span>
          <span style={{ color: '#f59e0b' }}>B:{hoverPt.bed.toFixed(1)}°</span>
          <span style={{ color: '#06b6d4' }}>C:{hoverPt.chamber.toFixed(1)}°</span>
        </div>
      )}
    </div>
  );
}

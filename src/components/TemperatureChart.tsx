import { useState } from 'react';
import type { TemperatureHistoryPoint } from '../types/printer.ts';

interface TemperatureChartProps {
  history: TemperatureHistoryPoint[];
}

export function TemperatureChart({ history }: TemperatureChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const w = 480;
  const h = 152;
  const padL = 34;
  const padR = 10;
  const padT = 10;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxTemp = 310;

  const pts = history.length >= 2 ? history : [
    { timestamp: 0, nozzle: 24, nozzleTarget: 0, bed: 24, bedTarget: 0, chamber: 24, chamberTarget: 0 },
    { timestamp: 1, nozzle: 24, nozzleTarget: 0, bed: 24, bedTarget: 0, chamber: 24, chamberTarget: 0 },
  ];

  const xAt = (i: number) => padL + (i / (pts.length - 1)) * plotW;
  const yAt = (temp: number) => padT + plotH - (Math.max(0, Math.min(maxTemp, temp)) / maxTemp) * plotH;

  const buildPath = (getter: (p: TemperatureHistoryPoint) => number) =>
    pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(getter(p)).toFixed(1)}`).join(' ');

  const hoverPt = hoverIdx !== null && pts[hoverIdx] ? pts[hoverIdx] : null;

  return (
    <div style={{ position: 'relative' }}>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        style={{ width: '100%', height: 'auto', display: 'block', background: '#0e1217', borderRadius: 6, border: '1px solid var(--border)' }}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const rx = ((e.clientX - rect.left) / rect.width) * w;
          const idx = Math.round(((rx - padL) / plotW) * (pts.length - 1));
          if (idx >= 0 && idx < pts.length) setHoverIdx(idx);
        }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        {[0, 60, 120, 200, 300].map((t) => (
          <g key={t}>
            <line x1={padL} x2={w - padR} y1={yAt(t)} y2={yAt(t)} stroke="rgba(148,163,184,0.12)" strokeDasharray="3 3" />
            <text x={padL - 5} y={yAt(t) + 3.5} fill="#6c7c93" fontSize="9.5" textAnchor="end" fontFamily="JetBrains Mono, monospace">
              {t}°
            </text>
          </g>
        ))}

        {/* Target dashed lines */}
        <path d={buildPath((p) => p.nozzleTarget)} fill="none" stroke="rgba(249,115,22,0.45)" strokeWidth="1.2" strokeDasharray="4 3" />
        <path d={buildPath((p) => p.bedTarget)} fill="none" stroke="rgba(245,158,11,0.45)" strokeWidth="1.2" strokeDasharray="4 3" />
        <path d={buildPath((p) => p.chamberTarget)} fill="none" stroke="rgba(6,182,212,0.45)" strokeWidth="1.2" strokeDasharray="4 3" />

        {/* Live current curves */}
        <path d={buildPath((p) => p.nozzle)} fill="none" stroke="#f97316" strokeWidth="2.1" />
        <path d={buildPath((p) => p.bed)} fill="none" stroke="#f59e0b" strokeWidth="2.1" />
        <path d={buildPath((p) => p.chamber)} fill="none" stroke="#06b6d4" strokeWidth="2.1" />

        {hoverIdx !== null && (
          <line x1={xAt(hoverIdx)} x2={xAt(hoverIdx)} y1={padT} y2={h - padB} stroke="rgba(255,255,255,0.28)" strokeWidth="1" />
        )}

        <text x={padL} y={h - 6} fill="#6c7c93" fontSize="9" fontFamily="JetBrains Mono, monospace">-{pts.length}s</text>
        <text x={w - padR} y={h - 6} fill="#6c7c93" fontSize="9" textAnchor="end" fontFamily="JetBrains Mono, monospace">NOW</text>
      </svg>

      {hoverPt && (
        <div
          className="mono"
          style={{
            position: 'absolute',
            top: 8,
            right: 12,
            background: 'rgba(16,19,24,0.9)',
            border: '1px solid var(--border-strong)',
            borderRadius: 4,
            padding: '2px 7px',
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

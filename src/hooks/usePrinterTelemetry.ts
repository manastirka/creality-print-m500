import { useEffect, useRef, useState } from 'react';
import type { PrinterStatus } from '../types/printer.ts';
import { isStandaloneMode, printerApi } from '../services/printerApi.ts';
import { localSimulator } from '../services/localSimulator.ts';

export function usePrinterTelemetry() {
  const [status, setStatus] = useState<PrinterStatus | null>(() =>
    isStandaloneMode() ? localSimulator.getStatus() : null
  );
  const [wsConnected, setWsConnected] = useState(() => isStandaloneMode());
  const retryRef = useRef<number | null>(null);

  useEffect(() => {
    if (isStandaloneMode()) {
      setWsConnected(true);
      const unsub = localSimulator.subscribe((st) => {
        setStatus(st);
      });
      return unsub;
    }

    let closed = false;
    let ws: WebSocket | null = null;

    // Initial HTTP fetch for instant hydration
    printerApi.getStatus().then((st) => {
      if (!closed) setStatus(st);
    }).catch(() => {});

    const connectWs = () => {
      if (closed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);

      ws.onopen = () => {
        if (!closed) setWsConnected(true);
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data as string) as { type: string; data: PrinterStatus };
          if (msg.type === 'status' && !closed) {
            setStatus(msg.data);
          }
        } catch {
          // ignore
        }
      };

      ws.onclose = () => {
        if (!closed) {
          setWsConnected(false);
          retryRef.current = window.setTimeout(connectWs, 2000);
        }
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connectWs();
    return () => {
      closed = true;
      if (retryRef.current) clearTimeout(retryRef.current);
      ws?.close();
    };
  }, []);

  return { status, setStatus, wsConnected };
}

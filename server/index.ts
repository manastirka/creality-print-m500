import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { WebSocketServer, WebSocket } from 'ws';
import type { PrinterAdapter } from './adapters/PrinterAdapter.ts';
import { VirtualM500Adapter } from './adapters/VirtualM500Adapter.ts';
import { CrealityBoxAdapter, formatNetworkError } from './adapters/CrealityBoxAdapter.ts';
import { CrealityWsAdapter } from './adapters/CrealityWsAdapter.ts';
import { MoonrakerAdapter } from './adapters/MoonrakerAdapter.ts';
import { probeHost, scanSubnet } from './scanner.ts';
import {
  inferCameraTransport,
  isValidCameraUrl,
  probeCameraSources,
  probeCustomCameraUrl,
  resolveFfmpegBinary,
} from './utils/cameraProbe.ts';
import { CameraStreamHub, extractJpegFrames } from './utils/cameraStreamManager.ts';
import type { CameraProbeReport, PrinterConnectionConfig, PrinterStatus } from './types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultUploadsDir = path.join(__dirname, 'uploads');

export interface CreatedServer {
  app: express.Express;
  server: http.Server;
  wss: WebSocketServer;
  start(port: number): Promise<number>;
  close(): Promise<void>;
}

export function createPrinterServer(
  uploadsDir = defaultUploadsDir,
  staticDistDir?: string
): CreatedServer {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '25mb' }));

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024 } });
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });
  const cameraHub = new CameraStreamHub();

  let lastBroadcast = 0;
  const broadcast = (status: PrinterStatus, force = false) => {
    const now = Date.now();
    if (!force && now - lastBroadcast < 350) return;
    lastBroadcast = now;
    const payload = JSON.stringify({ type: 'status', data: status });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  };

  let adapter: PrinterAdapter = new VirtualM500Adapter(uploadsDir, (st) => broadcast(st));
  void adapter.connect();

  wss.on('connection', (socket) => {
    socket.send(JSON.stringify({ type: 'status', data: adapter.getStatus() }));
  });

  const handle = (fn: (req: express.Request, res: express.Response) => Promise<void>) => {
    return (req: express.Request, res: express.Response) => {
      fn(req, res).catch((err) => {
        const msg = err instanceof Error ? err.message : 'Internal server error';
        if (!res.headersSent) {
          res.status(400).json({ error: msg });
        }
      });
    };
  };

  app.get('/api/status', (_req, res) => {
    res.json(adapter.getStatus());
  });

  app.post('/api/connect', handle(async (req, res) => {
    const cfg = req.body as PrinterConnectionConfig;
    cameraHub.stop(true);
    await adapter.disconnect();

    let next: PrinterAdapter;
    if (cfg.mode === 'creality_box') {
      next = new CrealityBoxAdapter(
        cfg.host,
        cfg.port || 81,
        cfg.cameraUrl,
        (st) => broadcast(st),
        cfg.ftpPort || 21
      );
    } else if (cfg.mode === 'creality_ws') {
      next = new CrealityWsAdapter(
        cfg.host,
        cfg.port || 9999,
        cfg.cameraUrl,
        (st) => broadcast(st),
        Boolean(cfg.secure),
        cfg.wsPath || ''
      );
    } else if (cfg.mode === 'moonraker') {
      next = new MoonrakerAdapter(cfg.host, cfg.port || 7125, cfg.apiKey, cfg.cameraUrl, (st) => broadcast(st));
    } else {
      next = new VirtualM500Adapter(uploadsDir, (st) => broadcast(st));
    }

    try {
      await next.connect();
      adapter = next;
      broadcast(adapter.getStatus(), true);
      res.json(adapter.getStatus());
    } catch (err) {
      // Restore simulator on failed connection so UI stays usable and report error clearly
      const fallback = new VirtualM500Adapter(uploadsDir, (st) => broadcast(st));
      await fallback.connect();
      adapter = fallback;
      const unwrapped = formatNetworkError(err, 'Connection failed');
      const msg = unwrapped.message.replace(/^Connection failed:\s*/, '');
      const needsHint =
        (cfg.mode === 'creality_ws' || cfg.mode === 'moonraker') &&
        /ECONNREFUSED|fetch failed/i.test(msg);
      throw new Error(
        needsHint
          ? `${msg}. Sermoon M500 uses Creality Legacy Box HTTP (port 81) + FTP (port 21), not WS:9999 or Moonraker:7125 — try "Auto-Detect IP" or "Sermoon / Creality Box (HTTP:81)".`
          : msg
      );
    }
  }));

  app.post('/api/disconnect', handle(async (_req, res) => {
    cameraHub.stop(true);
    await adapter.disconnect();
    broadcast(adapter.getStatus(), true);
    res.json(adapter.getStatus());
  }));

  app.post('/api/scan', handle(async (req, res) => {
    const { subnet } = req.body as { subnet?: string };
    const found = await scanSubnet(subnet);
    res.json({ printers: found });
  }));

  app.post('/api/probe', handle(async (req, res) => {
    const { host, ports } = req.body as { host?: string; ports?: number[] };
    const clean = typeof host === 'string' ? host.trim() : '';
    if (!clean) {
      throw new Error('Provide a non-empty printer IP or hostname.');
    }
    const report = await probeHost(clean, ports ? { ports } : undefined);
    res.json(report);
  }));

  app.post('/api/command', handle(async (req, res) => {
    const { command } = req.body as { command: string };
    const reply = await adapter.sendGcode(command);
    broadcast(adapter.getStatus(), true);
    res.json({ reply, status: adapter.getStatus() });
  }));

  app.post('/api/temperature', handle(async (req, res) => {
    const { target, value } = req.body as { target: 'nozzle' | 'bed' | 'chamber'; value: number };
    await adapter.setTemperature(target, value);
    broadcast(adapter.getStatus(), true);
    res.json(adapter.getStatus());
  }));

  app.post('/api/jog', handle(async (req, res) => {
    const { axis, deltaMm, speedMmS } = req.body as { axis: 'X' | 'Y' | 'Z'; deltaMm: number; speedMmS?: number };
    await adapter.jogAxis(axis, deltaMm, speedMmS);
    broadcast(adapter.getStatus(), true);
    res.json(adapter.getStatus());
  }));

  app.post('/api/home', handle(async (req, res) => {
    const { axes } = req.body as { axes?: 'ALL' | 'XY' | 'Z' };
    await adapter.homeAxes(axes || 'ALL');
    broadcast(adapter.getStatus(), true);
    res.json(adapter.getStatus());
  }));

  app.post('/api/steppers/release', handle(async (_req, res) => {
    await adapter.releaseSteppers();
    broadcast(adapter.getStatus(), true);
    res.json(adapter.getStatus());
  }));

  app.post('/api/extrude', handle(async (req, res) => {
    const { lengthMm, speedMmS } = req.body as { lengthMm: number; speedMmS?: number };
    await adapter.extrudeFilament(lengthMm, speedMmS);
    broadcast(adapter.getStatus(), true);
    res.json(adapter.getStatus());
  }));

  app.post('/api/fans', handle(async (req, res) => {
    const { model, chamber, airPurifier, chamberLed } = req.body as {
      model?: number;
      chamber?: number;
      airPurifier?: boolean;
      chamberLed?: boolean;
    };
    if (model !== undefined) await adapter.setFan('model', model);
    if (chamber !== undefined) await adapter.setFan('chamber', chamber);
    if (airPurifier !== undefined) await adapter.setAirPurifier(airPurifier);
    if (chamberLed !== undefined) await adapter.setChamberLed(chamberLed);
    broadcast(adapter.getStatus(), true);
    res.json(adapter.getStatus());
  }));

  app.post('/api/tuning', handle(async (req, res) => {
    const { speedFactor, flowFactor, zOffset, printAndTurnOff } = req.body as {
      speedFactor?: number;
      flowFactor?: number;
      zOffset?: number;
      printAndTurnOff?: boolean;
    };
    if (speedFactor !== undefined) await adapter.setSpeedFactor(speedFactor);
    if (flowFactor !== undefined) await adapter.setFlowFactor(flowFactor);
    if (zOffset !== undefined) await adapter.setZOffset(zOffset);
    if (printAndTurnOff !== undefined) await adapter.setPrintAndTurnOff(printAndTurnOff);
    broadcast(adapter.getStatus(), true);
    res.json(adapter.getStatus());
  }));

  app.post('/api/leveling/auto', handle(async (_req, res) => {
    await adapter.runAutoLeveling();
    broadcast(adapter.getStatus(), true);
    res.json(adapter.getStatus());
  }));

  app.post('/api/leveling/aux', handle(async (req, res) => {
    const { point } = req.body as { point: 1 | 2 | 3 | null };
    await adapter.runAuxLevelingPoint(point);
    broadcast(adapter.getStatus(), true);
    res.json(adapter.getStatus());
  }));

  app.post('/api/estop', handle(async (_req, res) => {
    await adapter.emergencyStop();
    broadcast(adapter.getStatus(), true);
    res.json(adapter.getStatus());
  }));

  app.post('/api/estop/reset', handle(async (_req, res) => {
    await adapter.resetEmergencyStop();
    broadcast(adapter.getStatus(), true);
    res.json(adapter.getStatus());
  }));

  app.get('/api/files', handle(async (_req, res) => {
    const files = await adapter.listFiles();
    res.json({ files });
  }));

  app.post('/api/files/upload', upload.single('file'), handle(async (req, res) => {
    if (req.file) {
      const saved = await adapter.uploadGcode(req.file.originalname, req.file.buffer);
      res.json({ file: saved });
      return;
    }
    const { fileName, gcode } = req.body as { fileName?: string; gcode?: string };
    if (!fileName || typeof gcode !== 'string') {
      throw new Error('Provide either multipart file upload or JSON { fileName, gcode }.');
    }
    const saved = await adapter.uploadGcode(fileName, Buffer.from(gcode, 'utf8'));
    res.json({ file: saved });
  }));

  app.delete('/api/files/:name', handle(async (req, res) => {
    const nameParam = Array.isArray(req.params.name) ? req.params.name[0] : req.params.name;
    await adapter.deleteFile(nameParam);
    res.json({ ok: true });
  }));

  app.post('/api/print/start', handle(async (req, res) => {
    const { fileName } = req.body as { fileName: string };
    await adapter.startPrint(fileName);
    broadcast(adapter.getStatus(), true);
    res.json(adapter.getStatus());
  }));

  app.post('/api/print/pause', handle(async (_req, res) => {
    await adapter.pausePrint();
    broadcast(adapter.getStatus(), true);
    res.json(adapter.getStatus());
  }));

  app.post('/api/print/resume', handle(async (_req, res) => {
    await adapter.resumePrint();
    broadcast(adapter.getStatus(), true);
    res.json(adapter.getStatus());
  }));

  app.post('/api/print/cancel', handle(async (_req, res) => {
    await adapter.cancelPrint();
    broadcast(adapter.getStatus(), true);
    res.json(adapter.getStatus());
  }));

  app.post('/api/simulator/runout', handle(async (req, res) => {
    const { runout } = req.body as { runout: boolean };
    if (adapter.setRunoutSimulated) {
      await adapter.setRunoutSimulated(Boolean(runout));
    }
    broadcast(adapter.getStatus(), true);
    res.json(adapter.getStatus());
  }));

  app.get('/api/camera/status', handle(async (_req, res) => {
    const st = adapter.getStatus();
    const ff = await resolveFfmpegBinary();
    const hubStatus = cameraHub.getStatus(st.cameraUrl);
    res.json({
      ...hubStatus,
      ffmpegAvailable: ff.available,
      ffmpegPath: ff.path,
      ffmpegBundled: ff.bundled,
    });
  }));

  app.get('/api/camera/probe', handle(async (req, res) => {
    const st = adapter.getStatus();
    const customUrl = typeof req.query.url === 'string' && req.query.url.trim() ? req.query.url.trim() : null;
    if (customUrl) {
      if (!isValidCameraUrl(customUrl)) {
        throw new Error('Camera URL must start with http://, https://, or rtsp://.');
      }
      const ff = await resolveFfmpegBinary();
      const probed = await probeCustomCameraUrl(customUrl);
      const transport = probed.transport === 'none' ? 'mjpeg' : probed.transport;
      const source = {
        transport,
        url: customUrl,
        label: `Custom (${transport.toUpperCase()})`,
        available: probed.available,
        detail: probed.detail,
      };
      const report: CameraProbeReport = {
        host: st.host,
        activeUrl: st.cameraUrl,
        activeTransport: inferCameraTransport(st.cameraUrl),
        ffmpegAvailable: ff.available,
        ffmpegPath: ff.path,
        ffmpegBundled: ff.bundled,
        printerVideoFlag: st.printerVideoFlag ?? null,
        sources: [source],
        recommended: probed.available ? source : null,
        diagnosis: probed.available
          ? `Custom ${transport.toUpperCase()} camera responded (${probed.detail || 'OK'}).`
          : `Custom camera ${customUrl} did not respond (${probed.detail || 'unreachable'}).`,
      };
      res.json(report);
      return;
    }

    if (st.mode === 'simulator') {
      const ff = await resolveFfmpegBinary();
      const report: CameraProbeReport = {
        host: st.host,
        activeUrl: null,
        activeTransport: 'none',
        ffmpegAvailable: ff.available,
        ffmpegPath: ff.path,
        ffmpegBundled: ff.bundled,
        printerVideoFlag: null,
        sources: [],
        recommended: null,
        diagnosis: 'Virtual simulator camera active.',
      };
      res.json(report);
      return;
    }
    const report = await probeCameraSources(st.host, st.cameraUrl, st.printerVideoFlag ?? null);
    res.json(report);
  }));

  app.post('/api/camera/config', handle(async (req, res) => {
    const { cameraUrl } = req.body as { cameraUrl?: string | null };
    const normalized = cameraUrl === null || cameraUrl === undefined || !String(cameraUrl).trim()
      ? null
      : String(cameraUrl).trim();
    if (!isValidCameraUrl(normalized)) {
      throw new Error('Camera URL must start with http://, https://, or rtsp:// (or be null to disable).');
    }
    cameraHub.stop(true);
    adapter.setCameraUrl?.(normalized);
    const updated = adapter.getStatus();
    broadcast(updated, true);
    res.json(updated);
  }));

  app.post('/api/camera/webrtc', handle(async (req, res) => {
    const { offerSdp, url } = req.body as { offerSdp?: string; url?: string };
    if (!offerSdp || typeof offerSdp !== 'string' || !offerSdp.trim()) {
      throw new Error('offerSdp is required.');
    }
    const st = adapter.getStatus();
    const targetUrl = (url && url.trim()) || `http://${st.host}:8000/call/webrtc_local`;
    if (!/^https?:\/\/[^\s]+$/i.test(targetUrl)) {
      throw new Error('WebRTC signaling URL must start with http:// or https://.');
    }

    const encodedOffer = Buffer.from(offerSdp, 'utf8').toString('base64');
    let upstream: Response;
    try {
      upstream = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'plain/text' },
        body: encodedOffer,
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      throw formatNetworkError(err, `WebRTC signaling failed (${targetUrl})`);
    }

    const rawBody = (await upstream.text()).trim();
    if (!upstream.ok || !rawBody) {
      res.status(502).json({ error: `WebRTC signaling returned HTTP ${upstream.status}` });
      return;
    }

    let answerSdp = rawBody;
    if (!answerSdp.startsWith('v=0')) {
      try {
        const decoded = Buffer.from(rawBody, 'base64').toString('utf8').trim();
        if (decoded.startsWith('v=0')) {
          answerSdp = decoded;
        }
      } catch {
        // leave as rawBody
      }
    }

    res.json({ answerSdp, url: targetUrl });
  }));

  app.get('/api/camera/snapshot', handle(async (req, res) => {
    const qUrl = typeof req.query.url === 'string' && req.query.url.trim() ? req.query.url.trim() : null;
    if (qUrl && !isValidCameraUrl(qUrl)) {
      res.status(400).json({ error: 'Camera snapshot URL must start with http://, https://, or rtsp://.' });
      return;
    }
    const url = qUrl || adapter.getStatus().cameraUrl;
    if (!url) {
      res.status(404).json({ error: 'No external camera stream configured.' });
      return;
    }
    const jpeg = await cameraHub.captureSnapshot(url);
    if (!jpeg) {
      res.status(502).json({ error: `Could not capture JPEG snapshot from ${url}.` });
      return;
    }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.send(jpeg);
  }));

  app.get('/api/camera/stream', handle(async (req, res) => {
    const qUrl = typeof req.query.url === 'string' && req.query.url.trim() ? req.query.url.trim() : null;
    if (qUrl && !isValidCameraUrl(qUrl)) {
      res.status(400).json({ error: 'Camera stream URL must start with http://, https://, or rtsp://.' });
      return;
    }
    const url = qUrl || adapter.getStatus().cameraUrl;
    if (!url) {
      res.status(404).json({ error: 'No external camera stream configured.' });
      return;
    }

    const transport = inferCameraTransport(url);
    if (transport === 'rtsp') {
      await cameraHub.attachRtspViewer(url, req, res);
      return;
    }

    if (transport === 'snapshot') {
      await cameraHub.attachSnapshotPollViewer(url, req, res);
      return;
    }

    let upstream: Response;
    try {
      upstream = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    } catch (err) {
      const formatted = formatNetworkError(err, `Camera stream failed (${url})`);
      res.status(502).json({ error: formatted.message });
      return;
    }
    if (!upstream.ok || !upstream.body) {
      res.status(502).json({ error: `Camera stream returned HTTP ${upstream.status}` });
      return;
    }
    const contentType = upstream.headers.get('content-type') || 'multipart/x-mixed-replace';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'no-store');
    const reader = upstream.body.getReader();
    let frameScratch: Buffer = Buffer.alloc(0);
    req_on_close_cleanup(res, () => {
      void reader.cancel();
    });
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (res.writableEnded) break;
      res.write(value);
      // Opportunistically capture latest JPEG frame for /api/camera/snapshot
      if (frameScratch.length < 2 * 1024 * 1024) {
        const combined = frameScratch.length > 0 ? Buffer.concat([frameScratch, Buffer.from(value)]) : Buffer.from(value);
        const { frames, remainder } = extractJpegFrames(combined);
        frameScratch = remainder;
        if (frames.length > 0) {
          cameraHub.recordExternalFrame(url, frames[frames.length - 1]);
        }
      } else {
        frameScratch = Buffer.alloc(0);
      }
    }
    if (!res.writableEnded) res.end();
  }));

  // Optional static UI bundle serving (for standalone Windows/Electron desktop app & production start)
  if (staticDistDir && fs.existsSync(path.join(staticDistDir, 'index.html'))) {
    app.use(express.static(staticDistDir));
    app.get(/^(?!\/api\/|\/ws).*/, (_req, res) => {
      res.sendFile(path.join(staticDistDir, 'index.html'));
    });
  }

  return {
    app,
    server,
    wss,
    start(port: number) {
      return new Promise<number>((resolve) => {
        server.listen(port, '127.0.0.1', () => {
          const addr = server.address();
          const actualPort = typeof addr === 'object' && addr ? addr.port : port;
          console.log(`[M500 Server] Listening on http://127.0.0.1:${actualPort} (WS /ws)`);
          resolve(actualPort);
        });
      });
    },
    async close() {
      cameraHub.shutdown();
      await adapter.disconnect();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function req_on_close_cleanup(res: express.Response, cb: () => void): void {
  res.on('close', cb);
}

// Auto-start when invoked directly via tsx server/index.ts or node dist-server/server.mjs
const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  const port = Number(process.env.PORT || 3001);
  const candidateDist = process.env.M500_DIST_DIR || path.resolve(__dirname, '..', 'dist');
  const distDir = process.env.M500_SERVE_UI === '1' || process.env.NODE_ENV === 'production'
    ? candidateDist
    : undefined;
  const srv = createPrinterServer(defaultUploadsDir, distDir);
  void srv.start(port);
}

import { execFile } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import type { CameraProbeReport, CameraSourceOption, CameraTransport } from '../types.ts';

let cachedFfmpeg: boolean | null = null;

export function resetFfmpegCacheForTest(): void {
  cachedFfmpeg = null;
}

export function inferCameraTransport(url: string | null | undefined): CameraTransport {
  if (!url) return 'none';
  const trimmed = url.trim().toLowerCase();
  if (!trimmed) return 'none';
  if (trimmed.startsWith('rtsp://')) return 'rtsp';
  if (trimmed.includes('/call/webrtc_local')) return 'webrtc';
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return 'mjpeg';
  return 'none';
}

export function isValidCameraUrl(url: string | null | undefined): boolean {
  if (url === null || url === undefined) return true;
  const trimmed = url.trim();
  if (!trimmed) return true;
  return /^(https?|rtsp):\/\/[^\s]+$/i.test(trimmed);
}

export function checkFfmpegAvailable(): Promise<boolean> {
  if (cachedFfmpeg !== null) return Promise.resolve(cachedFfmpeg);
  return new Promise((resolve) => {
    try {
      execFile('ffmpeg', ['-version'], { timeout: 1500 }, (err) => {
        cachedFfmpeg = !err;
        resolve(cachedFfmpeg);
      });
    } catch {
      cachedFfmpeg = false;
      resolve(false);
    }
  });
}

export function probeRtsp(
  host: string,
  port = 554,
  rtspPath = '/ch0_0',
  timeoutMs = 1200
): Promise<{ available: boolean; detail?: string }> {
  const pathPart = rtspPath.startsWith('/') ? rtspPath : `/${rtspPath}`;
  const url = `rtsp://${host}:${port}${pathPart}`;
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let done = false;
    let buf = '';

    const finish = (res: { available: boolean; detail?: string }) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(res);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => {
      socket.write(
        `OPTIONS ${url} RTSP/1.0\r\nCSeq: 1\r\nUser-Agent: CrealityPrintM500\r\n\r\n`
      );
    });
    socket.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      if (buf.includes('\n')) {
        const firstLine = buf.split(/\r?\n/)[0].trim();
        if (/^RTSP\/1\.\d\s+(200|401)\b/i.test(firstLine)) {
          finish({ available: true, detail: firstLine });
        } else {
          finish({ available: false, detail: firstLine || 'Non-RTSP response' });
        }
      }
    });
    socket.once('timeout', () => finish({ available: false, detail: 'Timeout' }));
    socket.once('error', (err: NodeJS.ErrnoException) =>
      finish({ available: false, detail: err.code || err.message })
    );
  });
}

export function probeMjpeg(
  url: string,
  timeoutMs = 1200
): Promise<{ available: boolean; detail?: string }> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (res: { available: boolean; detail?: string }) => {
      if (done) return;
      done = true;
      resolve(res);
    };

    let req: http.ClientRequest;
    try {
      req = http.get(
        url,
        { timeout: timeoutMs, headers: { Connection: 'close' } },
        (res) => {
          const status = res.statusCode || 0;
          const ct = String(res.headers['content-type'] || '');
          const srv = String(res.headers['server'] || '');
          res.destroy();
          if (
            status >= 200 &&
            status < 300 &&
            (/multipart\/x-mixed-replace|image\/jpeg/i.test(ct) || /mjpg|creality/i.test(srv))
          ) {
            finish({ available: true, detail: srv || ct.split(';')[0] });
          } else {
            finish({ available: false, detail: `HTTP ${status}${ct ? ` (${ct.split(';')[0]})` : ''}` });
          }
        }
      );
    } catch (err) {
      finish({ available: false, detail: err instanceof Error ? err.message : 'Invalid URL' });
      return;
    }

    req.on('timeout', () => {
      req.destroy();
      finish({ available: false, detail: 'Timeout' });
    });
    req.on('error', (err: NodeJS.ErrnoException) => {
      finish({ available: false, detail: err.code || err.message });
    });
  });
}

export function probeWebRtcEndpoint(
  host: string,
  port = 8000,
  timeoutMs = 1200
): Promise<{ available: boolean; detail?: string }> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (res: { available: boolean; detail?: string }) => {
      if (done) return;
      done = true;
      resolve(res);
    };

    const req = http.get(
      `http://${host}:${port}/`,
      { timeout: timeoutMs, headers: { Connection: 'close' } },
      (res) => {
        const status = res.statusCode || 0;
        res.destroy();
        if (status > 0 && status < 500) {
          finish({ available: true, detail: `HTTP ${status}` });
        } else {
          finish({ available: false, detail: `HTTP ${status}` });
        }
      }
    );
    req.on('timeout', () => {
      req.destroy();
      finish({ available: false, detail: 'Timeout' });
    });
    req.on('error', (err: NodeJS.ErrnoException) => {
      finish({ available: false, detail: err.code || err.message });
    });
  });
}

export async function probeCameraSources(
  host: string,
  activeUrl: string | null,
  printerVideoFlag: number | null = null,
  ports?: { mjpegPort?: number; rtspPort?: number; webrtcPort?: number }
): Promise<CameraProbeReport> {
  const mjpegPort = ports?.mjpegPort ?? 8080;
  const rtspPort = ports?.rtspPort ?? 554;
  const webrtcPort = ports?.webrtcPort ?? 8000;

  const mjpegUrl = `http://${host}:${mjpegPort}/?action=stream`;
  const rtspUrl = `rtsp://${host}:${rtspPort}/ch0_0`;
  const webrtcUrl = `http://${host}:${webrtcPort}/call/webrtc_local`;

  const [mjpegRes, rtspRes, webrtcRes, ffmpegAvailable] = await Promise.all([
    probeMjpeg(mjpegUrl),
    probeRtsp(host, rtspPort, '/ch0_0'),
    probeWebRtcEndpoint(host, webrtcPort),
    checkFfmpegAvailable(),
  ]);

  const sources: CameraSourceOption[] = [
    {
      transport: 'mjpeg',
      url: mjpegUrl,
      label: `MJPEG (:${mjpegPort})`,
      available: mjpegRes.available,
      detail: mjpegRes.detail,
    },
    {
      transport: 'rtsp',
      url: rtspUrl,
      label: `RTSP (:${rtspPort}/ch0_0)`,
      available: rtspRes.available,
      detail: rtspRes.detail,
    },
    {
      transport: 'webrtc',
      url: webrtcUrl,
      label: `WebRTC (:${webrtcPort})`,
      available: webrtcRes.available,
      detail: webrtcRes.detail,
    },
  ];

  const mjpegOpt = sources[0];
  const rtspOpt = sources[1];
  const webrtcOpt = sources[2];

  let recommended: CameraSourceOption | null = null;
  if (mjpegOpt.available) {
    recommended = mjpegOpt;
  } else if (rtspOpt.available && ffmpegAvailable) {
    recommended = rtspOpt;
  } else if (webrtcOpt.available) {
    recommended = webrtcOpt;
  } else if (rtspOpt.available) {
    recommended = rtspOpt;
  }

  let diagnosis = '';
  if (mjpegOpt.available) {
    diagnosis = `MJPEG stream detected on ${mjpegUrl}. Ready to display directly in browser.`;
  } else if (rtspOpt.available && ffmpegAvailable) {
    diagnosis = `Creality RTSP camera detected on ${rtspUrl}. Ready to stream via ffmpeg bridge.`;
  } else if (rtspOpt.available && !ffmpegAvailable) {
    diagnosis = `Creality RTSP camera detected on ${rtspUrl}, but ffmpeg is not installed in PATH. Install ffmpeg (e.g. "winget install Gyan.FFmpeg") or open ${rtspUrl} in VLC.`;
  } else if (webrtcOpt.available) {
    diagnosis = `Creality WebRTC signaling detected on ${webrtcUrl}. Ready to connect in browser.`;
  } else if (printerVideoFlag === 0) {
    diagnosis = `Printer reports video=0 (camera disabled or not detected by firmware). Check camera cable/setting on the M500 touchscreen.`;
  } else {
    diagnosis = `No camera stream responded on ${host} (checked MJPEG :${mjpegPort}, RTSP :${rtspPort}/ch0_0, WebRTC :${webrtcPort}). Verify the camera is enabled on the M500 touchscreen and not blocked by firewall.`;
  }

  return {
    host,
    activeUrl,
    activeTransport: inferCameraTransport(activeUrl),
    ffmpegAvailable,
    printerVideoFlag,
    sources,
    recommended,
    diagnosis,
  };
}

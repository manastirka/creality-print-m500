import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CameraProbeReport, CameraSourceOption, CameraTransport } from '../types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface ResolvedFfmpeg {
  available: boolean;
  path: string | null;
  bundled: boolean;
}

let cachedFfmpegInfo: ResolvedFfmpeg | null = null;

export function resetFfmpegCacheForTest(): void {
  cachedFfmpegInfo = null;
}

export function inferCameraTransport(url: string | null | undefined): CameraTransport {
  if (!url) return 'none';
  const trimmed = url.trim().toLowerCase();
  if (!trimmed) return 'none';
  if (trimmed.startsWith('rtsp://')) return 'rtsp';
  if (trimmed.includes('/call/webrtc_local') || trimmed.includes('webrtc')) return 'webrtc';
  if (
    trimmed.includes('action=snapshot') ||
    trimmed.includes('/snapshot') ||
    trimmed.includes('/capture') ||
    /\.(jpe?g)(\?|$)/i.test(trimmed)
  ) {
    return 'snapshot';
  }
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return 'mjpeg';
  return 'none';
}

export function isValidCameraUrl(url: string | null | undefined): boolean {
  if (url === null || url === undefined) return true;
  const trimmed = url.trim();
  if (!trimmed) return true;
  return /^(https?|rtsp):\/\/[^\s]+$/i.test(trimmed);
}

function getBundledFfmpegCandidates(): string[] {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const candidates: string[] = [];

  if (process.env.FFMPEG_PATH && process.env.FFMPEG_PATH.trim()) {
    candidates.push(process.env.FFMPEG_PATH.trim());
  }

  const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resPath) {
    candidates.push(
      path.join(resPath, 'bin', exe),
      path.join(resPath, 'ffmpeg', exe),
      path.join(resPath, exe)
    );
  }

  candidates.push(
    path.join(process.cwd(), 'resources', 'bin', exe),
    path.join(process.cwd(), 'bin', exe),
    path.join(__dirname, '..', '..', 'resources', 'bin', exe),
    path.join(__dirname, '..', '..', 'bin', exe),
    path.join(path.dirname(process.execPath), 'resources', 'bin', exe),
    path.join(path.dirname(process.execPath), 'bin', exe)
  );

  return candidates;
}

function getSystemFfmpegCandidates(): string[] {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || '';
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const userProfile = process.env.USERPROFILE || '';
    return [
      localAppData ? path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe') : '',
      'C:\\ffmpeg\\bin\\ffmpeg.exe',
      path.join(programFiles, 'ffmpeg', 'bin', 'ffmpeg.exe'),
      userProfile ? path.join(userProfile, 'scoop', 'shims', 'ffmpeg.exe') : '',
    ].filter(Boolean);
  }
  if (process.platform === 'darwin') {
    return ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'];
  }
  return ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg'];
}

function verifyBinaryExecutable(binPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      execFile(binPath, ['-version'], { timeout: 2000 }, (err) => {
        resolve(!err);
      });
    } catch {
      resolve(false);
    }
  });
}

export async function resolveFfmpegBinary(): Promise<ResolvedFfmpeg> {
  if (cachedFfmpegInfo !== null) return cachedFfmpegInfo;

  // 1. Check bundled / env-configured locations first
  for (const candidate of getBundledFfmpegCandidates()) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        if (await verifyBinaryExecutable(candidate)) {
          cachedFfmpegInfo = { available: true, path: candidate, bundled: true };
          return cachedFfmpegInfo;
        }
      }
    } catch {
      // keep searching
    }
  }

  // 2. Check PATH
  if (await verifyBinaryExecutable('ffmpeg')) {
    cachedFfmpegInfo = { available: true, path: 'ffmpeg', bundled: false };
    return cachedFfmpegInfo;
  }

  // 3. Check well-known OS install locations (helps Windows GUI apps with stripped PATH)
  for (const candidate of getSystemFfmpegCandidates()) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        if (await verifyBinaryExecutable(candidate)) {
          cachedFfmpegInfo = { available: true, path: candidate, bundled: false };
          return cachedFfmpegInfo;
        }
      }
    } catch {
      // ignore
    }
  }

  cachedFfmpegInfo = { available: false, path: null, bundled: false };
  return cachedFfmpegInfo;
}

export async function checkFfmpegAvailable(): Promise<boolean> {
  const info = await resolveFfmpegBinary();
  return info.available;
}

export function probeRtsp(
  host: string,
  port = 554,
  rtspPath = '/ch0_0',
  timeoutMs = 2000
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
  timeoutMs = 2000
): Promise<{ available: boolean; detail?: string }> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (res: { available: boolean; detail?: string }) => {
      if (done) return;
      done = true;
      resolve(res);
    };

    let req: http.ClientRequest;
    const mod = url.toLowerCase().startsWith('https://') ? https : http;
    try {
      req = mod.get(
        url,
        {
          timeout: timeoutMs,
          headers: { Connection: 'close' },
          ...(url.toLowerCase().startsWith('https://') ? { rejectUnauthorized: false } : {}),
        },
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

export function probeSnapshot(
  url: string,
  timeoutMs = 2000
): Promise<{ available: boolean; detail?: string }> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (res: { available: boolean; detail?: string }) => {
      if (done) return;
      done = true;
      resolve(res);
    };

    let req: http.ClientRequest;
    const mod = url.toLowerCase().startsWith('https://') ? https : http;
    try {
      req = mod.get(
        url,
        {
          timeout: timeoutMs,
          headers: { Connection: 'close' },
          ...(url.toLowerCase().startsWith('https://') ? { rejectUnauthorized: false } : {}),
        },
        (res) => {
          const status = res.statusCode || 0;
          const ct = String(res.headers['content-type'] || '');
          if (status < 200 || status >= 300) {
            res.destroy();
            finish({ available: false, detail: `HTTP ${status}` });
            return;
          }
          if (/image\/(jpeg|jpg|png|webp)/i.test(ct)) {
            res.destroy();
            finish({ available: true, detail: ct.split(';')[0] });
            return;
          }
          // Inspect first bytes for JPEG SOI marker
          let peek = Buffer.alloc(0);
          res.on('data', (chunk: Buffer) => {
            peek = Buffer.concat([peek, chunk]);
            if (peek.length >= 3) {
              res.destroy();
              if (peek[0] === 0xff && peek[1] === 0xd8 && peek[2] === 0xff) {
                finish({ available: true, detail: 'image/jpeg' });
              } else {
                finish({ available: false, detail: `HTTP ${status} (${ct.split(';')[0] || 'non-image'})` });
              }
            }
          });
          res.on('end', () => finish({ available: false, detail: 'Empty response' }));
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
  timeoutMs = 2000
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

export async function probeCustomCameraUrl(
  url: string
): Promise<{ transport: CameraTransport; available: boolean; detail?: string }> {
  const transport = inferCameraTransport(url);
  if (transport === 'rtsp') {
    try {
      const parsed = new URL(url);
      const port = parsed.port ? Number(parsed.port) : 554;
      const res = await probeRtsp(parsed.hostname, port, parsed.pathname + parsed.search, 2500);
      return { transport, ...res };
    } catch {
      return { transport, available: false, detail: 'Invalid RTSP URL' };
    }
  }
  if (transport === 'webrtc') {
    try {
      const parsed = new URL(url);
      const port = parsed.port ? Number(parsed.port) : 8000;
      const res = await probeWebRtcEndpoint(parsed.hostname, port, 2500);
      return { transport, ...res };
    } catch {
      return { transport, available: false, detail: 'Invalid WebRTC URL' };
    }
  }
  if (transport === 'snapshot') {
    const res = await probeSnapshot(url, 2500);
    return { transport, ...res };
  }
  if (transport === 'mjpeg') {
    const res = await probeMjpeg(url, 2500);
    return { transport, ...res };
  }
  return { transport: 'none', available: false, detail: 'Unsupported URL scheme' };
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
  const mjpegAltUrl = `http://${host}:${mjpegPort}/webcam/?action=stream`;
  const snapshotUrl = `http://${host}:${mjpegPort}/?action=snapshot`;
  const rtspUrl = `rtsp://${host}:${rtspPort}/ch0_0`;
  const rtspSubUrl = `rtsp://${host}:${rtspPort}/ch0_1`;
  const webrtcUrl = `http://${host}:${webrtcPort}/call/webrtc_local`;

  const [mjpegRes, mjpegAltRes, snapshotRes, rtspRes, rtspSubRes, webrtcRes, ffmpegInfo] =
    await Promise.all([
      probeMjpeg(mjpegUrl),
      probeMjpeg(mjpegAltUrl, 1200),
      probeSnapshot(snapshotUrl, 1400),
      probeRtsp(host, rtspPort, '/ch0_0'),
      probeRtsp(host, rtspPort, '/ch0_1', 1200),
      probeWebRtcEndpoint(host, webrtcPort),
      resolveFfmpegBinary(),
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
    {
      transport: 'snapshot',
      url: snapshotUrl,
      label: `Snapshot (:${mjpegPort})`,
      available: snapshotRes.available,
      detail: snapshotRes.detail,
    },
  ];

  // Append alternate streams only if actually discovered
  if (mjpegAltRes.available && !mjpegRes.available) {
    sources.push({
      transport: 'mjpeg',
      url: mjpegAltUrl,
      label: `MJPEG Webcam (:${mjpegPort})`,
      available: true,
      detail: mjpegAltRes.detail,
    });
  }
  if (rtspSubRes.available && !rtspRes.available) {
    sources.push({
      transport: 'rtsp',
      url: rtspSubUrl,
      label: `RTSP Sub (:${rtspPort}/ch0_1)`,
      available: true,
      detail: rtspSubRes.detail,
    });
  }

  const mjpegOpt = sources.find((s) => s.transport === 'mjpeg' && s.available) || null;
  const rtspOpt = sources.find((s) => s.transport === 'rtsp' && s.available) || null;
  const webrtcOpt = sources.find((s) => s.transport === 'webrtc' && s.available) || null;
  const snapOpt = sources.find((s) => s.transport === 'snapshot' && s.available) || null;

  let recommended: CameraSourceOption | null = null;
  if (mjpegOpt) {
    recommended = mjpegOpt;
  } else if (rtspOpt && ffmpegInfo.available) {
    recommended = rtspOpt;
  } else if (webrtcOpt) {
    recommended = webrtcOpt;
  } else if (snapOpt) {
    recommended = snapOpt;
  } else if (rtspOpt) {
    recommended = rtspOpt;
  }

  let diagnosis = '';
  if (mjpegOpt) {
    diagnosis = `MJPEG stream detected on ${mjpegOpt.url}. Ready to display directly in browser.`;
  } else if (rtspOpt && ffmpegInfo.available) {
    diagnosis = `Creality RTSP camera detected on ${rtspOpt.url}. Ready via ${ffmpegInfo.bundled ? 'bundled' : 'system'} FFmpeg bridge (auto TCP/UDP fallback).`;
  } else if (rtspOpt && !ffmpegInfo.available) {
    diagnosis = `Creality RTSP camera detected on ${rtspOpt.url}, but FFmpeg is not available. Install FFmpeg (e.g. "winget install Gyan.FFmpeg") or open ${rtspOpt.url} in VLC.`;
  } else if (webrtcOpt) {
    diagnosis = `Creality WebRTC signaling detected on ${webrtcOpt.url}. Ready to connect in browser.`;
  } else if (snapOpt) {
    diagnosis = `HTTP JPEG snapshot endpoint detected on ${snapOpt.url}. Ready to stream in live snapshot-poll mode.`;
  } else if (printerVideoFlag === 0) {
    diagnosis = `Printer reports video=0 (camera disabled or not detected by firmware). Check the camera switch & USB/ribbon cable on the Sermoon M500 touchscreen.`;
  } else {
    diagnosis = `No camera stream responded on ${host} (checked MJPEG :${mjpegPort}, RTSP :${rtspPort}/ch0_0, WebRTC :${webrtcPort}, Snapshot :${mjpegPort}). Check that the camera is enabled on the M500 touchscreen, or enter a custom camera URL below.`;
  }

  return {
    host,
    activeUrl,
    activeTransport: inferCameraTransport(activeUrl),
    ffmpegAvailable: ffmpegInfo.available,
    ffmpegPath: ffmpegInfo.path,
    ffmpegBundled: ffmpegInfo.bundled,
    printerVideoFlag,
    sources,
    recommended,
    diagnosis,
  };
}

import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import type express from 'express';
import type { CameraStreamStatus } from '../types.ts';
import { inferCameraTransport, resolveFfmpegBinary } from './cameraProbe.ts';

const BOUNDARY = 'm500frame';
const MAX_FRAME_BUFFER_BYTES = 4 * 1024 * 1024;
const IDLE_SHUTDOWN_MS = 6000;
const FIRST_FRAME_TIMEOUT_MS = 14000;

/**
 * Extract complete JPEG frames (SOI 0xFF 0xD8 .. EOI 0xFF 0xD9) from a raw byte stream.
 * Immune to FFmpeg mpjpeg boundary-tag differences across versions (ffserver vs ffmpeg).
 */
export function extractJpegFrames(buf: Buffer): { frames: Buffer[]; remainder: Buffer } {
  const frames: Buffer[] = [];
  let offset = 0;

  while (offset < buf.length - 1) {
    // Find JPEG SOI: 0xFF 0xD8
    let soi = -1;
    for (let i = offset; i < buf.length - 1; i++) {
      if (buf[i] === 0xff && buf[i + 1] === 0xd8) {
        soi = i;
        break;
      }
    }
    if (soi === -1) {
      // Retain trailing 0xFF in case SOI spans chunk boundary
      return {
        frames,
        remainder: buf[buf.length - 1] === 0xff ? buf.subarray(buf.length - 1) : Buffer.alloc(0),
      };
    }

    // Find matching JPEG EOI: 0xFF 0xD9 after SOI
    let eoi = -1;
    for (let i = soi + 2; i < buf.length - 1; i++) {
      if (buf[i] === 0xff && buf[i + 1] === 0xd9) {
        eoi = i + 2;
        break;
      }
    }
    if (eoi === -1) {
      const rem = buf.subarray(soi);
      return {
        frames,
        remainder: rem.length > MAX_FRAME_BUFFER_BYTES ? Buffer.alloc(0) : rem,
      };
    }

    frames.push(Buffer.from(buf.subarray(soi, eoi)));
    offset = eoi;
  }

  return { frames, remainder: buf.subarray(offset) };
}

function writeMultipartFrame(res: express.Response, jpeg: Buffer): void {
  if (res.writableEnded || res.destroyed) return;
  try {
    res.write(
      `--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`
    );
    res.write(jpeg);
    res.write('\r\n');
  } catch {
    // client disconnected mid-write
  }
}

interface PendingWaiter {
  resolve: (frame: Buffer | null) => void;
  timer: NodeJS.Timeout;
}

/**
 * Shared single-session camera bridge for Creality Sermoon M500.
 *
 * Prevents overloading the printer's embedded WiFi module with duplicate RTSP
 * connections, fixes FFmpeg multipart boundary compatibility, adds automatic
 * RTSP TCP -> UDP transport fallback, caches the latest JPEG frame for instant
 * reconnects & snapshots, and supports live snapshot-polling streams.
 */
export class CameraStreamHub {
  private activeUrl: string | null = null;
  private state: CameraStreamStatus['state'] = 'idle';
  private rtspProtocol: 'tcp' | 'udp' | null = null;
  private ffProc: ChildProcessByStdio<null, Readable, Readable> | null = null;
  private snapTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private viewers = new Set<express.Response>();
  private waiters = new Set<PendingWaiter>();
  private lastFrame: Buffer | null = null;
  private lastFrameAt = 0;
  private frameCount = 0;
  private recentFrameTimes: number[] = [];
  private errorCode: string | null = null;
  private errorMessage: string | null = null;
  private reconnectAttempt = 0;
  private generation = 0;
  private ffmpegPath: string | null = null;
  private ffmpegAvailable = false;
  private ffmpegBundled = false;

  getStatus(configuredUrl: string | null): CameraStreamStatus {
    const now = Date.now();
    this.recentFrameTimes = this.recentFrameTimes.filter((t) => now - t <= 2000);
    const fps = this.recentFrameTimes.length > 0 ? Number((this.recentFrameTimes.length / 2).toFixed(1)) : 0;
    const effectiveUrl = configuredUrl || this.activeUrl;
    return {
      state: effectiveUrl === this.activeUrl ? this.state : 'idle',
      url: effectiveUrl,
      transport: inferCameraTransport(effectiveUrl),
      rtspProtocol: this.rtspProtocol,
      fps,
      frameCount: this.frameCount,
      lastFrameAgeMs: this.lastFrameAt ? now - this.lastFrameAt : null,
      viewerCount: this.viewers.size,
      ffmpegAvailable: this.ffmpegAvailable,
      ffmpegPath: this.ffmpegPath,
      ffmpegBundled: this.ffmpegBundled,
      errorCode: this.errorCode,
      errorMessage: this.errorMessage,
    };
  }

  /** Cache a frame observed during direct MJPEG proxying for snapshot downloads. */
  recordExternalFrame(url: string, jpeg: Buffer): void {
    this.activeUrl = url;
    this.lastFrame = jpeg;
    this.lastFrameAt = Date.now();
    this.frameCount += 1;
    this.recentFrameTimes.push(this.lastFrameAt);
    this.state = 'live';
    this.errorCode = null;
    this.errorMessage = null;
  }

  stop(clearFrames = true): void {
    this.generation += 1;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.snapTimer) {
      clearInterval(this.snapTimer);
      this.snapTimer = null;
    }
    this.killFfmpeg();
    for (const w of this.waiters) {
      clearTimeout(w.timer);
      w.resolve(null);
    }
    this.waiters.clear();
    for (const res of this.viewers) {
      if (!res.writableEnded) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
    }
    this.viewers.clear();
    this.state = 'idle';
    this.rtspProtocol = null;
    this.reconnectAttempt = 0;
    if (clearFrames) {
      this.activeUrl = null;
      this.lastFrame = null;
      this.lastFrameAt = 0;
      this.frameCount = 0;
      this.recentFrameTimes = [];
      this.errorCode = null;
      this.errorMessage = null;
    }
  }

  shutdown(): void {
    this.stop(true);
  }

  private killFfmpeg(): void {
    const proc = this.ffProc;
    this.ffProc = null;
    if (proc && !proc.killed) {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }

  private publishFrame(jpeg: Buffer): void {
    const now = Date.now();
    this.lastFrame = jpeg;
    this.lastFrameAt = now;
    this.frameCount += 1;
    this.recentFrameTimes.push(now);
    this.state = 'live';
    this.errorCode = null;
    this.errorMessage = null;
    this.reconnectAttempt = 0;

    for (const w of this.waiters) {
      clearTimeout(w.timer);
      w.resolve(jpeg);
    }
    this.waiters.clear();

    for (const res of Array.from(this.viewers)) {
      if (res.writableEnded || res.destroyed) {
        this.viewers.delete(res);
        continue;
      }
      writeMultipartFrame(res, jpeg);
    }
  }

  private waitForNextFrame(timeoutMs: number): Promise<Buffer | null> {
    if (this.lastFrame && Date.now() - this.lastFrameAt < 4000) {
      return Promise.resolve(this.lastFrame);
    }
    return new Promise((resolve) => {
      const waiter: PendingWaiter = {
        resolve,
        timer: setTimeout(() => {
          this.waiters.delete(waiter);
          resolve(null);
        }, timeoutMs),
      };
      this.waiters.add(waiter);
    });
  }

  private scheduleIdleCheck(): void {
    if (this.viewers.size > 0) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.viewers.size === 0) {
        this.stop(false);
      }
    }, IDLE_SHUTDOWN_MS);
  }

  /**
   * Serve a live MJPEG response bridged from an RTSP camera (with TCP -> UDP fallback).
   */
  async attachRtspViewer(url: string, req: express.Request, res: express.Response): Promise<void> {
    const ff = await resolveFfmpegBinary();
    this.ffmpegAvailable = ff.available;
    this.ffmpegPath = ff.path;
    this.ffmpegBundled = ff.bundled;

    if (!ff.available || !ff.path) {
      this.activeUrl = url;
      this.state = 'error';
      this.errorCode = 'FFMPEG_MISSING';
      this.errorMessage =
        'RTSP camera requires FFmpeg (bundled or in PATH, e.g. "winget install Gyan.FFmpeg") or open the RTSP URL in VLC.';
      res.status(503).json({
        error: this.errorMessage,
        code: 'FFMPEG_MISSING',
        rtspUrl: url,
      });
      return;
    }

    if (this.activeUrl !== url) {
      this.stop(true);
      this.activeUrl = url;
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    if (!this.ffProc && !this.reconnectTimer) {
      this.startRtspPipeline(url, ff.path, 'tcp', this.generation);
    }

    // Wait for first frame before committing HTTP 200 multipart headers so errors return clean JSON
    const firstFrame = await this.waitForNextFrame(FIRST_FRAME_TIMEOUT_MS);
    if (req.destroyed || res.writableEnded) {
      this.scheduleIdleCheck();
      return;
    }
    if (!firstFrame) {
      res.status(502).json({
        error:
          this.errorMessage ||
          `RTSP camera timed out waiting for frames from ${url} (tried TCP & UDP).`,
        code: this.errorCode || 'RTSP_TIMEOUT',
        rtspUrl: url,
      });
      this.scheduleIdleCheck();
      return;
    }

    res.setHeader('Content-Type', `multipart/x-mixed-replace; boundary=${BOUNDARY}`);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Connection', 'close');

    this.viewers.add(res);
    writeMultipartFrame(res, firstFrame);

    const onClose = () => {
      this.viewers.delete(res);
      this.scheduleIdleCheck();
    };
    res.on('close', onClose);
    req.on('close', onClose);
  }

  private startRtspPipeline(
    url: string,
    ffmpegBin: string,
    protocol: 'tcp' | 'udp',
    gen: number
  ): void {
    if (gen !== this.generation) return;
    this.killFfmpeg();
    this.rtspProtocol = protocol;
    this.state = this.frameCount > 0 ? 'reconnecting' : 'connecting';

    const args = [
      '-hide_banner',
      '-loglevel',
      'warning',
      '-fflags',
      'nobuffer+discardcorrupt',
      '-flags',
      'low_delay',
      '-rtsp_transport',
      protocol,
      '-probesize',
      '500000',
      '-analyzeduration',
      '1000000',
      '-i',
      url,
      '-an',
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      '-q:v',
      '5',
      '-vf',
      'fps=12',
      'pipe:1',
    ];

    let remainder: Buffer = Buffer.alloc(0);
    let stderrBuf = '';
    let gotAnyFrameThisRun = false;

    const proc = spawn(ffmpegBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    this.ffProc = proc;

    const startupGuard = setTimeout(() => {
      if (gen !== this.generation || proc !== this.ffProc || gotAnyFrameThisRun) return;
      stderrBuf += ` Timed out waiting for RTSP ${protocol.toUpperCase()} frames.`;
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, 6500);

    proc.stdout.on('data', (chunk: Buffer) => {
      if (gen !== this.generation) return;
      const combined = remainder.length > 0 ? Buffer.concat([remainder, chunk]) : chunk;
      const { frames, remainder: nextRem } = extractJpegFrames(combined);
      remainder = nextRem;
      for (const frame of frames) {
        if (!gotAnyFrameThisRun) {
          gotAnyFrameThisRun = true;
          clearTimeout(startupGuard);
        }
        this.publishFrame(frame);
      }
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      if (stderrBuf.length < 1024) {
        stderrBuf += chunk.toString('utf8');
      }
    });

    proc.once('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(startupGuard);
      if (gen !== this.generation) return;
      this.ffProc = null;
      this.state = 'error';
      this.errorCode = err.code === 'ENOENT' ? 'FFMPEG_MISSING' : 'RTSP_ERROR';
      this.errorMessage = err.message;
      for (const w of this.waiters) {
        clearTimeout(w.timer);
        w.resolve(null);
      }
      this.waiters.clear();
    });

    proc.once('exit', (code, signal) => {
      clearTimeout(startupGuard);
      if (gen !== this.generation) return;
      if (this.ffProc === proc) this.ffProc = null;

      // If TCP failed before producing a single frame, immediately fall back to UDP!
      if (!gotAnyFrameThisRun && protocol === 'tcp') {
        this.startRtspPipeline(url, ffmpegBin, 'udp', gen);
        return;
      }

      const cleanErr = stderrBuf
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(-2)
        .join(' | ');
      this.errorCode = 'RTSP_DISCONNECTED';
      this.errorMessage =
        cleanErr || `RTSP (${protocol.toUpperCase()}) stream stopped (code=${code ?? signal}).`;

      // If viewers are still watching, auto-reconnect with bounded backoff
      if (this.viewers.size > 0) {
        this.state = 'reconnecting';
        this.reconnectAttempt += 1;
        const delayMs = Math.min(5000, 1200 * this.reconnectAttempt);
        const nextProto: 'tcp' | 'udp' = this.reconnectAttempt % 2 === 1 ? protocol : protocol === 'tcp' ? 'udp' : 'tcp';
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          if (gen === this.generation && this.viewers.size > 0) {
            this.startRtspPipeline(url, ffmpegBin, nextProto, gen);
          }
        }, delayMs);
      } else {
        this.state = 'error';
        for (const w of this.waiters) {
          clearTimeout(w.timer);
          w.resolve(null);
        }
        this.waiters.clear();
      }
    });
  }

  /**
   * Serve a live MJPEG response generated by polling an HTTP JPEG snapshot URL.
   */
  async attachSnapshotPollViewer(url: string, req: express.Request, res: express.Response): Promise<void> {
    if (this.activeUrl !== url) {
      this.stop(true);
      this.activeUrl = url;
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    const fetchOne = async (): Promise<Buffer | null> => {
      try {
        const up = await fetch(url, { signal: AbortSignal.timeout(4000) });
        if (!up.ok) return null;
        const arr = Buffer.from(await up.arrayBuffer());
        if (arr.length > 4 && arr[0] === 0xff && arr[1] === 0xd8) {
          return arr;
        }
        return null;
      } catch {
        return null;
      }
    };

    const first = await fetchOne();
    if (!first) {
      this.state = 'error';
      this.errorCode = 'SNAPSHOT_FAILED';
      this.errorMessage = `Snapshot URL ${url} did not return a valid JPEG frame.`;
      res.status(502).json({ error: this.errorMessage, code: 'SNAPSHOT_FAILED' });
      return;
    }

    res.setHeader('Content-Type', `multipart/x-mixed-replace; boundary=${BOUNDARY}`);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Connection', 'close');

    this.viewers.add(res);
    this.publishFrame(first);

    const gen = this.generation;
    if (!this.snapTimer) {
      let inFlight = false;
      this.snapTimer = setInterval(() => {
        if (gen !== this.generation || this.viewers.size === 0 || inFlight) return;
        inFlight = true;
        void fetchOne()
          .then((frame) => {
            if (frame && gen === this.generation) {
              this.publishFrame(frame);
            }
          })
          .finally(() => {
            inFlight = false;
          });
      }, 350);
    }

    const onClose = () => {
      this.viewers.delete(res);
      this.scheduleIdleCheck();
    };
    res.on('close', onClose);
    req.on('close', onClose);
  }

  /**
   * Return the latest cached JPEG frame or fetch a single JPEG snapshot directly.
   */
  async captureSnapshot(url: string): Promise<Buffer | null> {
    if (this.activeUrl === url && this.lastFrame && Date.now() - this.lastFrameAt < 10_000) {
      return this.lastFrame;
    }

    const transport = inferCameraTransport(url);
    if (transport === 'snapshot') {
      try {
        const up = await fetch(url, { signal: AbortSignal.timeout(5000) });
        if (!up.ok) return null;
        const buf = Buffer.from(await up.arrayBuffer());
        if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
          this.recordExternalFrame(url, buf);
          return buf;
        }
      } catch {
        return null;
      }
      return null;
    }

    if (transport === 'mjpeg') {
      // Grab the first JPEG frame from the MJPEG stream
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const up = await fetch(url, { signal: controller.signal });
        if (!up.ok || !up.body) return null;
        const reader = up.body.getReader();
        let buf: Buffer = Buffer.alloc(0);
        while (buf.length < MAX_FRAME_BUFFER_BYTES) {
          const { value, done } = await reader.read();
          if (done) break;
          buf = Buffer.concat([buf, Buffer.from(value)]);
          const { frames } = extractJpegFrames(buf);
          if (frames.length > 0) {
            void reader.cancel();
            this.recordExternalFrame(url, frames[0]);
            return frames[0];
          }
        }
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
      return null;
    }

    if (transport === 'rtsp') {
      const ff = await resolveFfmpegBinary();
      if (!ff.available || !ff.path) return null;
      if (this.activeUrl !== url) {
        this.stop(true);
        this.activeUrl = url;
      }
      if (!this.ffProc && !this.reconnectTimer) {
        this.startRtspPipeline(url, ff.path, 'tcp', this.generation);
      }
      const frame = await this.waitForNextFrame(8000);
      this.scheduleIdleCheck();
      return frame;
    }

    return null;
  }
}

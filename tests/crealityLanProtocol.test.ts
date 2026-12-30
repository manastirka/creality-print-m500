import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { CrealityBoxAdapter, extractBoxMac } from '../server/adapters/CrealityBoxAdapter.ts';
import { createPrinterServer, type CreatedServer } from '../server/index.ts';
import { probeHost } from '../server/scanner.ts';
import { probeCameraSources, probeRtsp } from '../server/utils/cameraProbe.ts';
import type { HostProbeReport } from '../server/types.ts';

interface MockFtpHandle {
  port: number;
  files: Map<string, Buffer>;
  close(): Promise<void>;
}

async function startMockFtpServer(): Promise<MockFtpHandle> {
  const files = new Map<string, Buffer>([
    ['/mmcblk0p1/creality/gztemp/sample_box.gcode', Buffer.from(';sample\nG28\n')],
  ]);

  const server = net.createServer((ctrl) => {
    let dataServer: net.Server | null = null;
    let pendingSocket: Promise<net.Socket> | null = null;

    const cleanupData = () => {
      try {
        dataServer?.close();
      } catch {
        // ignore
      }
      dataServer = null;
      pendingSocket = null;
    };

    ctrl.write('220 Creality_FTP Mock Ready\r\n');
    let buf = '';
    ctrl.on('data', async (chunk) => {
      buf += chunk.toString('utf8');
      while (true) {
        const idx = buf.indexOf('\n');
        if (idx === -1) break;
        const line = buf.slice(0, idx).replace(/\r$/, '').trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;

        const [rawCmd, ...rest] = line.split(' ');
        const cmd = rawCmd.toUpperCase();
        const arg = rest.join(' ');

        if (cmd === 'USER') {
          ctrl.write('331 Password required\r\n');
        } else if (cmd === 'PASS') {
          ctrl.write('230 Login successful\r\n');
        } else if (cmd === 'TYPE') {
          ctrl.write('200 Type set to I\r\n');
        } else if (cmd === 'QUIT') {
          ctrl.write('221 Goodbye\r\n');
          cleanupData();
          ctrl.end();
        } else if (cmd === 'PASV') {
          cleanupData();
          dataServer = net.createServer();
          pendingSocket = new Promise<net.Socket>((resolve) => {
            dataServer!.once('connection', resolve);
          });
          await new Promise<void>((resolve) => dataServer!.listen(0, '127.0.0.1', resolve));
          const addr = dataServer.address() as net.AddressInfo;
          const p1 = Math.floor(addr.port / 256);
          const p2 = addr.port % 256;
          // Deliberately advertise 0,0,0,0 to verify client connects to configured host
          ctrl.write(`227 Entering Passive Mode (0,0,0,0,${p1},${p2})\r\n`);
        } else if (cmd === 'LIST') {
          if (!pendingSocket) {
            ctrl.write('425 Use PASV first\r\n');
            continue;
          }
          const dir = arg.endsWith('/') ? arg : `${arg}/`;
          ctrl.write('150 Opening ASCII mode data connection\r\n');
          const ds = await pendingSocket;
          const lines: string[] = [];
          for (const [fullPath, data] of files.entries()) {
            if (fullPath.startsWith(dir)) {
              const name = fullPath.slice(dir.length);
              if (!name.includes('/')) {
                lines.push(`-rw-r--r-- 1 root root ${data.length} Dec 29 10:00 ${name}`);
              }
            }
          }
          ds.end(`${lines.join('\r\n')}\r\n`);
          cleanupData();
          ctrl.write('226 Transfer complete\r\n');
        } else if (cmd === 'STOR') {
          if (!pendingSocket) {
            ctrl.write('425 Use PASV first\r\n');
            continue;
          }
          ctrl.write('150 Ready to receive\r\n');
          const ds = await pendingSocket;
          const chunks: Buffer[] = [];
          ds.on('data', (c: Buffer) => chunks.push(c));
          ds.once('end', () => {
            files.set(arg, Buffer.concat(chunks));
            cleanupData();
            ctrl.write('226 Transfer complete\r\n');
          });
        } else if (cmd === 'DELE') {
          if (files.delete(arg)) {
            ctrl.write('250 File deleted\r\n');
          } else {
            ctrl.write('550 File not found\r\n');
          }
        } else {
          ctrl.write('502 Command not implemented\r\n');
        }
      }
    });
    ctrl.on('close', cleanupData);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port,
    files,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function makeCrealityBoxInfo() {
  return {
    opt: 'main',
    fname: 'Info',
    function: 'get',
    ssid: 'CXSWBox-FCEEE6007F34',
    connect: 1,
    model: 'Sermoon M500 ',
    nozzleTemp: 218.5,
    nozzleTemp2: 220,
    bedTemp: 59.2,
    bedTemp2: 60,
    chamberTemp: 41.0,
    chamberTemp2: 45,
    fan: 1,
    led_state: 1,
    curFeedratePct: 110,
    curPosition: 'X:120.5 Y:240.0 Z:12.4',
    autohome: 2,
    printProgress: 34,
    layer: 17,
    TotalLayer: 50,
    printJobTime: 600,
    printLeftTime: 1200,
    print: '/media/mmcblk0p1/creality/gztemp/bracket.gcode',
    state: 1,
    boxVersion: 'V3.04b06',
    modelVersion: 'Marlin M500 v1.2',
  };
}

describe('Creality Sermoon M500 LAN Protocols & Scanner Verification', () => {
  const closers: Array<() => Promise<void>> = [];

  afterAll(async () => {
    for (const close of closers.reverse()) {
      await close();
    }
  });

  it('extracts MAC from mac field or CXSWBox SSID', () => {
    expect(extractBoxMac({ mac: 'a1b2c3d4e5f6' })).toBe('A1:B2:C3:D4:E5:F6');
    expect(extractBoxMac({ ssid: 'CXSWBox-FCEEE6007F34' })).toBe('FC:EE:E6:00:7F:34');
    expect(extractBoxMac({ ssid: 'HomeWiFi' })).toBeUndefined();
  });

  it('connects CrealityBoxAdapter to mock /protocal.csp + passive FTP and executes controls', async () => {
    const receivedQueries: Record<string, string>[] = [];
    const boxServer = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/protocal.csp') {
        const params = Object.fromEntries(url.searchParams.entries());
        if (params.fname === 'Info' && params.opt === 'main' && params.function === 'get') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(makeCrealityBoxInfo()));
          return;
        }
        if (params.fname === 'net' && params.opt === 'iot_conf' && params.function === 'set') {
          receivedQueries.push(params);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 0 }));
          return;
        }
      }
      res.writeHead(404);
      res.end('Not found');
    });
    await new Promise<void>((resolve) => boxServer.listen(0, '127.0.0.1', resolve));
    const boxPort = (boxServer.address() as net.AddressInfo).port;
    const ftp = await startMockFtpServer();

    closers.push(
      () => ftp.close(),
      () => new Promise<void>((resolve) => boxServer.close(() => resolve()))
    );

    const adapter = new CrealityBoxAdapter('127.0.0.1', boxPort, undefined, undefined, ftp.port);
    await adapter.connect();
    try {
      const st = adapter.getStatus();
      expect(st.mode).toBe('creality_box');
      expect(st.connected).toBe(true);
      expect(st.model).toBe('Sermoon M500');
      expect(st.macAddress).toBe('FC:EE:E6:00:7F:34');
      expect(st.firmware).toContain('V3.04b06');
      expect(st.temps.nozzle).toEqual({ current: 218.5, target: 220 });
      expect(st.temps.bed).toEqual({ current: 59.2, target: 60 });
      expect(st.temps.chamber).toEqual({ current: 41, target: 45 });
      expect(st.position).toEqual({ x: 120.5, y: 240, z: 12.4, e: 0 });
      expect(st.fans.model).toBe(100);
      expect(st.chamberLedOn).toBe(true);
      expect(st.speedFactor).toBe(110);
      expect(st.state).toBe('PRINTING');
      expect(st.job.fileName).toBe('bracket.gcode');

      // Initial ReqPrinterPara=1 refresh was requested on connect
      expect(receivedQueries.some((q) => q.ReqPrinterPara === '1')).toBe(true);

      await adapter.setTemperature('nozzle', 240);
      await adapter.setTemperature('bed', 80);
      await adapter.setTemperature('chamber', 55);
      await adapter.setFan('model', 0);
      await adapter.setChamberLed(false);
      await adapter.homeAxes('XY');
      await adapter.jogAxis('Z', 10);
      await adapter.sendGcode('M105');
      await adapter.pausePrint();
      await adapter.resumePrint();
      await adapter.cancelPrint();

      expect(receivedQueries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ nozzleTemp2: '240' }),
          expect.objectContaining({ bedTemp2: '80' }),
          expect.objectContaining({ chamberTemp2: '55' }),
          expect.objectContaining({ fan: '0' }),
          expect.objectContaining({ led: '0' }),
          expect.objectContaining({ gcodeCmd: 'G28 X0 Y0' }),
          expect.objectContaining({ gcodeCmd: 'G91\nG0 Z10 F3600\nG90' }),
          expect.objectContaining({ gcodeCmd: 'M105' }),
          expect.objectContaining({ pause: '1' }),
          expect.objectContaining({ pause: '0' }),
          expect.objectContaining({ stop: '1' }),
        ])
      );

      // Verify passive FTP list / upload / delete
      const initialFiles = await adapter.listFiles();
      expect(initialFiles.some((f) => f.name === 'sample_box.gcode')).toBe(true);

      const uploaded = await adapter.uploadGcode('test:part.gcode', Buffer.from(';uploaded\n'));
      expect(uploaded.name).toBe('testpart.gcode');
      expect((await adapter.listFiles()).some((f) => f.name === 'testpart.gcode')).toBe(true);

      await adapter.deleteFile('testpart.gcode');
      expect((await adapter.listFiles()).some((f) => f.name === 'testpart.gcode')).toBe(false);
    } finally {
      await adapter.disconnect();
    }
  });

  it('connects via /api/connect (creality_box) and returns structured /api/probe diagnostics', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm500-box-api-'));
    const srv: CreatedServer = createPrinterServer(tmpDir);
    const apiPort = await srv.start(0);
    const boxServer = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/protocal.csp') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(
            url.searchParams.get('fname') === 'Info' ? makeCrealityBoxInfo() : { error: 0 }
          )
        );
        return;
      }
      res.writeHead(404);
      res.end('nope');
    });
    await new Promise<void>((resolve) => boxServer.listen(0, '127.0.0.1', resolve));
    const boxPort = (boxServer.address() as net.AddressInfo).port;

    closers.push(async () => {
      await srv.close();
      await new Promise<void>((resolve) => boxServer.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const connRes = await fetch(`http://127.0.0.1:${apiPort}/api/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'creality_box', host: '127.0.0.1', port: boxPort }),
    });
    expect(connRes.ok).toBe(true);
    const connJson = (await connRes.json()) as { mode: string; model: string; connected: boolean };
    expect(connJson.mode).toBe('creality_box');
    expect(connJson.model).toBe('Sermoon M500');
    expect(connJson.connected).toBe(true);

    const probeRes = await fetch(`http://127.0.0.1:${apiPort}/api/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: '127.0.0.1', ports: [boxPort] }),
    });
    expect(probeRes.ok).toBe(true);
    const report = (await probeRes.json()) as HostProbeReport;
    expect(report.host).toBe('127.0.0.1');
    expect(report.openPorts.some((p) => p.port === boxPort)).toBe(true);
    expect(typeof report.diagnosis).toBe('string');
  });

  it('does NOT mislabel non-Creality TCP listener on port 9999 as Creality OS Printer', async () => {
    const fakeServer = http.createServer((_req, res) => {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not a printer');
    });
    let listening = false;
    try {
      await new Promise<void>((resolve, reject) => {
        fakeServer.once('error', reject);
        fakeServer.listen(9999, '127.0.0.1', () => {
          listening = true;
          resolve();
        });
      });
    } catch {
      return; // skip if port 9999 is already bound on test host
    }
    try {
      const report = await probeHost('127.0.0.1', { ports: [9999], timeoutMs: 400 });
      expect(report.recommended).toBeNull();
      expect(report.candidates.length).toBe(0);
      expect(report.openPorts[0]?.port).toBe(9999);
      expect(report.openPorts[0]?.service).toMatch(/Non-Creality/i);
    } finally {
      if (listening) {
        await new Promise<void>((resolve) => fakeServer.close(() => resolve()));
      }
    }
  });

  it('verifies Creality Box (port 8080), Creality WS (port 9999), and Moonraker (port 7125)', async () => {
    const box8080 = http.createServer((req, res) => {
      if ((req.url || '').startsWith('/protocal.csp')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(makeCrealityBoxInfo()));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const mr7125 = http.createServer((req, res) => {
      if (req.url === '/printer/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            result: {
              hostname: 'm500-klipper',
              software_version: 'v0.12.0-100',
              state: 'ready',
            },
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const wsHttp9999 = http.createServer();
    const wss9999 = new WebSocketServer({ server: wsHttp9999 });
    wss9999.on('connection', (sock) => {
      sock.send(JSON.stringify({ model: 'K1 Max', nozzleTemp: 25, bedTemp0: 24, state: 0 }));
    });

    const tryListen = (srv: http.Server, port: number) =>
      new Promise<boolean>((resolve) => {
        srv.once('error', () => resolve(false));
        srv.listen(port, '127.0.0.1', () => resolve(true));
      });

    const ok8080 = await tryListen(box8080, 8080);
    const ok7125 = await tryListen(mr7125, 7125);
    const ok9999 = await tryListen(wsHttp9999, 9999);

    try {
      const ports: number[] = [];
      if (ok8080) ports.push(8080);
      if (ok7125) ports.push(7125);
      if (ok9999) ports.push(9999);
      if (ports.length === 0) return;

      const report = await probeHost('127.0.0.1', { ports, timeoutMs: 500 });
      if (ok8080) {
        expect(
          report.candidates.some(
            (c) => c.mode === 'creality_box' && c.port === 8080 && c.verified && c.model === 'Sermoon M500'
          )
        ).toBe(true);
        expect(report.recommended?.mode).toBe('creality_box');
      }
      if (ok7125) {
        expect(
          report.candidates.some(
            (c) => c.mode === 'moonraker' && c.port === 7125 && c.verified && c.model === 'm500-klipper'
          )
        ).toBe(true);
      }
      if (ok9999) {
        expect(
          report.candidates.some(
            (c) => c.mode === 'creality_ws' && c.port === 9999 && c.verified && c.model === 'K1 Max'
          )
        ).toBe(true);
      }
    } finally {
      wss9999.close();
      if (ok8080) await new Promise<void>((r) => box8080.close(() => r()));
      if (ok7125) await new Promise<void>((r) => mr7125.close(() => r()));
      if (ok9999) await new Promise<void>((r) => wsHttp9999.close(() => r()));
    }
  });
});

describe('Local Simulator offline checks', () => {
  it('verifies creality_box offline handling via probeHost on closed port', async () => {
    const tmp = net.createServer();
    await new Promise<void>((r) => tmp.listen(0, '127.0.0.1', r));
    const closedPort = (tmp.address() as net.AddressInfo).port;
    await new Promise<void>((r) => tmp.close(() => r()));

    const report = await probeHost('127.0.0.1', { ports: [closedPort], timeoutMs: 300 });
    expect(report.reachable).toBe(true);
    expect(report.openPorts.length).toBe(0);
    expect(report.closedPorts).toEqual([closedPort]);
    expect(report.diagnosis).toMatch(/refused/i);
  });
});

describe('Camera Probe, MJPEG Stream, RTSP (ch0_0), and WebRTC Signaling', () => {
  it('detects RTSP /ch0_0 server via probeRtsp and probeCameraSources', async () => {
    const rtspServer = net.createServer((sock) => {
      sock.once('data', (buf) => {
        const req = buf.toString('utf8');
        if (req.startsWith('OPTIONS ') && req.includes('/ch0_0')) {
          sock.write('RTSP/1.0 200 OK\r\nCSeq: 1\r\nPublic: OPTIONS, DESCRIBE, SETUP, PLAY\r\n\r\n');
        } else {
          sock.write('RTSP/1.0 404 Not Found\r\n\r\n');
        }
        sock.end();
      });
    });
    await new Promise<void>((r) => rtspServer.listen(0, '127.0.0.1', r));
    const rtspPort = (rtspServer.address() as net.AddressInfo).port;

    try {
      const single = await probeRtsp('127.0.0.1', rtspPort, '/ch0_0', 800);
      expect(single.available).toBe(true);
      expect(single.detail).toContain('200 OK');

      const report = await probeCameraSources('127.0.0.1', null, 1, {
        mjpegPort: 1,
        rtspPort,
        webrtcPort: 1,
      });
      expect(report.sources.some((s) => s.transport === 'rtsp' && s.available)).toBe(true);
      expect(report.recommended?.transport).toBe('rtsp');
      expect(report.recommended?.url).toBe(`rtsp://127.0.0.1:${rtspPort}/ch0_0`);
    } finally {
      await new Promise<void>((r) => rtspServer.close(() => r()));
    }
  });

  it('proxies MJPEG frames, updates camera config, and exchanges Base64 WebRTC SDP', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm500-cam-api-'));
    const srv: CreatedServer = createPrinterServer(tmpDir);
    const apiPort = await srv.start(0);

    const mjpegServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame' });
      res.write('--frame\r\nContent-Type: image/jpeg\r\n\r\nFAKEJPEG');
      res.end('\r\n--frame--\r\n');
    });
    await new Promise<void>((r) => mjpegServer.listen(0, '127.0.0.1', r));
    const mjpegPort = (mjpegServer.address() as net.AddressInfo).port;

    let receivedBase64Offer = '';
    const webrtcServer = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/call/webrtc_local') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          receivedBase64Offer = Buffer.concat(chunks).toString('utf8');
          const fakeAnswer = 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=CrealityMock\r\n';
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(Buffer.from(fakeAnswer, 'utf8').toString('base64'));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => webrtcServer.listen(0, '127.0.0.1', r));
    const webrtcPort = (webrtcServer.address() as net.AddressInfo).port;

    try {
      const mjpegUrl = `http://127.0.0.1:${mjpegPort}/?action=stream`;
      const cfgRes = await fetch(`http://127.0.0.1:${apiPort}/api/camera/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cameraUrl: mjpegUrl }),
      });
      expect(cfgRes.ok).toBe(true);
      const cfgSt = (await cfgRes.json()) as { cameraUrl: string | null; cameraTransport?: string };
      expect(cfgSt.cameraUrl).toBe(mjpegUrl);
      expect(cfgSt.cameraTransport).toBe('mjpeg');

      const streamRes = await fetch(`http://127.0.0.1:${apiPort}/api/camera/stream`);
      expect(streamRes.ok).toBe(true);
      expect(streamRes.headers.get('content-type')).toContain('multipart/x-mixed-replace');
      const streamText = await streamRes.text();
      expect(streamText).toContain('FAKEJPEG');

      const badCfg = await fetch(`http://127.0.0.1:${apiPort}/api/camera/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cameraUrl: 'file:///etc/passwd' }),
      });
      expect(badCfg.ok).toBe(false);

      const offerSdp = 'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=Offer\r\n';
      const webrtcRes = await fetch(`http://127.0.0.1:${apiPort}/api/camera/webrtc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          offerSdp,
          url: `http://127.0.0.1:${webrtcPort}/call/webrtc_local`,
        }),
      });
      expect(webrtcRes.ok).toBe(true);
      expect(Buffer.from(receivedBase64Offer, 'base64').toString('utf8')).toBe(offerSdp);
      const webrtcJson = (await webrtcRes.json()) as { answerSdp: string };
      expect(webrtcJson.answerSdp).toContain('s=CrealityMock');
    } finally {
      await srv.close();
      await new Promise<void>((r) => mjpegServer.close(() => r()));
      await new Promise<void>((r) => webrtcServer.close(() => r()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('extracts fragmented JPEG frames and serves /api/camera/status, /api/camera/snapshot, and snapshot-poll MJPEG', async () => {
    const { extractJpegFrames } = await import('../server/utils/cameraStreamManager.ts');
    const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const partA = Buffer.concat([Buffer.from('noise'), fakeJpeg.subarray(0, 6)]);
    const partB = Buffer.concat([fakeJpeg.subarray(6), fakeJpeg, Buffer.from([0xff])]);

    const r1 = extractJpegFrames(partA);
    expect(r1.frames.length).toBe(0);
    const r2 = extractJpegFrames(Buffer.concat([r1.remainder, partB]));
    expect(r2.frames.length).toBe(2);
    expect(r2.frames[0].equals(fakeJpeg)).toBe(true);
    expect(r2.frames[1].equals(fakeJpeg)).toBe(true);
    expect(r2.remainder.length).toBe(1);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm500-snap-api-'));
    const srv: CreatedServer = createPrinterServer(tmpDir);
    const apiPort = await srv.start(0);

    const snapServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      res.end(fakeJpeg);
    });
    await new Promise<void>((r) => snapServer.listen(0, '127.0.0.1', r));
    const snapPort = (snapServer.address() as net.AddressInfo).port;

    try {
      const snapUrl = `http://127.0.0.1:${snapPort}/?action=snapshot`;

      // Custom URL probe should detect snapshot endpoint
      const probeRes = await fetch(
        `http://127.0.0.1:${apiPort}/api/camera/probe?url=${encodeURIComponent(snapUrl)}`
      );
      expect(probeRes.ok).toBe(true);
      const probeJson = (await probeRes.json()) as {
        recommended: { transport: string; url: string } | null;
      };
      expect(probeJson.recommended?.transport).toBe('snapshot');
      expect(probeJson.recommended?.url).toBe(snapUrl);

      // Configure camera to snapshot URL
      const cfgRes = await fetch(`http://127.0.0.1:${apiPort}/api/camera/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cameraUrl: snapUrl }),
      });
      expect(cfgRes.ok).toBe(true);

      // /api/camera/snapshot returns raw JPEG bytes
      const jpgRes = await fetch(`http://127.0.0.1:${apiPort}/api/camera/snapshot`);
      expect(jpgRes.ok).toBe(true);
      expect(jpgRes.headers.get('content-type')).toBe('image/jpeg');
      const jpgBuf = Buffer.from(await jpgRes.arrayBuffer());
      expect(jpgBuf.equals(fakeJpeg)).toBe(true);

      // /api/camera/status returns structured stream metadata
      const statusRes = await fetch(`http://127.0.0.1:${apiPort}/api/camera/status`);
      expect(statusRes.ok).toBe(true);
      const statusJson = (await statusRes.json()) as {
        transport: string;
        frameCount: number;
        state: string;
      };
      expect(statusJson.transport).toBe('snapshot');
      expect(statusJson.frameCount).toBeGreaterThanOrEqual(1);
    } finally {
      await srv.close();
      await new Promise<void>((r) => snapServer.close(() => r()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

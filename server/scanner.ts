import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import WebSocket from 'ws';
import type { DiscoveredPrinter, HostProbeReport, PortProbeResult } from './types.ts';
import { extractBoxMac, isCrealityBoxPayload } from './adapters/CrealityBoxAdapter.ts';
import { discoverMdnsPrinters } from './mdnsDiscovery.ts';
import { probeFtpBanner } from './utils/simpleFtp.ts';
import { probeRtsp } from './utils/cameraProbe.ts';

export const DEFAULT_PROBE_PORTS = [81, 80, 443, 9999, 7125, 4408, 4409, 8080, 554, 21, 5000, 18188, 8000];
const SUBNET_PREFLIGHT_PORTS = [81, 9999, 7125, 4408, 80];

const CREALITY_WS_TELEMETRY_KEYS = [
  'nozzleTemp',
  'bedTemp0',
  'boxTemp',
  'curPosition',
  'model',
  'modelName',
  'hostname',
  'state',
  'printProgress',
  'lightSw',
];

interface CrealityOsInfo {
  model: string;
  mac: string;
  version?: string;
  wssPort?: number;
  videoPort?: number;
  secure: boolean;
}

interface TcpResult {
  status: 'open' | 'refused' | 'timeout';
  latencyMs: number | null;
}

export function probeTcpDetailed(host: string, port: number, timeoutMs = 450): Promise<TcpResult> {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = new net.Socket();
    let done = false;

    const finish = (res: TcpResult) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(res);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish({ status: 'open', latencyMs: Date.now() - start }));
    socket.once('timeout', () => finish({ status: 'timeout', latencyMs: null }));
    socket.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ECONNREFUSED' || err.code === 'ECONNRESET') {
        finish({ status: 'refused', latencyMs: Date.now() - start });
      } else {
        finish({ status: 'timeout', latencyMs: null });
      }
    });
    socket.connect(port, host);
  });
}

function httpGetText(
  url: string,
  timeoutMs = 1300,
  insecureTls = false,
  maxBytes = 64 * 1024
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string } | null> {
  return new Promise((resolve) => {
    const isHttps = url.startsWith('https://');
    const mod = isHttps ? https : http;
    let settled = false;
    const finish = (val: { status: number; headers: http.IncomingHttpHeaders; body: string } | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const req = mod.get(
      url,
      {
        timeout: timeoutMs,
        headers: { Connection: 'close' },
        ...(isHttps && insecureTls ? { rejectUnauthorized: false } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size <= maxBytes) chunks.push(chunk);
          else {
            res.destroy();
            finish({
              status: res.statusCode || 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            });
          }
        });
        res.on('end', () => {
          finish({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', () => finish(null));
      }
    );
    req.on('timeout', () => {
      req.destroy();
      finish(null);
    });
    req.on('error', () => finish(null));
  });
}

function formatMac(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const hex = trimmed.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  if (hex.length === 12) return hex.match(/.{2}/g)!.join(':');
  return trimmed;
}

async function verifyCrealityBox(
  host: string,
  port: number,
  latencyMs: number,
  timeoutMs = 1500
): Promise<DiscoveredPrinter | null> {
  const res = await httpGetText(
    `http://${host}:${port}/protocal.csp?fname=Info&opt=main&function=get`,
    timeoutMs
  );
  if (!res || res.status < 200 || res.status >= 300 || !res.body) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    return null;
  }
  if (!isCrealityBoxPayload(parsed)) return null;

  const model =
    typeof parsed.model === 'string' && parsed.model.trim()
      ? parsed.model.trim()
      : 'Creality Legacy Box Printer';
  const mac = extractBoxMac(parsed);
  const firmwareParts = [
    typeof parsed.boxVersion === 'string' ? parsed.boxVersion.trim() : '',
    typeof parsed.modelVersion === 'string' ? parsed.modelVersion.trim() : '',
  ].filter(Boolean);

  return {
    host,
    port,
    mode: 'creality_box',
    label: `${model} (Creality Box)`,
    latencyMs,
    verified: true,
    model,
    mac,
    firmware: firmwareParts.join(' · ') || undefined,
    cameraUrl: `http://${host}:8080/?action=stream`,
  };
}

async function verifyCrealityOsInfo(
  host: string,
  secure: boolean,
  timeoutMs = 1500
): Promise<CrealityOsInfo | null> {
  const url = secure ? `https://${host}:443/info` : `http://${host}:80/info`;
  const res = await httpGetText(url, timeoutMs, secure);
  if (!res || res.status !== 200 || !res.body) return null;
  try {
    const data = JSON.parse(res.body) as Record<string, unknown>;
    if (typeof data.model !== 'string' || typeof data.mac !== 'string') return null;
    if (!data.model.trim() || !data.mac.trim()) return null;
    const wssPort = typeof data.wssPort === 'number' && data.wssPort > 0 ? data.wssPort : undefined;
    const videoPort = typeof data.videoPort === 'number' && data.videoPort > 0 ? data.videoPort : undefined;
    return {
      model: data.model.trim(),
      mac: formatMac(data.mac) || data.mac.trim(),
      version: typeof data.version === 'string' ? data.version.trim() : undefined,
      wssPort,
      videoPort,
      secure,
    };
  } catch {
    return null;
  }
}

async function verifyCrealityWs(
  host: string,
  port: number,
  latencyMs: number,
  info?: CrealityOsInfo | null,
  secure = false,
  wsPath = ''
): Promise<DiscoveredPrinter | null> {
  const normalizedPath = wsPath ? (wsPath.startsWith('/') ? wsPath : `/${wsPath}`) : '';
  const url = `${secure ? 'wss' : 'ws'}://${host}:${port}${normalizedPath}`;

  const result = await new Promise<{
    opened: boolean;
    crealityMatched: boolean;
    model?: string;
    mac?: string;
    firmware?: string;
  }>((resolve) => {
    let done = false;
    let opened = false;
    let frameTimer: NodeJS.Timeout | null = null;
    let ws: WebSocket | null = null;

    const finish = (out: {
      opened: boolean;
      crealityMatched: boolean;
      model?: string;
      mac?: string;
      firmware?: string;
    }) => {
      if (done) return;
      done = true;
      if (frameTimer) clearTimeout(frameTimer);
      try {
        ws?.terminate();
      } catch {
        // ignore
      }
      resolve(out);
    };

    try {
      ws = new WebSocket(url, {
        handshakeTimeout: 1000,
        ...(secure ? { rejectUnauthorized: false } : {}),
      });
    } catch {
      resolve({ opened: false, crealityMatched: false });
      return;
    }

    ws.once('open', () => {
      opened = true;
      frameTimer = setTimeout(() => {
        finish({ opened: true, crealityMatched: Boolean(info) });
      }, 650);
    });

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString()) as Record<string, unknown>;
        if (!msg || typeof msg !== 'object') return;
        const matched = CREALITY_WS_TELEMETRY_KEYS.some((k) => k in msg);
        if (matched) {
          const model =
            (typeof msg.model === 'string' && msg.model.trim()) ||
            (typeof msg.modelName === 'string' && msg.modelName.trim()) ||
            (typeof msg.hostname === 'string' && msg.hostname.trim()) ||
            undefined;
          const mac = typeof msg.mac === 'string' ? formatMac(msg.mac) : undefined;
          const firmware = typeof msg.modelVersion === 'string' ? msg.modelVersion.trim() : undefined;
          finish({ opened: true, crealityMatched: true, model, mac, firmware });
        }
      } catch {
        // ignore non-JSON frames
      }
    });

    ws.once('error', () => finish({ opened: false, crealityMatched: false }));
    ws.once('close', () => finish({ opened, crealityMatched: Boolean(info) }));
  });

  if (!result.opened) return null;

  const verified = Boolean(info || result.crealityMatched);
  const model = result.model || info?.model;
  const mac = result.mac || info?.mac;
  const firmware = result.firmware || info?.version;

  return {
    host,
    port,
    mode: 'creality_ws',
    label: verified
      ? `${model || 'Creality OS Printer'} (${secure ? 'WSS' : 'WS'}:${port})`
      : `Unverified WebSocket (${host}:${port}) — NOT confirmed Creality`,
    latencyMs,
    verified,
    model,
    mac,
    firmware,
    secure: secure || undefined,
    wsPath: normalizedPath || undefined,
    cameraUrl: `http://${host}:8080/?action=stream`,
  };
}

async function verifyMoonraker(
  host: string,
  port: number,
  latencyMs: number,
  timeoutMs = 1500
): Promise<DiscoveredPrinter | null> {
  const res = await httpGetText(`http://${host}:${port}/printer/info`, timeoutMs);
  if (!res || res.status !== 200 || !res.body) return null;
  try {
    const data = JSON.parse(res.body) as {
      result?: { software_version?: string; klipper_path?: string; state?: string; hostname?: string };
    };
    const r = data?.result;
    if (!r || (!r.software_version && !r.klipper_path && !r.state)) return null;
    const hostname = typeof r.hostname === 'string' && r.hostname.trim() ? r.hostname.trim() : undefined;
    const firmware = typeof r.software_version === 'string' ? r.software_version.trim() : undefined;
    return {
      host,
      port,
      mode: 'moonraker',
      label: hostname ? `${hostname} (Moonraker)` : `Moonraker / Klipper (${host}:${port})`,
      latencyMs,
      verified: true,
      model: hostname,
      firmware,
      cameraUrl: `http://${host}/webcam/?action=stream`,
    };
  } catch {
    return null;
  }
}

async function verifyOctoPrint(host: string, port: number, timeoutMs = 1200): Promise<string | null> {
  const res = await httpGetText(`http://${host}:${port}/api/version`, timeoutMs);
  if (!res || res.status !== 200 || !res.body) return null;
  try {
    const data = JSON.parse(res.body) as { server?: string; api?: string };
    if (data.server && data.api) return `OctoPrint ${data.server}`;
    return null;
  } catch {
    return null;
  }
}

function verifyCameraHttp(host: string, port: number, timeoutMs = 900): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (val: string | null) => {
      if (done) return;
      done = true;
      resolve(val);
    };

    const req = http.get(
      `http://${host}:${port}/?action=stream`,
      { timeout: timeoutMs, headers: { Connection: 'close' } },
      (res) => {
        const ct = String(res.headers['content-type'] || '');
        const srv = String(res.headers['server'] || '');
        res.destroy();
        if (/multipart\/x-mixed-replace/i.test(ct) || /mjpg/i.test(srv)) {
          finish(`MJPEG Camera (${srv || ct.split(';')[0]})`);
        } else {
          finish(null);
        }
      }
    );
    req.on('timeout', () => {
      req.destroy();
      finish(null);
    });
    req.on('error', () => finish(null));
  });
}

function sniffHttpTitleOrServer(host: string, port: number, secure = false): Promise<string | null> {
  return httpGetText(`${secure ? 'https' : 'http'}://${host}:${port}/`, 900, secure, 4096).then((res) => {
    if (!res) return null;
    const titleMatch = /<title[^>]*>([^<]{1,60})<\/title>/i.exec(res.body);
    const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';
    const srv = typeof res.headers.server === 'string' ? res.headers.server.trim() : '';
    const parts = [
      res.status ? `HTTP ${res.status}` : '',
      srv,
      title ? `"${title}"` : '',
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(' · ') : null;
  });
}

export async function probeHost(
  host: string,
  options?: { timeoutMs?: number; ports?: number[] }
): Promise<HostProbeReport> {
  const cleanHost = host.trim();
  const ports = options?.ports && options.ports.length > 0 ? options.ports : DEFAULT_PROBE_PORTS;
  const tcpTimeout = options?.timeoutMs ?? 600;

  const tcpEntries = await Promise.all(
    ports.map(async (port) => ({
      port,
      ...(await probeTcpDetailed(cleanHost, port, tcpTimeout)),
    }))
  );

  const openEntries = tcpEntries.filter((e) => e.status === 'open');
  const refusedEntries = tcpEntries.filter((e) => e.status === 'refused');
  const closedPorts = tcpEntries.filter((e) => e.status !== 'open').map((e) => e.port);
  const reachable = openEntries.length > 0 || refusedEntries.length > 0;

  const openPorts: PortProbeResult[] = [];
  const candidates: DiscoveredPrinter[] = [];
  const seenCandidates = new Set<string>();
  const addCandidate = (c: DiscoveredPrinter) => {
    const key = `${c.mode}:${c.host}:${c.port}:${c.wsPath || ''}`;
    if (seenCandidates.has(key)) return;
    seenCandidates.add(key);
    candidates.push(c);
  };

  let crealityInfo: CrealityOsInfo | null = null;
  const openSet = new Set(openEntries.map((e) => e.port));
  const latencyMap = new Map(openEntries.map((e) => [e.port, e.latencyMs ?? 0]));

  // Check Creality OS /info first so ports 9999 / wssPort can use it for identification
  if (openSet.has(443)) {
    crealityInfo = await verifyCrealityOsInfo(cleanHost, true);
  }
  if (!crealityInfo && openSet.has(80)) {
    crealityInfo = await verifyCrealityOsInfo(cleanHost, false);
  }

  for (const entry of openEntries) {
    const port = entry.port;
    const latency = entry.latencyMs ?? 0;

    if (port === 81 || port === 8080 || port === 80) {
      const box = await verifyCrealityBox(cleanHost, port, latency);
      if (box) {
        addCandidate(box);
        openPorts.push({
          port,
          status: 'open',
          latencyMs: latency,
          service: 'Creality Box HTTP',
          detail: box.model,
        });
        continue;
      }
    }

    if (port === 80 || port === 443) {
      if (crealityInfo && crealityInfo.secure === (port === 443)) {
        openPorts.push({
          port,
          status: 'open',
          latencyMs: latency,
          service: 'Creality OS /info',
          detail: `${crealityInfo.model} (${crealityInfo.mac})`,
        });
        if (crealityInfo.wssPort && crealityInfo.wssPort !== port) {
          const wsCand = await verifyCrealityWs(
            cleanHost,
            crealityInfo.wssPort,
            latency,
            crealityInfo,
            crealityInfo.secure
          );
          if (wsCand) addCandidate(wsCand);
        }
        continue;
      }
      if (port === 80) {
        // Also check Moonraker nginx proxy (Fluidd/Mainsail) and SPARKX-style /ws on port 80
        const mr = await verifyMoonraker(cleanHost, 80, latency);
        if (mr) {
          addCandidate(mr);
          openPorts.push({
            port,
            status: 'open',
            latencyMs: latency,
            service: 'Moonraker (HTTP proxy)',
            detail: mr.model || mr.firmware,
          });
          continue;
        }
        const ws80 = await verifyCrealityWs(cleanHost, 80, latency, null, false, '/ws');
        if (ws80?.verified) {
          addCandidate(ws80);
          openPorts.push({
            port,
            status: 'open',
            latencyMs: latency,
            service: 'Creality WS (/ws)',
            detail: ws80.model,
          });
          continue;
        }
      }
      const detail = await sniffHttpTitleOrServer(cleanHost, port, port === 443);
      openPorts.push({
        port,
        status: 'open',
        latencyMs: latency,
        service: port === 443 ? 'HTTPS' : 'HTTP',
        detail: detail || undefined,
      });
      continue;
    }

    if (port === 9999) {
      const wsCand = await verifyCrealityWs(cleanHost, 9999, latency, crealityInfo, false);
      if (wsCand) {
        addCandidate(wsCand);
        openPorts.push({
          port,
          status: 'open',
          latencyMs: latency,
          service: wsCand.verified ? 'Creality OS WebSocket' : 'Unverified WebSocket',
          detail: wsCand.verified ? wsCand.model || 'Confirmed Creality telemetry' : 'Did not return Creality /info or telemetry',
        });
      } else {
        const httpDetail = await sniffHttpTitleOrServer(cleanHost, 9999, false);
        openPorts.push({
          port,
          status: 'open',
          latencyMs: latency,
          service: 'Non-Creality TCP service',
          detail: httpDetail || 'Rejected WebSocket handshake',
        });
      }
      continue;
    }

    if (port === 7125 || port === 4408 || port === 4409) {
      const mr = await verifyMoonraker(cleanHost, port, latency);
      if (mr) {
        addCandidate(mr);
        openPorts.push({
          port,
          status: 'open',
          latencyMs: latency,
          service: 'Moonraker / Klipper',
          detail: [mr.model, mr.firmware].filter(Boolean).join(' · ') || undefined,
        });
      } else {
        const detail = await sniffHttpTitleOrServer(cleanHost, port, false);
        openPorts.push({
          port,
          status: 'open',
          latencyMs: latency,
          service: port === 4408 ? 'Fluidd / Web UI' : port === 4409 ? 'Mainsail / Web UI' : 'HTTP service',
          detail: detail || undefined,
        });
      }
      continue;
    }

    if (port === 21) {
      const banner = await probeFtpBanner(cleanHost, 21, 1000);
      openPorts.push({
        port,
        status: 'open',
        latencyMs: latency,
        service: banner && /creality/i.test(banner) ? 'Creality FTP' : 'FTP',
        detail: banner || undefined,
      });
      continue;
    }

    if (port === 8080) {
      const cam = await verifyCameraHttp(cleanHost, 8080);
      if (cam) {
        openPorts.push({
          port,
          status: 'open',
          latencyMs: latency,
          service: 'MJPEG Camera',
          detail: cam,
        });
        continue;
      }
      const octo = await verifyOctoPrint(cleanHost, 8080);
      if (octo) {
        openPorts.push({ port, status: 'open', latencyMs: latency, service: octo });
        continue;
      }
      const detail = await sniffHttpTitleOrServer(cleanHost, 8080, false);
      openPorts.push({
        port,
        status: 'open',
        latencyMs: latency,
        service: 'HTTP',
        detail: detail || undefined,
      });
      continue;
    }

    if (port === 554) {
      const rtsp = await probeRtsp(cleanHost, 554, '/ch0_0', 1000);
      openPorts.push({
        port,
        status: 'open',
        latencyMs: latency,
        service: rtsp.available ? 'Creality RTSP Camera (ch0_0)' : 'RTSP / TCP',
        detail: rtsp.detail || undefined,
      });
      continue;
    }

    if (port === 5000) {
      const octo = await verifyOctoPrint(cleanHost, 5000);
      openPorts.push({
        port,
        status: 'open',
        latencyMs: latency,
        service: octo || 'TCP / HTTP',
      });
      continue;
    }

    if (port === 18188) {
      openPorts.push({
        port,
        status: 'open',
        latencyMs: latency,
        service: 'Creality Halot (resin protocol)',
        detail: 'FDM Sermoon adapter not applicable',
      });
      continue;
    }

    if (port === 8000) {
      const detail = await sniffHttpTitleOrServer(cleanHost, 8000, false);
      openPorts.push({
        port,
        status: 'open',
        latencyMs: latency,
        service: 'WebRTC / HTTP video',
        detail: detail || undefined,
      });
      continue;
    }

    const detail = await sniffHttpTitleOrServer(cleanHost, port, false);
    openPorts.push({
      port,
      status: 'open',
      latencyMs: latency,
      service: 'TCP service',
      detail: detail || undefined,
    });
  }

  // If Creality RTSP (ch0_0) was detected and port 8080 MJPEG was NOT detected, point creality_box candidate to RTSP
  const hasMjpegPort = openPorts.some((p) => p.port === 8080 && p.service === 'MJPEG Camera');
  const hasRtspPort = openPorts.some((p) => p.port === 554 && p.service === 'Creality RTSP Camera (ch0_0)');
  if (hasRtspPort && !hasMjpegPort) {
    for (const c of candidates) {
      if (c.mode === 'creality_box') {
        c.cameraUrl = `rtsp://${cleanHost}:554/ch0_0`;
      }
    }
  }

  // Also check /info-advertised wssPort if not already in default ports
  if (crealityInfo?.wssPort && !openSet.has(crealityInfo.wssPort)) {
    const wssTcp = await probeTcpDetailed(cleanHost, crealityInfo.wssPort, tcpTimeout);
    if (wssTcp.status === 'open') {
      const wsCand = await verifyCrealityWs(
        cleanHost,
        crealityInfo.wssPort,
        wssTcp.latencyMs ?? 0,
        crealityInfo,
        crealityInfo.secure
      );
      if (wsCand) addCandidate(wsCand);
    }
  }

  // Sort candidates: verified first, then creality_box -> creality_ws -> moonraker
  const modeRank: Record<string, number> = {
    creality_box: 0,
    creality_ws: 1,
    moonraker: 2,
    simulator: 3,
  };
  candidates.sort((a, b) => {
    const vDiff = Number(Boolean(b.verified)) - Number(Boolean(a.verified));
    if (vDiff !== 0) return vDiff;
    return (modeRank[a.mode] ?? 9) - (modeRank[b.mode] ?? 9);
  });

  const recommended = candidates.find((c) => c.verified) ?? null;

  let diagnosis = '';
  if (recommended) {
    diagnosis = `Verified ${recommended.label} on ${cleanHost}:${recommended.port}${recommended.mac ? ` (MAC ${recommended.mac})` : ''}. Ready to connect.`;
  } else if (candidates.length > 0) {
    const first = candidates[0];
    diagnosis = `Found unverified WebSocket on ${cleanHost}:${first.port}, but it did not return Creality /info or telemetry. Confirm it is your printer before connecting.`;
  } else if (openPorts.length > 0) {
    const list = openPorts.map((p) => `${p.port}${p.service ? ` (${p.service})` : ''}`).join(', ');
    diagnosis = `Host ${cleanHost} has open port(s): ${list}, but none matched Creality Box (HTTP:81), Creality OS (WS:9999), or Moonraker (7125). Check if LAN printing uses a custom port or if this is a different device.`;
  } else if (reachable) {
    diagnosis = `Host ${cleanHost} is reachable (actively refused all probed ports: ${ports.join(', ')}). LAN printing may be disabled on the printer touchscreen, the IP may belong to another device, or a different firmware port is used.`;
  } else {
    diagnosis = `No response on ${cleanHost} (all probed ports timed out). Check that PC and printer are on the same LAN/VLAN and no firewall is blocking traffic.`;
  }

  // Populate latency map usage sanity (unused variable guard)
  void latencyMap;

  return {
    host: cleanHost,
    reachable,
    recommended,
    candidates,
    openPorts,
    closedPorts,
    diagnosis,
  };
}

function getLocalSubnetPrefixes(): string[] {
  const privateLan: string[] = [];
  const otherPrivate: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    const isVirtual = /docker|br-|veth|virbr|tun|tap|wsl/i.test(name);
    for (const info of list) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (info.address.startsWith('169.254.')) continue;
      const parts = info.address.split('.');
      if (parts.length !== 4) continue;
      const prefix = `${parts[0]}.${parts[1]}.${parts[2]}`;
      if (!isVirtual && (info.address.startsWith('192.168.') || info.address.startsWith('10.'))) {
        if (!privateLan.includes(prefix)) privateLan.push(prefix);
      } else if (!otherPrivate.includes(prefix)) {
        otherPrivate.push(prefix);
      }
    }
  }
  if (privateLan.length > 0) return privateLan;
  if (otherPrivate.length > 0) return otherPrivate;
  return ['192.168.1'];
}

function normalizeSubnetPrefix(input?: string): string[] {
  if (!input || !input.trim()) return getLocalSubnetPrefixes();
  const trimmed = input.trim();
  const fullIp = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(trimmed);
  if (fullIp) return [fullIp[1]];
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(trimmed)) return [trimmed];
  return getLocalSubnetPrefixes();
}

export async function scanSubnet(baseSubnet?: string): Promise<DiscoveredPrinter[]> {
  const found: DiscoveredPrinter[] = [
    {
      host: '127.0.0.1',
      port: 3001,
      mode: 'simulator',
      label: 'Virtual Sermoon M500 (Built-in Emulator)',
      latencyMs: 0,
      verified: true,
    },
  ];

  const prefixes = normalizeSubnetPrefix(baseSubnet);
  const candidateHosts = new Set<string>();

  // Start mDNS discovery in parallel with fast TCP preflight
  const mdnsPromise = discoverMdnsPrinters(1200);

  for (const prefix of prefixes) {
    const batchSize = 32;
    for (let start = 1; start <= 254; start += batchSize) {
      const tasks: Promise<void>[] = [];
      for (let i = start; i < Math.min(255, start + batchSize); i++) {
        const host = `${prefix}.${i}`;
        tasks.push(
          (async () => {
            const results = await Promise.all(
              SUBNET_PREFLIGHT_PORTS.map((port) => probeTcpDetailed(host, port, 200))
            );
            if (results.some((r) => r.status === 'open')) {
              candidateHosts.add(host);
            }
          })()
        );
      }
      await Promise.all(tasks);
    }
  }

  const mdnsEntries = await mdnsPromise;
  for (const entry of mdnsEntries) {
    if (entry.ip && !entry.ip.startsWith('127.')) {
      candidateHosts.add(entry.ip);
    }
  }

  // Deep-verify responsive hosts (concurrency 8)
  const hosts = Array.from(candidateHosts);
  const seenPrinters = new Set<string>();
  const concurrency = 8;
  for (let i = 0; i < hosts.length; i += concurrency) {
    const slice = hosts.slice(i, i + concurrency);
    const reports = await Promise.all(slice.map((h) => probeHost(h, { timeoutMs: 450 })));
    for (const report of reports) {
      for (const c of report.candidates) {
        const key = `${c.mode}:${c.host}:${c.port}:${c.wsPath || ''}`;
        if (seenPrinters.has(key)) continue;
        seenPrinters.add(key);
        found.push(c);
      }
    }
  }

  return found;
}

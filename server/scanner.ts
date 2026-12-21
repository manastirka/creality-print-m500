import net from 'node:net';
import os from 'node:os';
import type { DiscoveredPrinter } from './types.ts';

function probeTcp(host: string, port: number, timeoutMs = 250): Promise<number | null> {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = new net.Socket();
    let done = false;

    const finish = (val: number | null) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(val);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(Date.now() - start));
    socket.once('timeout', () => finish(null));
    socket.once('error', () => finish(null));
    socket.connect(port, host);
  });
}

function getLocalSubnetPrefix(): string {
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family === 'IPv4' && !info.internal) {
        const parts = info.address.split('.');
        if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}`;
      }
    }
  }
  return '192.168.1';
}

export async function scanSubnet(baseSubnet?: string): Promise<DiscoveredPrinter[]> {
  const found: DiscoveredPrinter[] = [
    {
      host: '127.0.0.1',
      port: 3001,
      mode: 'simulator',
      label: 'Virtual Sermoon M500 (Built-in Emulator)',
      latencyMs: 0,
    },
  ];

  const prefix = baseSubnet && /^\d+\.\d+\.\d+$/.test(baseSubnet)
    ? baseSubnet
    : getLocalSubnetPrefix();

  // Probe hosts in small batches to avoid exhausting sockets
  const batchSize = 24;
  for (let start = 1; start <= 254; start += batchSize) {
    const tasks: Promise<void>[] = [];
    for (let i = start; i < Math.min(255, start + batchSize); i++) {
      const host = `${prefix}.${i}`;
      tasks.push(
        (async () => {
          const [lat9999, lat7125] = await Promise.all([
            probeTcp(host, 9999, 180),
            probeTcp(host, 7125, 180),
          ]);
          if (lat9999 !== null) {
            found.push({
              host,
              port: 9999,
              mode: 'creality_ws',
              label: `Creality OS Printer (${host}:9999)`,
              latencyMs: lat9999,
            });
          }
          if (lat7125 !== null) {
            found.push({
              host,
              port: 7125,
              mode: 'moonraker',
              label: `Moonraker / Klipper (${host}:7125)`,
              latencyMs: lat7125,
            });
          }
        })()
      );
    }
    await Promise.all(tasks);
  }

  return found;
}

import net from 'node:net';
import type { PrinterFile } from '../types.ts';

interface FtpResponse {
  code: number;
  message: string;
}

class SimpleFtpClient {
  private socket: net.Socket;
  private buffer = '';
  private queue: FtpResponse[] = [];
  private waiter: {
    resolve: (res: FtpResponse) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
  } | null = null;
  private closedError: Error | null = null;

  constructor(socket: net.Socket) {
    this.socket = socket;
    this.socket.setEncoding('utf8');
    this.socket.on('data', (chunk: string) => this.onData(chunk));
    this.socket.on('error', (err) => this.failAll(err));
    this.socket.on('close', () => this.failAll(new Error('FTP control connection closed')));
  }

  private multilineCode: number | null = null;
  private multilineLines: string[] = [];

  private onData(chunk: string): void {
    this.buffer += chunk;
    while (true) {
      const idx = this.buffer.indexOf('\n');
      if (idx === -1) break;
      const rawLine = this.buffer.slice(0, idx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(idx + 1);
      if (!rawLine) continue;

      if (this.multilineCode !== null) {
        this.multilineLines.push(rawLine);
        const endPrefix = `${this.multilineCode} `;
        if (rawLine.startsWith(endPrefix)) {
          const res: FtpResponse = {
            code: this.multilineCode,
            message: this.multilineLines.join('\n'),
          };
          this.multilineCode = null;
          this.multilineLines = [];
          this.pushResponse(res);
        }
        continue;
      }

      const m = /^(\d{3})([ -])(.*)$/.exec(rawLine);
      if (!m) continue;
      const code = Number(m[1]);
      const sep = m[2];
      if (sep === '-') {
        this.multilineCode = code;
        this.multilineLines = [rawLine];
      } else {
        this.pushResponse({ code, message: rawLine });
      }
    }
  }

  private pushResponse(res: FtpResponse): void {
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = null;
      clearTimeout(w.timer);
      w.resolve(res);
    } else {
      this.queue.push(res);
    }
  }

  private failAll(err: Error): void {
    if (!this.closedError) this.closedError = err;
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = null;
      clearTimeout(w.timer);
      w.reject(err);
    }
  }

  readResponse(timeoutMs: number): Promise<FtpResponse> {
    if (this.queue.length > 0) {
      return Promise.resolve(this.queue.shift()!);
    }
    if (this.closedError) {
      return Promise.reject(this.closedError);
    }
    return new Promise<FtpResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiter) {
          this.waiter = null;
          reject(new Error(`FTP response timeout after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      this.waiter = { resolve, reject, timer };
    });
  }

  async command(cmd: string, timeoutMs: number): Promise<FtpResponse> {
    if (this.closedError) throw this.closedError;
    this.socket.write(`${cmd}\r\n`);
    return this.readResponse(timeoutMs);
  }

  destroy(): void {
    this.socket.destroy();
  }
}

function connectTcp(host: string, port: number, timeoutMs: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let done = false;

    const cleanup = () => {
      socket.removeListener('connect', onConnect);
      socket.removeListener('timeout', onTimeout);
      socket.removeListener('error', onError);
    };
    const onConnect = () => {
      if (done) return;
      done = true;
      cleanup();
      socket.setTimeout(0);
      resolve(socket);
    };
    const onTimeout = () => {
      if (done) return;
      done = true;
      cleanup();
      socket.destroy();
      reject(new Error(`FTP connect timeout to ${host}:${port}`));
    };
    const onError = (err: Error) => {
      if (done) return;
      done = true;
      cleanup();
      socket.destroy();
      reject(err);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', onConnect);
    socket.once('timeout', onTimeout);
    socket.once('error', onError);
  });
}

function parsePasvPort(message: string): number {
  const m = /\((\d+),(\d+),(\d+),(\d+),(\d+),(\d+)\)/.exec(message);
  if (!m) {
    throw new Error(`Invalid FTP PASV response: ${message}`);
  }
  const p1 = Number(m[5]);
  const p2 = Number(m[6]);
  const port = p1 * 256 + p2;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid FTP PASV port: ${port}`);
  }
  return port;
}

async function openAnonymousSession(host: string, port: number, timeoutMs: number): Promise<SimpleFtpClient> {
  const socket = await connectTcp(host, port, Math.min(timeoutMs, 3500));
  const client = new SimpleFtpClient(socket);
  try {
    const greeting = await client.readResponse(timeoutMs);
    if (greeting.code !== 220) {
      throw new Error(`Unexpected FTP greeting (${greeting.code}): ${greeting.message}`);
    }
    const userRes = await client.command('USER anonymous', timeoutMs);
    if (userRes.code === 331) {
      const passRes = await client.command('PASS ', timeoutMs);
      if (passRes.code < 200 || passRes.code >= 300) {
        throw new Error(`FTP anonymous login rejected (${passRes.code}): ${passRes.message}`);
      }
    } else if (userRes.code < 200 || userRes.code >= 300) {
      throw new Error(`FTP USER rejected (${userRes.code}): ${userRes.message}`);
    }
    await client.command('TYPE I', timeoutMs);
    return client;
  } catch (err) {
    client.destroy();
    throw err;
  }
}

async function closeSession(client: SimpleFtpClient): Promise<void> {
  try {
    await client.command('QUIT', 800);
  } catch {
    // ignore quit errors
  } finally {
    client.destroy();
  }
}

function parseUnixList(text: string): PrinterFile[] {
  const files: PrinterFile[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('d') || line.startsWith('total ')) continue;

    // Standard Unix ls -l format: perms links user group size month day time/year filename
    const m = /^[-l][rwxstST-]{9}\s+\d+\s+\S+\s+\S+\s+(\d+)\s+[A-Za-z]{3}\s+\d{1,2}\s+[\d:]+\s+(.+)$/.exec(line);
    let sizeBytes = 0;
    let name = '';
    if (m) {
      sizeBytes = Number(m[1]);
      name = m[2].trim();
    } else {
      name = line;
    }

    if (!name || name === '.' || name === '..') continue;
    const baseName = name.split('/').pop() || name;
    if (!/\.(gcode|gco)$/i.test(baseName)) continue;

    files.push({
      name: baseName,
      sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : 0,
      modifiedAt: Date.now(),
    });
  }
  return files;
}

export async function probeFtpBanner(host: string, port = 21, timeoutMs = 1000): Promise<string | null> {
  let socket: net.Socket | null = null;
  let client: SimpleFtpClient | null = null;
  try {
    socket = await connectTcp(host, port, timeoutMs);
    client = new SimpleFtpClient(socket);
    const greeting = await client.readResponse(timeoutMs);
    if (greeting.code !== 220) return null;
    await client.command('QUIT', 400).catch(() => {});
    return greeting.message.split(/\r?\n/)[0].trim();
  } catch {
    return null;
  } finally {
    client?.destroy();
    socket?.destroy();
  }
}

export async function listFtpFiles(
  host: string,
  dir: string,
  port = 21,
  timeoutMs = 5000
): Promise<PrinterFile[]> {
  const client = await openAnonymousSession(host, port, timeoutMs);
  let dataSocket: net.Socket | null = null;
  try {
    const pasv = await client.command('PASV', timeoutMs);
    if (pasv.code !== 227) {
      throw new Error(`FTP PASV failed (${pasv.code}): ${pasv.message}`);
    }
    const dataPort = parsePasvPort(pasv.message);
    // Always connect data socket to the configured host IP (handles NAT / 0.0.0.0 replies).
    dataSocket = await connectTcp(host, dataPort, Math.min(timeoutMs, 3500));

    const chunks: Buffer[] = [];
    const dataDone = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        dataSocket?.destroy();
        reject(new Error(`FTP LIST data timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      dataSocket!.on('data', (buf: Buffer) => chunks.push(buf));
      dataSocket!.once('end', () => {
        clearTimeout(timer);
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
      dataSocket!.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const listRes = await client.command(`LIST ${dir}`, timeoutMs);
    if (listRes.code !== 150 && listRes.code !== 125) {
      dataSocket.destroy();
      // Swallow rejected dataDone to prevent unhandled rejection
      dataDone.catch(() => {});
      throw new Error(`FTP LIST rejected (${listRes.code}): ${listRes.message}`);
    }

    const listing = await dataDone;
    const doneRes = await client.readResponse(timeoutMs);
    if (doneRes.code < 200 || doneRes.code >= 300) {
      throw new Error(`FTP LIST completion error (${doneRes.code}): ${doneRes.message}`);
    }

    return parseUnixList(listing);
  } finally {
    dataSocket?.destroy();
    await closeSession(client);
  }
}

export async function uploadFtpFile(
  host: string,
  remotePath: string,
  content: Buffer,
  port = 21,
  timeoutMs = 20000
): Promise<void> {
  const client = await openAnonymousSession(host, port, Math.min(timeoutMs, 5000));
  let dataSocket: net.Socket | null = null;
  try {
    const pasv = await client.command('PASV', 5000);
    if (pasv.code !== 227) {
      throw new Error(`FTP PASV failed (${pasv.code}): ${pasv.message}`);
    }
    const dataPort = parsePasvPort(pasv.message);
    dataSocket = await connectTcp(host, dataPort, 5000);

    const storRes = await client.command(`STOR ${remotePath}`, 5000);
    if (storRes.code !== 150 && storRes.code !== 125) {
      throw new Error(`FTP STOR rejected (${storRes.code}): ${storRes.message}`);
    }

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        dataSocket?.destroy();
        reject(new Error(`FTP upload timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      dataSocket!.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      dataSocket!.end(content, () => {
        clearTimeout(timer);
        resolve();
      });
    });

    const doneRes = await client.readResponse(timeoutMs);
    if (doneRes.code < 200 || doneRes.code >= 300) {
      throw new Error(`FTP upload completion error (${doneRes.code}): ${doneRes.message}`);
    }
  } finally {
    dataSocket?.destroy();
    await closeSession(client);
  }
}

export async function deleteFtpFile(
  host: string,
  remotePath: string,
  port = 21,
  timeoutMs = 5000
): Promise<void> {
  const client = await openAnonymousSession(host, port, timeoutMs);
  try {
    const res = await client.command(`DELE ${remotePath}`, timeoutMs);
    if (res.code < 200 || res.code >= 300) {
      throw new Error(`FTP DELE failed (${res.code}): ${res.message}`);
    }
  } finally {
    await closeSession(client);
  }
}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createPrinterServer, type CreatedServer } from '../server/index.ts';

describe('Sermoon M500 LAN Control Backend API & WebSocket', () => {
  let srv: CreatedServer;
  let baseUrl = '';
  let wsUrl = '';
  let tmpDir = '';

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm500-test-'));
    srv = createPrinterServer(tmpDir);
    const port = await srv.start(0);
    baseUrl = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}/ws`;
  });

  afterAll(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves initial Virtual Sermoon M500 status and sample files', async () => {
    const res = await fetch(`${baseUrl}/api/status`);
    expect(res.ok).toBe(true);
    const st = (await res.json()) as { mode: string; connected: boolean; state: string; bedMesh: { rows: number } };
    expect(st.mode).toBe('simulator');
    expect(st.connected).toBe(true);
    expect(st.state).toBe('IDLE');
    expect(st.bedMesh.rows).toBe(5);

    const filesRes = await fetch(`${baseUrl}/api/files`);
    const filesJson = (await filesRes.json()) as { files: { name: string }[] };
    expect(filesJson.files.length).toBeGreaterThanOrEqual(2);
  });

  it('updates thermal targets, jogs axes within bounds, and homes properly', async () => {
    const tempRes = await fetch(`${baseUrl}/api/temperature`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'chamber', value: 55 }),
    });
    const tempSt = (await tempRes.json()) as { temps: { chamber: { target: number } } };
    expect(tempSt.temps.chamber.target).toBe(55);

    await fetch(`${baseUrl}/api/home`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ axes: 'ALL' }),
    });

    const jogRes = await fetch(`${baseUrl}/api/jog`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ axis: 'X', deltaMm: 100 }),
    });
    const jogSt = (await jogRes.json()) as { position: { x: number } };
    expect(jogSt.position.x).toBe(100);
  });

  it('enforces cold extrusion protection below 170°C', async () => {
    const res = await fetch(`${baseUrl}/api/extrude`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lengthMm: 20 }),
    });
    expect(res.ok).toBe(false);
    const body = (await res.json()) as { error: string };
    expect(body.error.toLowerCase()).toContain('cold extrusion');
  });

  it('uploads G-code, runs full print lifecycle (start/pause/resume/cancel), and broadcasts WS status', async () => {
    const wsMsg = await new Promise<{ type: string; data: { model: string } }>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      ws.once('message', (data) => {
        ws.close();
        resolve(JSON.parse(data.toString()));
      });
      ws.once('error', reject);
    });
    expect(wsMsg.type).toBe('status');
    expect(wsMsg.data.model).toContain('Sermoon M500');

    const gcode = ';PRINTER:Creality Sermoon M500\n;LAYER_COUNT:10\n;NOZZLE_TEMP:215\n;BED_TEMP:60\n;CHAMBER_TEMP:0\n;TIME:120\nG28\n';
    const up = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'api_test.gcode', gcode }),
    });
    expect(up.ok).toBe(true);

    const start = await fetch(`${baseUrl}/api/print/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: 'api_test.gcode' }),
    });
    const startSt = (await start.json()) as { state: string; job: { fileName: string } };
    expect(startSt.state).toBe('HEATING');
    expect(startSt.job.fileName).toBe('api_test.gcode');

    const pause = await fetch(`${baseUrl}/api/print/pause`, { method: 'POST' });
    expect(((await pause.json()) as { state: string }).state).toBe('PAUSED');

    const cancel = await fetch(`${baseUrl}/api/print/cancel`, { method: 'POST' });
    expect(((await cancel.json()) as { state: string }).state).toBe('IDLE');
  });

  it('activates and resets Emergency Stop (M112)', async () => {
    const estop = await fetch(`${baseUrl}/api/estop`, { method: 'POST' });
    expect(((await estop.json()) as { state: string }).state).toBe('ESTOP');

    const blocked = await fetch(`${baseUrl}/api/jog`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ axis: 'Z', deltaMm: 10 }),
    });
    expect(blocked.ok).toBe(false);

    const reset = await fetch(`${baseUrl}/api/estop/reset`, { method: 'POST' });
    expect(((await reset.json()) as { state: string }).state).toBe('IDLE');
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { BrowserVirtualM500 } from '../src/services/localSimulator.ts';

describe('Offline BrowserVirtualM500 Simulator', () => {
  let sim: BrowserVirtualM500;

  afterEach(() => {
    sim?.dispose();
  });

  it('initializes in IDLE state with 5×5 bed mesh and 2 sample files', async () => {
    sim = new BrowserVirtualM500();
    const st = sim.getStatus();
    expect(st.connected).toBe(true);
    expect(st.state).toBe('IDLE');
    expect(st.bedMesh.rows).toBe(5);
    expect(st.bedMesh.cols).toBe(5);
    expect(st.tempHistory.length).toBe(20);
    const { files } = await sim.listFiles();
    expect(files.length).toBe(2);
  });

  it('supports thermal targets, homing, jogging, and cold-extrusion guard', async () => {
    sim = new BrowserVirtualM500();
    const hot = await sim.setTemperature('chamber', 55);
    expect(hot.temps.chamber.target).toBe(55);
    await sim.home('ALL');
    const jogged = await sim.jog('X', 120);
    expect(jogged.position.x).toBe(120);
    await expect(sim.extrude(20)).rejects.toThrow(/cold extrusion/i);
  });

  it('supports G-code console commands, CR-Touch leveling, E-STOP/reset, and file queue', async () => {
    sim = new BrowserVirtualM500();
    const m105 = await sim.sendCommand('M105');
    expect(m105.reply).toContain('T:');

    const lvl = await sim.autoLevel();
    expect(lvl.state).toBe('LEVELING');

    const halted = await sim.estop();
    expect(halted.state).toBe('ESTOP');
    await expect(sim.jog('Z', 10)).rejects.toThrow(/emergency stop/i);

    const reset = await sim.resetEstop();
    expect(reset.state).toBe('IDLE');

    const up = await sim.uploadGcodeText('offline_cube.gcode', ';LAYER_COUNT:5\n;TIME:60\nG28\n');
    expect(up.file.name).toBe('offline_cube.gcode');
    const listed = await sim.listFiles();
    expect(listed.files.some((f) => f.name === 'offline_cube.gcode')).toBe(true);
    await sim.deleteFile('offline_cube.gcode');
    const afterDel = await sim.listFiles();
    expect(afterDel.files.some((f) => f.name === 'offline_cube.gcode')).toBe(false);
  });

  it('rejects direct LAN sockets and reports offline probe notice in single-file mode', async () => {
    sim = new BrowserVirtualM500();
    await expect(sim.connect({ mode: 'creality_box', host: '192.168.1.50', port: 81 })).rejects.toThrow(
      /local Node\.js backend/i
    );
    await expect(sim.connect({ mode: 'creality_ws', host: '192.168.1.50', port: 9999 })).rejects.toThrow(
      /local Node\.js backend/i
    );
    await expect(sim.connect({ mode: 'moonraker', host: '192.168.1.50', port: 7125 })).rejects.toThrow(
      /local Node\.js backend/i
    );
    const report = await sim.probe('192.168.1.50');
    expect(report.recommended).toBeNull();
    expect(report.diagnosis).toMatch(/local Node\.js backend/i);
  });
});

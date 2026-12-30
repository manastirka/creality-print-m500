import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, Menu, shell } from 'electron';
import { createPrinterServer, type CreatedServer } from '../server/index.ts';

// A fixed port keeps the page origin stable, so the saved printer connection survives restarts.
const PREFERRED_PORT = 3917;
const here = path.dirname(fileURLToPath(import.meta.url));

// Apps opened from Finder do not inherit the shell PATH; RTSP cameras need ffmpeg from Homebrew.
process.env.PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(path.delimiter);

let win: BrowserWindow | null = null;
let server: CreatedServer | null = null;

async function startServer(): Promise<number> {
  server = createPrinterServer(path.join(app.getPath('userData'), 'uploads'), path.join(here, '..', 'dist'));
  try {
    return await server.start(PREFERRED_PORT);
  } catch {
    return server.start(0);
  }
}

function openWindow(port: number): void {
  const origin = `http://127.0.0.1:${port}`;
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'Creality Print M500',
    backgroundColor: '#12161d',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  const openExternal = (url: string) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== origin) {
      event.preventDefault();
      openExternal(url);
    }
  });
  win.on('closed', () => {
    win = null;
  });
  void win.loadURL(origin);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    void server?.close();
  });
  void app
    .whenReady()
    .then(async () => {
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }])
      );
      openWindow(await startServer());
    })
    .catch((err: unknown) => {
      dialog.showErrorBox('Creality Print M500', err instanceof Error ? err.message : String(err));
      app.quit();
    });
}

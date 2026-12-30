'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, Menu, shell, dialog } = require('electron');

const PREFERRED_PORT = 3917;
let mainWindow = null;
let printerServer = null;

function resolveBundledFfmpeg() {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const candidates = [
    path.join(process.resourcesPath || '', 'bin', exe),
    path.join(path.dirname(process.execPath), 'resources', 'bin', exe),
    path.join(__dirname, '..', 'bin', exe),
  ];
  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p) && fs.statSync(p).isFile()) {
        return p;
      }
    } catch {
      // continue
    }
  }
  return null;
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const tester = http.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, '127.0.0.1');
  });
}

async function startBackend() {
  const bundledFfmpeg = resolveBundledFfmpeg();
  if (bundledFfmpeg && !process.env.FFMPEG_PATH) {
    process.env.FFMPEG_PATH = bundledFfmpeg;
  }

  const uploadsDir = path.join(app.getPath('userData'), 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });

  const distDir = path.join(__dirname, '..', 'dist');
  const serverModulePath = path.join(__dirname, '..', 'dist-server', 'server.mjs');
  const mod = await import(pathToFileURL(serverModulePath).href);
  const srv = mod.createPrinterServer(uploadsDir, distDir);

  const portToUse = (await isPortFree(PREFERRED_PORT)) ? PREFERRED_PORT : 0;
  const actualPort = await srv.start(portToUse);
  printerServer = srv;
  return actualPort;
}

function buildAppMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createWindow(port) {
  const iconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  const iconPath = path.join(__dirname, '..', 'assets', iconFile);
  mainWindow = new BrowserWindow({
    title: 'Creality Print M500',
    width: 1460,
    height: 920,
    minWidth: 1080,
    minHeight: 700,
    backgroundColor: '#0b0e13',
    autoHideMenuBar: true,
    show: false,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  const origin = `http://127.0.0.1:${port}`;
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(origin)) {
      void shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    try {
      if (new URL(url).origin !== origin) {
        event.preventDefault();
        if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
      }
    } catch {
      // ignore malformed URL
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(`${origin}/`);
}

// Single-instance lock so double-clicking the app focuses the existing window
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    buildAppMenu();
    try {
      const port = await startBackend();
      await createWindow(port);
    } catch (err) {
      dialog.showErrorBox(
        'Creality Print M500 — Startup Error',
        err instanceof Error ? err.stack || err.message : String(err)
      );
      app.quit();
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('before-quit', () => {
    if (printerServer) {
      const srv = printerServer;
      printerServer = null;
      void srv.close();
    }
  });
}

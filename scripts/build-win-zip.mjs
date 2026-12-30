import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const ELECTRON_TAG = process.env.ELECTRON_TAG || 'v45.8.3';
const ELECTRON_ASSET = `electron-${ELECTRON_TAG}-win32-x64.zip`;
const FFMPEG_REPO = 'BtbN/FFmpeg-Builds';
const FFMPEG_ASSET = process.env.FFMPEG_ASSET || 'ffmpeg-n8.1-latest-win64-gpl-8.1.zip';

const cacheDir = path.join(root, '.cache-win');
const releaseDir = path.join(root, 'release');
const appFolderName = 'CrealityPrintM500-Windows';
const stageDir = path.join(releaseDir, appFolderName);
const outZipPath = path.join(releaseDir, 'CrealityPrintM500-Windows-x64.zip');

function run(cmd, args, cwd = root) {
  console.log(`> ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { cwd, stdio: 'inherit' });
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

fs.mkdirSync(cacheDir, { recursive: true });
fs.mkdirSync(releaseDir, { recursive: true });

// 1. Download official Windows x64 Electron & FFmpeg into cache if not already present
const electronZip = path.join(cacheDir, ELECTRON_ASSET);
if (!fs.existsSync(electronZip)) {
  console.log(`[build-win-zip] Downloading ${ELECTRON_ASSET} from electron/electron...`);
  run('gh', ['release', 'download', ELECTRON_TAG, '-R', 'electron/electron', '-p', ELECTRON_ASSET, '-D', cacheDir]);
}

const ffmpegZip = path.join(cacheDir, FFMPEG_ASSET);
if (!fs.existsSync(ffmpegZip)) {
  console.log(`[build-win-zip] Downloading ${FFMPEG_ASSET} from ${FFMPEG_REPO}...`);
  run('gh', ['release', 'download', 'latest', '-R', FFMPEG_REPO, '-p', FFMPEG_ASSET, '-D', cacheDir]);
}

// 2. Build frontend + self-contained backend server
console.log('[build-win-zip] Building frontend (dist/) and bundled backend (dist-server/)...');
run('npm', ['run', 'build']);
run('npm', ['run', 'build:server']);

// 3. Extract Electron win32-x64 runtime
if (fs.existsSync(stageDir)) {
  fs.rmSync(stageDir, { recursive: true, force: true });
}
fs.mkdirSync(stageDir, { recursive: true });
run('unzip', ['-q', electronZip, '-d', stageDir]);

// Remove default Electron demo app
const defaultAsar = path.join(stageDir, 'resources', 'default_app.asar');
if (fs.existsSync(defaultAsar)) {
  fs.rmSync(defaultAsar, { force: true });
}

// Rename electron.exe -> Creality Print M500.exe
const origExe = path.join(stageDir, 'electron.exe');
const appExe = path.join(stageDir, 'Creality Print M500.exe');
if (fs.existsSync(origExe)) {
  fs.renameSync(origExe, appExe);
}

// 4. Extract ffmpeg.exe into resources/bin/ffmpeg.exe for out-of-the-box RTSP ch0_0 camera streaming
const binDir = path.join(stageDir, 'resources', 'bin');
fs.mkdirSync(binDir, { recursive: true });
const ffmpegTmp = path.join(cacheDir, '_ffmpeg_extract');
if (fs.existsSync(ffmpegTmp)) fs.rmSync(ffmpegTmp, { recursive: true, force: true });
fs.mkdirSync(ffmpegTmp, { recursive: true });
run('unzip', ['-q', '-j', ffmpegZip, '*/bin/ffmpeg.exe', '-d', ffmpegTmp]);
const extractedFfmpeg = path.join(ffmpegTmp, 'ffmpeg.exe');
if (!fs.existsSync(extractedFfmpeg)) {
  throw new Error('Failed to extract ffmpeg.exe from Windows FFmpeg archive.');
}
fs.copyFileSync(extractedFfmpeg, path.join(binDir, 'ffmpeg.exe'));
fs.rmSync(ffmpegTmp, { recursive: true, force: true });

// 5. Assemble resources/app/
const appResDir = path.join(stageDir, 'resources', 'app');
fs.mkdirSync(appResDir, { recursive: true });

const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const desktopPkg = {
  name: 'creality-print-m500',
  productName: 'Creality Print M500',
  version: rootPkg.version || '2.0.0',
  description: '3D Slicer & LAN Control Studio optimized for Creality Sermoon M500',
  main: 'electron/main.cjs',
};
fs.writeFileSync(path.join(appResDir, 'package.json'), JSON.stringify(desktopPkg, null, 2));

copyDir(path.join(root, 'electron'), path.join(appResDir, 'electron'));
copyDir(path.join(root, 'dist'), path.join(appResDir, 'dist'));
copyDir(path.join(root, 'dist-server'), path.join(appResDir, 'dist-server'));
if (fs.existsSync(path.join(root, 'assets'))) {
  copyDir(path.join(root, 'assets'), path.join(appResDir, 'assets'));
}

// 6. Add convenient Windows launcher (.bat) and Serbian quick-start guide
const batContent = [
  '@echo off',
  'title Creality Print M500',
  'start "" "%~dp0Creality Print M500.exe"',
  '',
].join('\r\n');
fs.writeFileSync(path.join(stageDir, 'Pokreni Creality Print M500.bat'), batContent, 'utf8');

const readmeWin = [
  '====================================================================',
  '  CREALITY PRINT M500 — Windows x64 Desktop (v' + (rootPkg.version || '2.0.0') + ')',
  '  Optimizovano za Creality Sermoon M500 (510x510x610 mm, 0.6 mm)',
  '====================================================================',
  '',
  'POKRETANJE (bez instalacije Node.js ili FFmpeg-a!):',
  '  1. Raspakuj ceo ovaj ZIP u npr. C:\\CrealityPrintM500\\',
  '  2. Pokreni "Creality Print M500.exe" (ili "Pokreni Creality Print M500.bat").',
  '  3. Ako Windows Firewall pita za dozvolu mreze, klikni "Allow access"',
  '     (Privatna mreza) kako bi LAN konekcija i skeniranje radili.',
  '',
  'POVEZIVANJE SA SERMOON M500 STAMPACEM:',
  '  1. Klikni na dugme "Virtual M500" gore desno (ili Device -> Connection).',
  '  2. Izaberi "Sermoon / Creality Box (HTTP:81 + FTP:21)".',
  '  3. Unesi IP adresu stampaca i klikni "Auto-Detect IP" -> "Use & Connect".',
  '',
  'KAMERA (RTSP ch0_0 / MJPEG / WebRTC / Snapshot):',
  '  - Windows verzija vec ima ugradjen FFmpeg (resources\\bin\\ffmpeg.exe),',
  '    pa RTSP (rtsp://<IP>:554/ch0_0) radi odmah bez dodatne instalacije!',
  '  - U kartici "1080p Chamber Camera" mozes birati: Auto, RTSP ch0_0,',
  '    MJPEG :8080, WebRTC :8000, Snapshot ili kliknuti ikonicu lanca za',
  '    rucni unos URL-a kamere, rotaciju 180 stepeni, snapshot i fullscreen.',
  '  - Automatski prelazi sa RTSP TCP na UDP ako stampac ne podrzava TCP',
  '    i automatski se rekonektuje kod slabog WiFi signala.',
  '',
  'NAPOMENA:',
  '  - Aplikacija NIKADA ne pokrece stampu sama bez tvog eksplicitnog klika.',
  '  - Za najstabilniji prenos G-code fajlova i kamere preporucuje se RJ45',
  '    mrezni kabl u Sermoon M500 umesto slabog WiFi-ja.',
  '',
].join('\r\n');
fs.writeFileSync(path.join(stageDir, 'UPUTSTVO-WINDOWS.txt'), readmeWin, 'utf8');

// 7. Create compressed Windows ZIP archive
if (fs.existsSync(outZipPath)) {
  fs.rmSync(outZipPath, { force: true });
}
console.log(`[build-win-zip] Packaging ${path.relative(root, outZipPath)}...`);
run('zip', ['-r', '-q', outZipPath, appFolderName], releaseDir);

const zipStat = fs.statSync(outZipPath);
console.log(
  `[build-win-zip] Done! Created ${path.relative(root, outZipPath)} (${(zipStat.size / (1024 * 1024)).toFixed(1)} MB)`
);

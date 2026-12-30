# Creality Print M500 (v2.0)

A precision desktop and web **Creality Print** clone for 3D model manipulation, built-in slicing, toolpath preview, live chamber camera monitoring, and LAN printer control — engineered specifically for the **Creality Sermoon M500**.

## Sermoon M500 Profile

- **Build Volume:** `510 × 510 × 610 mm` (`158.66 L`), enclosed thermostatic chamber, Carborundum silicon-crystal glass bed
- **Extruder / Nozzle:** Single Sprite dual-gear direct-drive all-metal hotend (`1.75 mm`), `0.6 mm` hardened steel default (`0.4 / 0.6 / 0.8 / 1.0 mm`)
- **Thermal Limits:** Nozzle `300°C`, Hotbed `120°C`, Active Heated Chamber `60°C` (`M141`/`M191`)
- **Motion Limits:** `80 mm/s` standard, `150 mm/s` max XY, `10 mm/s` (`F600`) safe Z speed, `0.1–0.4 mm` layer height
- **Supported Filaments (12):** `PLA`, `ABS`, `PETG`, `PA`, `ASA`, `PET`, `TPU`, `PC`, `PC-ABS`, `PLA-CF`, `PA-CF`, `PET-CF`

## Features

- **Prepare Stage:** Drag & drop or import `.stl`, `.obj`, `.3mf`, `.gcode`, or load 5 procedural M500 sample models. Move (`G`), Rotate (`R`), Scale (`S`), Fit (`F`), Lay Flat on Face, Mirror, Planar Z Cut, Batch Clone, 2D Auto-Arrange, Measure caliper, Overhang Inspector, and Undo/Redo (`Ctrl+Z` / `Ctrl+Y`).
- **Built-in Marlin-Safe Slicer & Preview Stage:** Asynchronous Web Worker slicing with 6 infill patterns (`rectilinear`, `grid`, `gyroid`, `honeycomb`, `cubic`, `lightning`), Normal/Tree overhang supports, Brim/Skirt adhesion, factory-matched Sermoon M500 Start/End G-code (`G28`, optional `G29` off by default, `M204`, `M84 X Y E` keeping Z energized, safe `F600` Z feedrates, per-layer `G92 E0`, progressive cooling fan ramp layers 1–3, thin-wall fallback), Preflight Advisor with one-click fixes, layer scrubber, and `.gcode` export.
- **Device Stage & Upgraded Camera Engine:**
  - **1080p Chamber Camera Hub:** Shared single-session RTSP (`rtsp://<ip>:554/ch0_0`) → MJPEG bridge with pure-Node JPEG frame extraction, automatic **RTSP TCP → UDP fallback**, WiFi auto-reconnect, **MJPEG (`:8080`)**, **WebRTC (`:8000/call/webrtc_local`)** with complete ICE gathering, **HTTP Snapshot polling**, custom URL editor/tester, 180° rotation, live JPEG snapshots, and fullscreen monitor modal.
  - **Multi-Protocol LAN Control:**
    - **Sermoon / Creality Legacy Box** (`HTTP:81 /protocal.csp` + anonymous passive `FTP:21`) with WiFi drop tolerance
    - **Creality OS (K1/K2)** (`WebSocket:9999` / WSS)
    - **Klipper / Moonraker** (`HTTP/WS:7125`)
    - **Virtual Sermoon M500** built-in simulator
  - **Verified LAN Discovery:** mDNS DNS-SD + protocol-verified port probing (`Auto-Detect IP` + `Scan LAN`) and global connection status pill in the top bar.

## Quick Start (Web Dev Mode)

```bash
npm install
npm run dev
```

Open `http://localhost:5173`. Vite proxies `/api` and `/ws` to the local Node.js backend running on port `3001`.

## Windows x64 Portable Desktop Build (Zero-Install ZIP)

Package a self-contained Windows x64 Electron desktop application (`Creality Print M500.exe`) with bundled static `ffmpeg.exe` (for out-of-the-box RTSP `ch0_0` camera streaming):

```bash
npm run build:win-zip
# Output: release/CrealityPrintM500-Windows-x64.zip
```

## Standalone Single-File HTML Build (Offline Simulator)

```bash
npm run build:standalone
# Output: dist-standalone/creality-print-m500.html
```

## Tests & Verification

```bash
npm test          # Vitest unit & backend integration suites (35 tests)
npm run build     # TypeScript check + production Vite build
npm run lint      # oxlint static checks
```

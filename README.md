# Creality Print M500

A web-based **Creality Print** clone for 3D model manipulation, built-in slicing, toolpath preview, and LAN printer control, tailored specifically for the **Creality Sermoon M500**.

## Sermoon M500 Profile

- **Build Volume:** `510 × 510 × 610 mm` (`158.66 L`), enclosed thermostatic chamber, Carborundum silicon-crystal glass bed
- **Extruder / Nozzle:** Single Sprite dual-gear direct-drive all-metal hotend (`1.75 mm`), `0.6 mm` hardened steel default (`0.4 / 0.6 / 0.8 / 1.0 mm`)
- **Thermal Limits:** Nozzle `300°C`, Hotbed `120°C`, Active Heated Chamber `60°C` (`M141`/`M191`)
- **Motion Limits:** `80 mm/s` standard, `150 mm/s` max, `0.1–0.4 mm` layer height
- **Supported Filaments (12):** `PLA`, `ABS`, `PETG`, `PA`, `ASA`, `PET`, `TPU`, `PC`, `PC-ABS`, `PLA-CF`, `PA-CF`, `PET-CF`

## Features

- **Prepare Stage:** Import `.stl`, `.obj`, `.3mf`, or load 5 procedural M500 sample models. Move, Rotate, Scale (`TransformControls`), Lay Flat on Face, Mirror, Planar Z Cut, Batch Clone, 2D Auto-Arrange, Measure caliper, Overhang Inspector, and Undo/Redo.
- **Built-in Slicer & Preview Stage:** Slices meshes asynchronously in a Web Worker (or main-thread fallback in offline standalone mode) with 6 infill patterns (`rectilinear`, `grid`, `gyroid`, `honeycomb`, `cubic`, `lightning`), Normal/Tree overhang supports, Brim/Skirt adhesion, Sermoon M500 Start/End G-code macros (`M141`/`M191`, `G28`, optional `G29` (off by default, as in Creality's own test files), `M106 P3` HEPA purifier, `M84`, optional `M81`), Preflight Advisor with one-click fixes, layer scrubber, color schemes (`Line Type` / `Speed` / `Flow`), G-code inspector, and `.gcode` export.
- **Device Stage:** Real-time triple temperature graph, preheat presets, chamber/model fans & HEPA purifier controls, XYZ jog pad & homing, Sprite feed/retract with `< 170°C` cold-extrusion protection, CR-Touch 5×5 bed mesh heatmap + 3-point auxiliary leveling guide, chamber camera view, G-code console, file queue, and `M112` E-STOP. Supports:
  - Built-in **Virtual Sermoon M500** simulator (Node backend or offline browser mode)
  - **Creality OS LAN WebSocket** (`ws://<printer-ip>:9999`)
  - **Klipper / Moonraker** (`http/ws://<printer-ip>:7125`)

## Quick Start (Full App + LAN Printer Control)

```bash
npm install
npm run dev
```

Open `http://localhost:5173` in Chrome. Vite proxies `/api` and `/ws` to the local Node.js backend running on port `3001`.

## Standalone Single-File HTML Build

Bundle the frontend, 3D viewports, slicer, and offline browser simulator into a single HTML file you can open directly in Chrome:

```bash
npm run build:standalone
# Output: dist-standalone/creality-print-m500.html
```

## macOS App

Build a self-contained app (Apple Silicon) with the local server included, so no terminal is needed to use it:

```bash
npm run dist:mac
# Output: release/mac-arm64/Creality Print M500.app and a .dmg
```

The app is signed ad hoc, not notarized: build it on the Mac that will run it. On first use macOS asks for local network access, which printer control needs.

## Tests & Build

```bash
npm test          # Vitest unit & backend integration suites
npm run build     # TypeScript check + production Vite build
```

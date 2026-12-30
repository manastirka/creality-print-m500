import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type * as THREE from 'three';
import { createDefaultSettings, FILAMENT_PRESETS, PROCESS_PRESETS } from './config/m500Profile.ts';
import {
  autoArrangeModels,
  computeLayFlatRotation,
  computeWorldBounds,
  extractWorldTriangles,
  mirrorGeometry,
  planarCutGeometry,
  snapTransformToBed,
} from './geometry/meshOperations.ts';
import { loadModelFile } from './geometry/modelLoaders.ts';
import { createSampleModel, type SampleModelId } from './geometry/sampleModels.ts';
import { slicePlateSync } from './slicer/gcodeGenerator.ts';
import { parseGcodeToSliceResult } from './slicer/gcodeParser.ts';
import type {
  FilamentId,
  ModelTransform,
  PreflightFix,
  PrinterBounds,
  SliceResult,
  SliceSettings,
  SlicerWorkerRequest,
  SlicerWorkerResponse,
} from './types/slicer.ts';
import { usePrinterTelemetry } from './hooks/usePrinterTelemetry.ts';
import { isStandaloneMode, printerApi } from './services/printerApi.ts';
import { downloadTextFile } from './utils/format.ts';
import { TopBar, type AppStage } from './components/TopBar.tsx';
import { LeftSidebar } from './components/LeftSidebar.tsx';
import { PrepareStage } from './components/PrepareStage.tsx';
import { PreviewStage } from './components/PreviewStage.tsx';
import { DeviceStage } from './components/DeviceStage.tsx';
import { SpecsModal } from './components/SpecsModal.tsx';
import { ConnectionModal } from './components/ConnectionModal.tsx';
import type { PrinterConnectionConfig } from './types/printer.ts';

interface SceneModel {
  id: string;
  name: string;
  geometry: THREE.BufferGeometry;
  triangleCount: number;
  transform: ModelTransform;
  color: string;
  visible: boolean;
  locked: boolean;
  bounds: PrinterBounds;
}

interface ToastItem {
  id: number;
  msg: string;
  kind: 'info' | 'success' | 'error';
}

function makeTransform(x = 255, y = 255): ModelTransform {
  return { x, y, z: 0, rotX: 0, rotY: 0, rotZ: 0, scaleX: 1, scaleY: 1, scaleZ: 1 };
}

function createModelEntity(name: string, geometry: THREE.BufferGeometry, color: string, x = 255, y = 255): SceneModel {
  const baseT = makeTransform(x, y);
  const snapped = snapTransformToBed(geometry, baseT);
  const bounds = computeWorldBounds(geometry, snapped);
  const triCount = Math.floor(geometry.getAttribute('position').count / 3);
  return {
    id: `obj-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    geometry,
    triangleCount: triCount,
    transform: snapped,
    color,
    visible: true,
    locked: false,
    bounds,
  };
}

export function App() {
  const [stage, setStage] = useState<AppStage>('prepare');
  const [settings, setSettings] = useState<SliceSettings>(() => createDefaultSettings());
  const [models, setModels] = useState<SceneModel[]>(() => {
    const sample = createSampleModel('flange_bracket');
    return [createModelEntity(sample.name, sample.geometry, FILAMENT_PRESETS.PLA.colorHex, 255, 255)];
  });
  const [selectedId, setSelectedId] = useState<string | null>(() => null);
  const [showOverhangs, setShowOverhangs] = useState(false);
  const [showSpecs, setShowSpecs] = useState(false);
  const [showConnModal, setShowConnModal] = useState(false);

  // Undo / Redo stacks for transforms (compact snapshots)
  const [undoStack, setUndoStack] = useState<Record<string, ModelTransform>[]>([]);
  const [redoStack, setRedoStack] = useState<Record<string, ModelTransform>[]>([]);

  // Slicing state
  const [slicing, setSlicing] = useState(false);
  const [sliceProgress, setSliceProgress] = useState(0);
  const [sliceStageText, setSliceStageText] = useState('');
  const [sliceResult, setSliceResult] = useState<SliceResult | null>(null);
  const [sendingPrint, setSendingPrint] = useState(false);

  // Toasts
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastSeq = useRef(1);
  const modelFileRef = useRef<HTMLInputElement>(null);
  const gcodeFileRef = useRef<HTMLInputElement>(null);
  const workerRef = useRef<Worker | null>(null);

  const { status: printerStatus, setStatus: setPrinterStatus } = usePrinterTelemetry();

  const notify = useCallback((msg: string, kind: 'info' | 'success' | 'error' = 'info') => {
    const id = toastSeq.current++;
    setToasts((prev) => [...prev.slice(-3), { id, msg, kind }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  // Auto-select initial default model
  useEffect(() => {
    if (!selectedId && models.length > 0) {
      setSelectedId(models[0].id);
    }
  }, [models, selectedId]);

  const snapshotTransforms = useCallback((list: SceneModel[]) => {
    const snap: Record<string, ModelTransform> = {};
    for (const m of list) snap[m.id] = { ...m.transform };
    return snap;
  }, []);

  const pushUndo = useCallback((list: SceneModel[]) => {
    setUndoStack((u) => [...u.slice(-24), snapshotTransforms(list)]);
    setRedoStack([]);
  }, [snapshotTransforms]);

  const handleUpdateSettings = useCallback((patch: Partial<SliceSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleSelectFilament = useCallback((id: FilamentId) => {
    const f = FILAMENT_PRESETS[id];
    setSettings((prev) => ({
      ...prev,
      filamentId: f.id,
      nozzleTemp: f.nozzleTemp,
      nozzleTempFirstLayer: f.nozzleTempFirstLayer,
      bedTemp: f.bedTemp,
      bedTempFirstLayer: f.bedTempFirstLayer,
      chamberTemp: f.chamberTemp,
      modelFanSpeed: f.modelFanSpeed,
      chamberFanSpeed: f.chamberFanSpeed,
      enableAirPurifier: f.airPurifier,
      retractLength: f.retractLengthMm,
      retractSpeed: f.retractSpeedMmS,
      adhesionType: f.brimRecommended ? 'brim' : prev.adhesionType,
    }));
    setModels((prev) => prev.map((m) => ({ ...m, color: f.colorHex })));
    notify(`Loaded Sermoon M500 profile for ${f.name}`, 'info');
  }, [notify]);

  const handleApplyPreset = useCallback((presetId: string) => {
    const p = PROCESS_PRESETS.find((x) => x.id === presetId);
    if (!p) return;
    setSettings((prev) => ({
      ...prev,
      layerHeight: p.layerHeight,
      initialLayerHeight: p.initialLayerHeight,
      wallLoops: p.wallLoops,
      topShellLayers: p.topShellLayers,
      bottomShellLayers: p.bottomShellLayers,
      infillDensity: p.infillDensity,
      infillPattern: p.infillPattern,
      printSpeed: p.printSpeed,
      outerWallSpeed: p.outerWallSpeed,
      innerWallSpeed: p.innerWallSpeed,
      infillSpeed: p.infillSpeed,
      topBottomSpeed: p.topBottomSpeed,
      firstLayerSpeed: p.firstLayerSpeed,
    }));
  }, []);

  const handleLoadSample = useCallback((id: SampleModelId) => {
    const sample = createSampleModel(id);
    const color = FILAMENT_PRESETS[settings.filamentId].colorHex;
    const entity = createModelEntity(sample.name, sample.geometry, color, 255, 255);
    setModels([entity]);
    setSelectedId(entity.id);
    setSliceResult(null);
    setStage('prepare');
    notify(`Loaded sample: ${sample.name}`, 'success');
  }, [settings.filamentId, notify]);

  const importModelFile = useCallback(async (file: File) => {
    try {
      const loaded = await loadModelFile(file);
      const color = FILAMENT_PRESETS[settings.filamentId].colorHex;
      const entity = createModelEntity(loaded.name, loaded.geometry, color, 255, 255);
      setModels((prev) => {
        const nextList = [...prev, entity];
        const arranged = autoArrangeModels(
          nextList.map((m) => ({ id: m.id, sizeX: m.bounds.sizeX, sizeY: m.bounds.sizeY, transform: m.transform }))
        );
        return nextList.map((m) => {
          const pos = arranged.get(m.id);
          if (!pos) return m;
          const t = { ...m.transform, x: pos.x, y: pos.y };
          return { ...m, transform: t, bounds: computeWorldBounds(m.geometry, t) };
        });
      });
      setSelectedId(entity.id);
      setSliceResult(null);
      notify(`Imported ${loaded.name} (${loaded.triangleCount.toLocaleString()} tris)`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load model', 'error');
    }
  }, [settings.filamentId, notify]);

  const handleModelFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await importModelFile(file);
    e.target.value = '';
  };

  const importGcodeFile = useCallback(async (file: File) => {
    try {
      const text = await file.text();
      const parsed = parseGcodeToSliceResult(text, file.name);
      setSliceResult(parsed);
      setStage('preview');
      notify(`Loaded G-code preview: ${file.name} (${parsed.stats.layerCount} layers)`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to parse G-code', 'error');
    }
  }, [notify]);

  const handleGcodeFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await importGcodeFile(file);
    e.target.value = '';
  };

  const handleDropFile = useCallback(
    (file: File) => {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.gcode') || lower.endsWith('.gco')) {
        void importGcodeFile(file);
      } else {
        void importModelFile(file);
      }
    },
    [importGcodeFile, importModelFile]
  );

  const handleTransformChange = useCallback((id: string, next: ModelTransform, recordHistory = false) => {
    setModels((prev) => {
      if (recordHistory) pushUndo(prev);
      return prev.map((m) => {
        if (m.id !== id) return m;
        return { ...m, transform: next, bounds: computeWorldBounds(m.geometry, next) };
      });
    });
  }, [pushUndo]);

  const handleLayFlatFace = useCallback((id: string, worldNormal: THREE.Vector3) => {
    setModels((prev) => {
      pushUndo(prev);
      return prev.map((m) => {
        if (m.id !== id) return m;
        const rot = computeLayFlatRotation(m.transform, worldNormal);
        const rotated = { ...m.transform, ...rot };
        const snapped = snapTransformToBed(m.geometry, rotated);
        return { ...m, transform: snapped, bounds: computeWorldBounds(m.geometry, snapped) };
      });
    });
    notify('Aligned selected face flat onto build plate', 'success');
  }, [pushUndo, notify]);

  const handleMirror = useCallback((axis: 'x' | 'y' | 'z') => {
    if (!selectedId) return;
    setModels((prev) =>
      prev.map((m) => {
        if (m.id !== selectedId) return m;
        const mirrored = mirrorGeometry(m.geometry, axis);
        const snapped = snapTransformToBed(mirrored, m.transform);
        return { ...m, geometry: mirrored, transform: snapped, bounds: computeWorldBounds(mirrored, snapped) };
      })
    );
    notify(`Mirrored model along ${axis.toUpperCase()} axis`, 'info');
  }, [selectedId, notify]);

  const handleDuplicate = useCallback((id: string) => {
    setModels((prev) => {
      const target = prev.find((m) => m.id === id);
      if (!target) return prev;
      pushUndo(prev);
      const cloneGeo = target.geometry.clone();
      const copy = createModelEntity(`${target.name} (Copy)`, cloneGeo, target.color, target.transform.x + 25, target.transform.y + 25);
      const nextList = [...prev, copy];
      const arranged = autoArrangeModels(
        nextList.map((m) => ({ id: m.id, sizeX: m.bounds.sizeX, sizeY: m.bounds.sizeY, transform: m.transform }))
      );
      setSelectedId(copy.id);
      return nextList.map((m) => {
        const pos = arranged.get(m.id);
        if (!pos) return m;
        const t = { ...m.transform, x: pos.x, y: pos.y };
        return { ...m, transform: t, bounds: computeWorldBounds(m.geometry, t) };
      });
    });
  }, [pushUndo]);

  const handleBatchClone = useCallback((count: number) => {
    if (!selectedId) return;
    setModels((prev) => {
      const target = prev.find((m) => m.id === selectedId);
      if (!target) return prev;
      pushUndo(prev);
      const extras: SceneModel[] = [];
      for (let i = 1; i < count; i++) {
        extras.push(createModelEntity(`${target.name} #${i + 1}`, target.geometry.clone(), target.color, 255, 255));
      }
      const nextList = [...prev, ...extras];
      const arranged = autoArrangeModels(
        nextList.map((m) => ({ id: m.id, sizeX: m.bounds.sizeX, sizeY: m.bounds.sizeY, transform: m.transform }))
      );
      return nextList.map((m) => {
        const pos = arranged.get(m.id);
        if (!pos) return m;
        const t = { ...m.transform, x: pos.x, y: pos.y };
        return { ...m, transform: t, bounds: computeWorldBounds(m.geometry, t) };
      });
    });
    notify(`Created ${count}-part batch array on 510×510 mm plate`, 'success');
  }, [selectedId, pushUndo, notify]);

  const handleAutoArrange = useCallback(() => {
    setModels((prev) => {
      pushUndo(prev);
      const arranged = autoArrangeModels(
        prev.map((m) => ({ id: m.id, sizeX: m.bounds.sizeX, sizeY: m.bounds.sizeY, transform: m.transform }))
      );
      return prev.map((m) => {
        const pos = arranged.get(m.id);
        if (!pos) return m;
        const t = snapTransformToBed(m.geometry, { ...m.transform, x: pos.x, y: pos.y });
        return { ...m, transform: t, bounds: computeWorldBounds(m.geometry, t) };
      });
    });
    notify('Auto-arranged all models inside 510×510 mm plate', 'success');
  }, [pushUndo, notify]);

  const handlePlanarCut = useCallback((cutHeightMm: number) => {
    if (!selectedId) return;
    setModels((prev) => {
      const target = prev.find((m) => m.id === selectedId);
      if (!target) return prev;
      const localY = cutHeightMm / Math.max(0.1, target.transform.scaleY);
      const { lower, upper } = planarCutGeometry(target.geometry, localY);
      if (!lower || !upper) {
        notify('Cut plane does not split the model into two parts.', 'error');
        return prev;
      }
      pushUndo(prev);
      const partA = createModelEntity(`${target.name} (Lower)`, lower, target.color, target.transform.x - 40, target.transform.y);
      const partB = createModelEntity(`${target.name} (Upper)`, upper, target.color, target.transform.x + 40, target.transform.y);
      partA.transform.scaleX = partB.transform.scaleX = target.transform.scaleX;
      partA.transform.scaleY = partB.transform.scaleY = target.transform.scaleY;
      partA.transform.scaleZ = partB.transform.scaleZ = target.transform.scaleZ;
      partA.bounds = computeWorldBounds(partA.geometry, partA.transform);
      partB.bounds = computeWorldBounds(partB.geometry, partB.transform);
      const nextList = prev.filter((m) => m.id !== selectedId).concat([partA, partB]);
      const arranged = autoArrangeModels(
        nextList.map((m) => ({ id: m.id, sizeX: m.bounds.sizeX, sizeY: m.bounds.sizeY, transform: m.transform }))
      );
      setSelectedId(partA.id);
      notify('Split model into capped Lower & Upper halves', 'success');
      return nextList.map((m) => {
        const pos = arranged.get(m.id);
        if (!pos) return m;
        const t = { ...m.transform, x: pos.x, y: pos.y };
        return { ...m, transform: t, bounds: computeWorldBounds(m.geometry, t) };
      });
    });
  }, [selectedId, pushUndo, notify]);

  const handleDropToBed = useCallback((id?: string) => {
    const tid = id || selectedId;
    if (!tid) return;
    setModels((prev) => {
      pushUndo(prev);
      return prev.map((m) => {
        if (m.id !== tid) return m;
        const t = snapTransformToBed(m.geometry, m.transform);
        return { ...m, transform: t, bounds: computeWorldBounds(m.geometry, t) };
      });
    });
  }, [selectedId, pushUndo]);

  const handleDelete = useCallback((id?: string) => {
    const tid = id || selectedId;
    if (!tid) return;
    setModels((prev) => {
      const next = prev.filter((m) => m.id !== tid);
      if (selectedId === tid) setSelectedId(next[0]?.id ?? null);
      return next;
    });
  }, [selectedId]);

  const handleUndo = useCallback(() => {
    setUndoStack((u) => {
      if (u.length === 0) return u;
      const last = u[u.length - 1];
      setModels((curr) => {
        setRedoStack((r) => [...r, snapshotTransforms(curr)]);
        return curr.map((m) => {
          const t = last[m.id];
          if (!t) return m;
          return { ...m, transform: t, bounds: computeWorldBounds(m.geometry, t) };
        });
      });
      return u.slice(0, -1);
    });
  }, [snapshotTransforms]);

  const handleRedo = useCallback(() => {
    setRedoStack((r) => {
      if (r.length === 0) return r;
      const nextSnap = r[r.length - 1];
      setModels((curr) => {
        setUndoStack((u) => [...u, snapshotTransforms(curr)]);
        return curr.map((m) => {
          const t = nextSnap[m.id];
          if (!t) return m;
          return { ...m, transform: t, bounds: computeWorldBounds(m.geometry, t) };
        });
      });
      return r.slice(0, -1);
    });
  }, [snapshotTransforms]);

  const runSlice = useCallback((overrideSettings?: SliceSettings) => {
    const activeModels = models.filter((m) => m.visible);
    if (activeModels.length === 0) {
      notify('No visible models on the build plate to slice.', 'error');
      return;
    }
    const useSettings = overrideSettings ?? settings;
    const filament = FILAMENT_PRESETS[useSettings.filamentId];
    const cleanName = activeModels[0].name.replace(/[^a-zA-Z0-9_-]/g, '_');
    const jobName = `${cleanName}_${filament.id}_M500.gcode`;

    workerRef.current?.terminate();
    setSlicing(true);
    setSliceProgress(5);
    setSliceStageText('Extracting triangles...');

    const meshInputs = activeModels.map((m) => ({
      id: m.id,
      name: m.name,
      triangles: extractWorldTriangles(m.geometry, m.transform),
      bounds: m.bounds,
    }));

    if (isStandaloneMode()) {
      window.setTimeout(() => {
        try {
          const res = slicePlateSync(meshInputs, useSettings, filament, jobName, (pct, stg) => {
            setSliceProgress(pct);
            setSliceStageText(stg);
          });
          setSliceResult(res);
          setSlicing(false);
          setSliceProgress(100);
          setStage('preview');
          notify(`Sliced ${res.stats.layerCount} layers in M500 G-code`, 'success');
        } catch (err) {
          setSlicing(false);
          notify(err instanceof Error ? err.message : 'Slicing failed.', 'error');
        }
      }, 20);
      return;
    }

    const worker = new Worker(new URL('./slicer/slicer.worker.ts', import.meta.url), { type: 'module' });
    workerRef.current = worker;

    const transfers = Array.from(new Set(meshInputs.map((mi) => mi.triangles.buffer))) as Transferable[];

    worker.onmessage = (ev: MessageEvent<SlicerWorkerResponse>) => {
      const msg = ev.data;
      if (msg.type === 'progress') {
        setSliceProgress(msg.percent);
        setSliceStageText(msg.stage);
      } else if (msg.type === 'done') {
        setSliceResult(msg.result);
        setSlicing(false);
        setSliceProgress(100);
        setStage('preview');
        notify(`Sliced ${msg.result.stats.layerCount} layers in M500 G-code`, 'success');
        worker.terminate();
      } else if (msg.type === 'error') {
        setSlicing(false);
        notify(msg.message, 'error');
        worker.terminate();
      }
    };

    worker.onerror = (err) => {
      const detail = err.message || err.filename || 'Worker error';
      console.error('[Slicer Worker Error]', detail, err);
      worker.terminate();
      try {
        const fallbackInputs = activeModels.map((m) => ({
          id: m.id,
          name: m.name,
          triangles: extractWorldTriangles(m.geometry, m.transform),
          bounds: m.bounds,
        }));
        const res = slicePlateSync(fallbackInputs, useSettings, filament, jobName);
        setSliceResult(res);
        setSlicing(false);
        setSliceProgress(100);
        setStage('preview');
        notify(`Sliced ${res.stats.layerCount} layers (main-thread fallback)`, 'success');
      } catch (fallbackErr) {
        setSlicing(false);
        notify(
          fallbackErr instanceof Error ? fallbackErr.message : `Slicer error: ${detail}`,
          'error'
        );
      }
    };

    const req: SlicerWorkerRequest = {
      type: 'slice',
      meshes: meshInputs,
      settings: useSettings,
      filament,
      jobName,
    };
    worker.postMessage(req, transfers);
  }, [models, settings, notify]);

  const handleApplyPreflightFix = useCallback((fix: PreflightFix) => {
    const next = { ...settings, ...fix.patch };
    setSettings(next);
    runSlice(next);
  }, [settings, runSlice]);

  const handleSendAndPrint = useCallback(async (result: SliceResult) => {
    setSendingPrint(true);
    try {
      const uploaded = await printerApi.uploadGcodeText(result.jobName, result.gcode);
      const nextStatus = await printerApi.startPrint(uploaded.file.name);
      setPrinterStatus(nextStatus);
      setStage('device');
      notify(`Sent ${uploaded.file.name} to Sermoon M500 & started heating`, 'success');
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Failed to send print job', 'error');
    } finally {
      setSendingPrint(false);
    }
  }, [notify, setPrinterStatus]);

  const handleEstop = useCallback(async () => {
    try {
      const next = await printerApi.estop();
      setPrinterStatus(next);
      notify('EMERGENCY STOP (M112) sent to Sermoon M500', 'error');
    } catch (e) {
      notify(e instanceof Error ? e.message : 'E-Stop failed', 'error');
    }
  }, [notify, setPrinterStatus]);

  const handleExportProject = useCallback(() => {
    const payload = {
      app: 'Creality Print M500',
      printer: 'Creality Sermoon M500',
      settings,
      objects: models.map((m) => ({ name: m.name, transform: m.transform, triangleCount: m.triangleCount })),
    };
    downloadTextFile('M500_Project.json', JSON.stringify(payload, null, 2), 'application/json');
    notify('Exported project JSON', 'success');
  }, [models, settings, notify]);

  const handleConnectPrinter = useCallback(
    async (cfg: PrinterConnectionConfig) => {
      const next = await printerApi.connect(cfg);
      setPrinterStatus(next);
      notify(`Connected: ${next.model}`, 'success');
    },
    [notify, setPrinterStatus]
  );

  const selectedModel = useMemo(
    () => models.find((m) => m.id === selectedId) ?? null,
    [models, selectedId]
  );

  return (
    <div className="app-shell">
      <input ref={modelFileRef} type="file" accept=".stl,.obj,.3mf" hidden onChange={handleModelFilePicked} />
      <input ref={gcodeFileRef} type="file" accept=".gcode,.gco" hidden onChange={handleGcodeFilePicked} />

      <TopBar
        stage={stage}
        onStageChange={setStage}
        hasSliceResult={Boolean(sliceResult)}
        layerCount={sliceResult?.stats.layerCount ?? 0}
        printerStatus={printerStatus}
        onImportModel={() => modelFileRef.current?.click()}
        onImportGcode={() => gcodeFileRef.current?.click()}
        onLoadSample={handleLoadSample}
        onExportProject={handleExportProject}
        onClearPlate={() => {
          setModels([]);
          setSelectedId(null);
          setSliceResult(null);
          notify('Cleared build plate', 'info');
        }}
        onOpenSpecs={() => setShowSpecs(true)}
        onOpenConnection={() => setShowConnModal(true)}
        onEstop={handleEstop}
      />

      {stage === 'prepare' && (
        <div className="stage-container">
          <LeftSidebar
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
            onSelectFilament={handleSelectFilament}
            onApplyPreset={handleApplyPreset}
            objects={models.map((m) => ({
              id: m.id,
              name: m.name,
              triangleCount: m.triangleCount,
              visible: m.visible,
              locked: m.locked,
              bounds: m.bounds,
            }))}
            selectedId={selectedId}
            onSelectObject={setSelectedId}
            onToggleVisible={(id) =>
              setModels((prev) => prev.map((m) => (m.id === id ? { ...m, visible: !m.visible } : m)))
            }
            onToggleLocked={(id) =>
              setModels((prev) => prev.map((m) => (m.id === id ? { ...m, locked: !m.locked } : m)))
            }
            onDuplicateObject={handleDuplicate}
            onDeleteObject={handleDelete}
            onDropToBed={handleDropToBed}
          />
          <PrepareStage
            models={models.map((m) => ({
              id: m.id,
              geometry: m.geometry,
              transform: m.transform,
              color: m.color,
              visible: m.visible,
              locked: m.locked,
              inBounds: m.bounds.inBounds,
            }))}
            selectedId={selectedId}
            selectedModel={
              selectedModel
                ? {
                    id: selectedModel.id,
                    name: selectedModel.name,
                    transform: selectedModel.transform,
                    bounds: selectedModel.bounds,
                  }
                : null
            }
            showOverhangs={showOverhangs}
            overhangAngle={settings.supportOverhangAngle}
            canUndo={undoStack.length > 0}
            canRedo={redoStack.length > 0}
            slicing={slicing}
            sliceProgress={sliceProgress}
            sliceStageText={sliceStageText}
            onSelect={setSelectedId}
            onTransformChange={handleTransformChange}
            onLayFlatFace={handleLayFlatFace}
            onImport={() => modelFileRef.current?.click()}
            onDropFile={handleDropFile}
            onMirror={handleMirror}
            onClone={() => selectedId && handleDuplicate(selectedId)}
            onBatchClone={handleBatchClone}
            onAutoArrange={handleAutoArrange}
            onPlanarCut={handlePlanarCut}
            onDropToBed={() => handleDropToBed()}
            onToggleOverhangs={() => setShowOverhangs((v) => !v)}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onDelete={() => handleDelete()}
            onSlice={() => runSlice()}
          />
        </div>
      )}

      {stage === 'preview' && (
        <PreviewStage
          sliceResult={sliceResult}
          sending={sendingPrint}
          onApplyPreflightFix={handleApplyPreflightFix}
          onSendAndPrint={handleSendAndPrint}
          onGoPrepare={() => setStage('prepare')}
        />
      )}

      {stage === 'device' && (
        <DeviceStage
          status={printerStatus}
          onStatusUpdate={setPrinterStatus}
          onNotify={notify}
        />
      )}

      {showSpecs && <SpecsModal onClose={() => setShowSpecs(false)} />}

      {showConnModal && printerStatus && (
        <ConnectionModal
          currentMode={printerStatus.mode}
          currentHost={printerStatus.host}
          currentPort={printerStatus.port}
          onClose={() => setShowConnModal(false)}
          onConnect={handleConnectPrinter}
        />
      )}

      <div className="toast-container" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.msg}
          </div>
        ))}
      </div>
    </div>
  );
}

export default App;

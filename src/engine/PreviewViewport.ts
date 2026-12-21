import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { printerToThree } from '../utils/coords.ts';
import { createM500BuildVolume, createSpritePrinthead, type BuildVolumeAssembly } from './M500SceneBuilder.ts';
import type { PreviewLayer, ToolpathFeature } from '../types/slicer.ts';

export type PreviewColorMode = 'feature' | 'speed' | 'flow';

export const FEATURE_COLORS: Record<ToolpathFeature, string> = {
  outer_wall: '#F97316',
  inner_wall: '#FACC15',
  top_bottom: '#38BDF8',
  infill: '#EF4444',
  support: '#10B981',
  brim_skirt: '#3B82F6',
  travel: '#64748B',
};

function speedToColor(speed: number): THREE.Color {
  const t = Math.max(0, Math.min(1, (speed - 20) / 130));
  const c = new THREE.Color();
  c.setHSL(0.62 - t * 0.62, 0.9, 0.56); // blue -> cyan -> green -> amber -> red
  return c;
}

function flowToColor(flow: number): THREE.Color {
  const t = Math.max(0, Math.min(1, flow / 24));
  const c = new THREE.Color();
  c.setHSL(0.58 - t * 0.58, 0.92, 0.55);
  return c;
}

interface BuiltFeatureGroup {
  feature: ToolpathFeature;
  line: THREE.LineSegments;
  /** Cumulative vertex end index per layer (length = layerCount) */
  layerEndVertex: Int32Array;
}

export class PreviewViewport {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private orbit: OrbitControls;
  private buildVolume: BuildVolumeAssembly;
  private printhead: THREE.Group;

  private toolpathGroup = new THREE.Group();
  private featureLines = new Map<ToolpathFeature, BuiltFeatureGroup>();
  private layers: PreviewLayer[] = [];
  private activeLayer = 0;
  private colorMode: PreviewColorMode = 'feature';
  private visibleFeatures: Record<ToolpathFeature, boolean> = {
    outer_wall: true,
    inner_wall: true,
    top_bottom: true,
    infill: true,
    support: true,
    brim_skirt: true,
    travel: false,
  };

  private resizeObserver: ResizeObserver;
  private rafId = 0;
  private disposed = false;

  constructor(container: HTMLElement) {
    this.container = container;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x11161d);

    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(42, w / h, 1, 5000);
    this.camera.position.set(420, 320, 500);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    container.appendChild(this.renderer.domElement);

    const hemi = new THREE.HemisphereLight(0xdce7f5, 0x1b212c, 0.95);
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight(0xffffff, 1.2);
    key.position.set(400, 700, 400);
    this.scene.add(key);

    this.buildVolume = createM500BuildVolume();
    this.scene.add(this.buildVolume.root);

    this.scene.add(this.toolpathGroup);
    this.printhead = createSpritePrinthead();
    this.printhead.visible = false;
    this.scene.add(this.printhead);

    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.target.set(0, 45, 0);
    this.orbit.update();

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    const animate = () => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(animate);
      this.orbit.update();
      this.renderer.render(this.scene, this.camera);
    };
    animate();
  }

  private handleResize(): void {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private clearToolpaths(): void {
    for (const fg of this.featureLines.values()) {
      this.toolpathGroup.remove(fg.line);
      fg.line.geometry.dispose();
      (fg.line.material as THREE.Material).dispose();
    }
    this.featureLines.clear();
  }

  public loadLayers(layers: PreviewLayer[]): void {
    this.layers = layers;
    this.rebuildBuffers();
    this.activeLayer = Math.max(0, layers.length - 1);
    this.applyDrawRange();
    this.fitToToolpaths();
  }

  private rebuildBuffers(): void {
    this.clearToolpaths();
    const layerCount = this.layers.length;
    if (layerCount === 0) return;

    const features: ToolpathFeature[] = [
      'outer_wall',
      'inner_wall',
      'top_bottom',
      'infill',
      'support',
      'brim_skirt',
      'travel',
    ];

    for (const feat of features) {
      let totalVerts = 0;
      for (const layer of this.layers) {
        for (const batch of layer.segments) {
          if (batch.feature === feat) {
            totalVerts += batch.positions.length / 3;
          }
        }
      }
      if (totalVerts === 0) continue;

      const positions = new Float32Array(totalVerts * 3);
      const colors = new Float32Array(totalVerts * 3);
      const layerEndVertex = new Int32Array(layerCount);
      const baseCol = new THREE.Color(FEATURE_COLORS[feat]);

      let vCursor = 0;
      for (let L = 0; L < layerCount; L++) {
        for (const batch of this.layers[L].segments) {
          if (batch.feature !== feat) continue;
          const segCount = batch.speeds.length;
          for (let s = 0; s < segCount; s++) {
            const p0 = printerToThree(
              batch.positions[s * 6],
              batch.positions[s * 6 + 1],
              batch.positions[s * 6 + 2]
            );
            const p1 = printerToThree(
              batch.positions[s * 6 + 3],
              batch.positions[s * 6 + 4],
              batch.positions[s * 6 + 5]
            );
            const o = vCursor * 3;
            positions[o] = p0.x; positions[o + 1] = p0.y; positions[o + 2] = p0.z;
            positions[o + 3] = p1.x; positions[o + 4] = p1.y; positions[o + 5] = p1.z;

            let col = baseCol;
            if (this.colorMode === 'speed') col = speedToColor(batch.speeds[s]);
            else if (this.colorMode === 'flow') col = flowToColor(batch.flows[s]);

            colors[o] = col.r; colors[o + 1] = col.g; colors[o + 2] = col.b;
            colors[o + 3] = col.r; colors[o + 4] = col.g; colors[o + 5] = col.b;
            vCursor += 2;
          }
        }
        layerEndVertex[L] = vCursor;
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

      const mat = new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: feat === 'travel',
        opacity: feat === 'travel' ? 0.32 : 0.95,
      });

      const line = new THREE.LineSegments(geo, mat);
      line.visible = this.visibleFeatures[feat];
      this.toolpathGroup.add(line);
      this.featureLines.set(feat, { feature: feat, line, layerEndVertex });
    }
  }

  public setColorMode(mode: PreviewColorMode): void {
    if (this.colorMode === mode) return;
    this.colorMode = mode;
    this.rebuildBuffers();
    this.applyDrawRange();
  }

  public setFeatureVisibility(visible: Record<ToolpathFeature, boolean>): void {
    this.visibleFeatures = { ...visible };
    for (const [feat, fg] of this.featureLines.entries()) {
      fg.line.visible = this.visibleFeatures[feat];
    }
  }

  public setLayerRange(maxLayerIndex: number, stepRatio = 1): void {
    this.activeLayer = Math.max(0, Math.min(this.layers.length - 1, maxLayerIndex));
    this.applyDrawRange();
    this.updateNozzlePosition(stepRatio);
  }

  private applyDrawRange(): void {
    if (this.layers.length === 0) return;
    for (const fg of this.featureLines.values()) {
      const endV = fg.layerEndVertex[this.activeLayer] ?? 0;
      fg.line.geometry.setDrawRange(0, endV);
    }
  }

  private updateNozzlePosition(stepRatio: number): void {
    const layer = this.layers[this.activeLayer];
    if (!layer) {
      this.printhead.visible = false;
      return;
    }
    // Collect active layer extrusion positions for nozzle playback
    const segs: number[] = [];
    for (const b of layer.segments) {
      if (b.feature === 'travel') continue;
      for (let i = 0; i < b.positions.length; i += 6) {
        segs.push(b.positions[i + 3], b.positions[i + 4], b.positions[i + 5]);
      }
    }
    if (segs.length === 0) {
      this.printhead.visible = false;
      return;
    }
    const totalPts = segs.length / 3;
    const idx = Math.min(totalPts - 1, Math.max(0, Math.floor(stepRatio * (totalPts - 1))));
    const px = segs[idx * 3];
    const py = segs[idx * 3 + 1];
    const pz = segs[idx * 3 + 2];
    const p3 = printerToThree(px, py, pz);
    this.printhead.position.set(p3.x, p3.y, p3.z);
    this.printhead.visible = true;
  }

  public setViewPreset(preset: 'iso' | 'top' | 'front' | 'right' | 'fit'): void {
    if (preset === 'top') {
      this.camera.position.set(0, 680, 10);
      this.orbit.target.set(0, 0, 0);
    } else if (preset === 'front') {
      this.camera.position.set(0, 140, 680);
      this.orbit.target.set(0, 50, 0);
    } else if (preset === 'right') {
      this.camera.position.set(680, 140, 0);
      this.orbit.target.set(0, 50, 0);
    } else {
      this.fitToToolpaths();
    }
    this.orbit.update();
  }

  public fitToToolpaths(): void {
    const box = new THREE.Box3();
    let has = false;
    for (const fg of this.featureLines.values()) {
      fg.line.geometry.computeBoundingBox();
      if (fg.line.geometry.boundingBox) {
        box.union(fg.line.geometry.boundingBox);
        has = true;
      }
    }
    if (!has) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 100);
    this.orbit.target.copy(center);
    this.camera.position.set(center.x + maxDim * 1.4, center.y + maxDim * 1.15, center.z + maxDim * 1.55);
    this.orbit.update();
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.clearToolpaths();
    this.buildVolume.dispose();
    this.orbit.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

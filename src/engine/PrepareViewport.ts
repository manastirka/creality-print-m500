import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { BED_DEPTH, BED_WIDTH, printerToThree, threeToPrinter } from '../utils/coords.ts';
import { buildTransformMatrix, computeOverhangVertexColors } from '../geometry/meshOperations.ts';
import { createM500BuildVolume, type BuildVolumeAssembly } from './M500SceneBuilder.ts';
import type { ModelTransform } from '../types/slicer.ts';

export type PrepareToolMode =
  | 'select'
  | 'translate'
  | 'rotate'
  | 'scale'
  | 'lay_flat'
  | 'cut'
  | 'measure';

export type DisplayMode = 'solid' | 'wireframe' | 'xray';
export type ViewPreset = 'iso' | 'top' | 'front' | 'right' | 'fit';

export interface SceneModelData {
  id: string;
  geometry: THREE.BufferGeometry;
  transform: ModelTransform;
  color: string;
  visible: boolean;
  locked: boolean;
  inBounds: boolean;
}

export interface PrepareViewportCallbacks {
  onSelect: (id: string | null) => void;
  onTransformChange: (id: string, next: ModelTransform) => void;
  onLayFlatFace: (id: string, worldNormal: THREE.Vector3) => void;
  onMeasureUpdate: (distanceMm: number | null) => void;
}

export class PrepareViewport {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private orbit: OrbitControls;
  private transformControls: TransformControls;
  private buildVolume: BuildVolumeAssembly;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();

  private meshes = new Map<string, THREE.Mesh>();
  private modelData = new Map<string, SceneModelData>();
  private selectedId: string | null = null;
  private toolMode: PrepareToolMode = 'select';
  private displayMode: DisplayMode = 'solid';
  private showOverhangs = false;
  private overhangAngle = 50;

  private normalArrow: THREE.ArrowHelper;
  private cutPlane: THREE.Mesh;
  private measurePoints: THREE.Vector3[] = [];
  private measureGroup: THREE.Group;

  private callbacks: PrepareViewportCallbacks;
  private resizeObserver: ResizeObserver;
  private rafId = 0;
  private disposed = false;

  constructor(container: HTMLElement, callbacks: PrepareViewportCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x131820);

    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    this.camera = new THREE.PerspectiveCamera(42, w / h, 1, 5000);
    this.camera.position.set(520, 420, 620);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    container.appendChild(this.renderer.domElement);

    // Studio CAD 3-point lighting
    const hemi = new THREE.HemisphereLight(0xdce7f5, 0x1b212c, 0.9);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffffff, 1.35);
    key.position.set(420, 760, 520);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.near = 100;
    key.shadow.camera.far = 2000;
    const d = 400;
    key.shadow.camera.left = -d;
    key.shadow.camera.right = d;
    key.shadow.camera.top = d;
    key.shadow.camera.bottom = -d;
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x88b4e8, 0.45);
    rim.position.set(-450, 320, -450);
    this.scene.add(rim);

    // Sermoon M500 build plate + chamber frame
    this.buildVolume = createM500BuildVolume();
    this.scene.add(this.buildVolume.root);

    // OrbitControls
    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.target.set(0, 60, 0);
    this.orbit.maxDistance = 2200;
    this.orbit.minDistance = 40;
    this.orbit.update();

    // TransformControls
    this.transformControls = new TransformControls(this.camera, this.renderer.domElement);
    this.transformControls.setSize(0.8);
    this.transformControls.addEventListener('dragging-changed', (ev) => {
      this.orbit.enabled = !ev.value;
    });
    this.transformControls.addEventListener('objectChange', () => {
      this.emitActiveTransform();
    });
    this.scene.add(this.transformControls.getHelper());

    // Hover normal arrow for Lay Flat tool
    this.normalArrow = new THREE.ArrowHelper(
      new THREE.Vector3(0, -1, 0),
      new THREE.Vector3(),
      42,
      0x00c48c,
      10,
      7
    );
    this.normalArrow.visible = false;
    this.scene.add(this.normalArrow);

    // Translucent planar cut preview plane
    const cutGeo = new THREE.PlaneGeometry(BED_WIDTH, BED_DEPTH);
    cutGeo.rotateX(-Math.PI / 2);
    const cutMat = new THREE.MeshBasicMaterial({
      color: 0x06b6d4,
      transparent: true,
      opacity: 0.25,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.cutPlane = new THREE.Mesh(cutGeo, cutMat);
    this.cutPlane.visible = false;
    this.scene.add(this.cutPlane);

    // Measure tool markers + line
    this.measureGroup = new THREE.Group();
    this.scene.add(this.measureGroup);

    // Pointer listeners
    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.addEventListener('pointermove', this.handlePointerMove);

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

  private updatePointer(ev: PointerEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
  }

  private emitActiveTransform(): void {
    if (!this.selectedId) return;
    const mesh = this.meshes.get(this.selectedId);
    const data = this.modelData.get(this.selectedId);
    if (!mesh || !data) return;

    const p = threeToPrinter(mesh.position.x, mesh.position.y, mesh.position.z);
    const next: ModelTransform = {
      x: Number(p.x.toFixed(2)),
      y: Number(p.y.toFixed(2)),
      z: Number(Math.max(0, p.z).toFixed(2)),
      rotX: Number(THREE.MathUtils.radToDeg(mesh.rotation.x).toFixed(1)),
      rotY: Number(THREE.MathUtils.radToDeg(mesh.rotation.y).toFixed(1)),
      rotZ: Number(THREE.MathUtils.radToDeg(mesh.rotation.z).toFixed(1)),
      scaleX: Number(Math.max(0.05, mesh.scale.x).toFixed(3)),
      scaleY: Number(Math.max(0.05, mesh.scale.y).toFixed(3)),
      scaleZ: Number(Math.max(0.05, mesh.scale.z).toFixed(3)),
    };
    this.callbacks.onTransformChange(this.selectedId, next);
  }

  private handlePointerMove = (ev: PointerEvent): void => {
    if (this.toolMode !== 'lay_flat') {
      this.normalArrow.visible = false;
      return;
    }
    this.updatePointer(ev);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets = Array.from(this.meshes.values()).filter((m) => m.visible);
    const hits = this.raycaster.intersectObjects(targets, false);
    if (hits.length > 0 && hits[0].face) {
      const hit = hits[0];
      const face = hit.face;
      if (!face) return;
      const normalMat = new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld);
      const wn = face.normal.clone().applyMatrix3(normalMat).normalize();
      this.normalArrow.position.copy(hit.point);
      this.normalArrow.setDirection(wn);
      this.normalArrow.visible = true;
    } else {
      this.normalArrow.visible = false;
    }
  };

  private handlePointerDown = (ev: PointerEvent): void => {
    if (ev.button !== 0) return;
    if (this.transformControls.dragging) return;

    this.updatePointer(ev);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets = Array.from(this.meshes.values()).filter((m) => m.visible);
    const hits = this.raycaster.intersectObjects(targets, false);

    if (this.toolMode === 'measure') {
      if (hits.length > 0) {
        const pt = hits[0].point.clone();
        if (this.measurePoints.length >= 2) {
          this.measurePoints = [];
          this.clearMeasureVisuals();
        }
        this.measurePoints.push(pt);
        this.renderMeasureVisuals();
        if (this.measurePoints.length === 2) {
          this.callbacks.onMeasureUpdate(this.measurePoints[0].distanceTo(this.measurePoints[1]));
        } else {
          this.callbacks.onMeasureUpdate(null);
        }
      }
      return;
    }

    if (this.toolMode === 'lay_flat') {
      if (hits.length > 0 && hits[0].face) {
        const id = hits[0].object.userData.modelId as string;
        const normalMat = new THREE.Matrix3().getNormalMatrix(hits[0].object.matrixWorld);
        const wn = hits[0].face.normal.clone().applyMatrix3(normalMat).normalize();
        this.callbacks.onLayFlatFace(id, wn);
      }
      return;
    }

    if (hits.length > 0) {
      const id = hits[0].object.userData.modelId as string;
      this.callbacks.onSelect(id);
    } else if (this.toolMode === 'select') {
      this.callbacks.onSelect(null);
    }
  };

  private clearMeasureVisuals(): void {
    while (this.measureGroup.children.length > 0) {
      const c = this.measureGroup.children[0];
      this.measureGroup.remove(c);
      if (c instanceof THREE.Mesh || c instanceof THREE.Line) {
        c.geometry.dispose();
        (c.material as THREE.Material).dispose();
      }
    }
  }

  private renderMeasureVisuals(): void {
    this.clearMeasureVisuals();
    for (const p of this.measurePoints) {
      const s = new THREE.Mesh(
        new THREE.SphereGeometry(2.8, 12, 12),
        new THREE.MeshBasicMaterial({ color: 0x00c48c })
      );
      s.position.copy(p);
      this.measureGroup.add(s);
    }
    if (this.measurePoints.length === 2) {
      const g = new THREE.BufferGeometry().setFromPoints(this.measurePoints);
      const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0x00c48c }));
      this.measureGroup.add(l);
    }
  }

  private buildMaterial(data: SceneModelData, isSelected: boolean): THREE.MeshStandardMaterial {
    const baseColor = !data.inBounds ? 0xef4444 : new THREE.Color(data.color).getHex();
    const mat = new THREE.MeshStandardMaterial({
      color: this.showOverhangs ? 0xffffff : baseColor,
      vertexColors: this.showOverhangs,
      roughness: 0.48,
      metalness: 0.12,
      wireframe: this.displayMode === 'wireframe',
      transparent: this.displayMode === 'xray',
      opacity: this.displayMode === 'xray' ? 0.52 : 1,
      emissive: isSelected && data.inBounds ? 0x004d37 : !data.inBounds ? 0x5f1010 : 0x000000,
      emissiveIntensity: isSelected || !data.inBounds ? 0.35 : 0,
    });
    return mat;
  }

  public syncModels(
    models: SceneModelData[],
    selectedId: string | null,
    showOverhangs: boolean,
    overhangAngle: number
  ): void {
    const overhangChanged = this.showOverhangs !== showOverhangs || this.overhangAngle !== overhangAngle;
    this.showOverhangs = showOverhangs;
    this.overhangAngle = overhangAngle;
    this.selectedId = selectedId;

    const incomingIds = new Set(models.map((m) => m.id));

    // Remove deleted meshes
    for (const [id, mesh] of this.meshes.entries()) {
      if (!incomingIds.has(id)) {
        if (this.transformControls.object === mesh) {
          this.transformControls.detach();
        }
        this.scene.remove(mesh);
        (mesh.material as THREE.Material).dispose();
        this.meshes.delete(id);
        this.modelData.delete(id);
      }
    }

    for (const item of models) {
      let mesh = this.meshes.get(item.id);
      const prev = this.modelData.get(item.id);
      const isSelected = item.id === selectedId;

      if (!mesh) {
        const mat = this.buildMaterial(item, isSelected);
        mesh = new THREE.Mesh(item.geometry, mat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData.modelId = item.id;
        this.scene.add(mesh);
        this.meshes.set(item.id, mesh);
      } else {
        if (mesh.geometry !== item.geometry) {
          mesh.geometry = item.geometry;
        }
        const prevSelected = prev?.id === selectedId;
        if (
          overhangChanged ||
          !prev ||
          prev.color !== item.color ||
          prev.inBounds !== item.inBounds ||
          prevSelected !== isSelected
        ) {
          (mesh.material as THREE.Material).dispose();
          mesh.material = this.buildMaterial(item, isSelected);
        }
      }

      if (showOverhangs) {
        const colors = computeOverhangVertexColors(item.geometry, item.transform, overhangAngle);
        item.geometry.setAttribute('color', colors);
      } else if (item.geometry.getAttribute('color')) {
        item.geometry.deleteAttribute('color');
      }

      const threePos = printerToThree(item.transform.x, item.transform.y, item.transform.z);
      if (!this.transformControls.dragging || !isSelected) {
        mesh.position.set(threePos.x, threePos.y, threePos.z);
        mesh.rotation.set(
          THREE.MathUtils.degToRad(item.transform.rotX),
          THREE.MathUtils.degToRad(item.transform.rotY),
          THREE.MathUtils.degToRad(item.transform.rotZ),
          'XYZ'
        );
        mesh.scale.set(item.transform.scaleX, item.transform.scaleY, item.transform.scaleZ);
      }
      mesh.visible = item.visible;
      this.modelData.set(item.id, item);
    }

    // Re-attach or detach gizmo
    this.updateGizmo();
  }

  public setToolMode(mode: PrepareToolMode): void {
    this.toolMode = mode;
    if (mode !== 'measure') {
      this.measurePoints = [];
      this.clearMeasureVisuals();
      this.callbacks.onMeasureUpdate(null);
    }
    if (mode !== 'lay_flat') {
      this.normalArrow.visible = false;
    }
    this.updateGizmo();
  }

  public setCutPlaneHeight(heightMm: number | null): void {
    if (heightMm === null || this.toolMode !== 'cut') {
      this.cutPlane.visible = false;
      return;
    }
    this.cutPlane.visible = true;
    this.cutPlane.position.y = heightMm;
  }

  private updateGizmo(): void {
    const activeMesh = this.selectedId ? this.meshes.get(this.selectedId) : undefined;
    const data = this.selectedId ? this.modelData.get(this.selectedId) : undefined;
    const gizmoModes = ['translate', 'rotate', 'scale'];
    if (activeMesh && data && !data.locked && data.visible && gizmoModes.includes(this.toolMode)) {
      this.transformControls.setMode(this.toolMode as 'translate' | 'rotate' | 'scale');
      this.transformControls.attach(activeMesh);
    } else {
      this.transformControls.detach();
    }
  }

  public setDisplayMode(mode: DisplayMode): void {
    this.displayMode = mode;
    for (const [id, mesh] of this.meshes.entries()) {
      const data = this.modelData.get(id);
      if (!data) continue;
      (mesh.material as THREE.Material).dispose();
      mesh.material = this.buildMaterial(data, id === this.selectedId);
    }
  }

  public setCageVisible(visible: boolean): void {
    this.buildVolume.cage.visible = visible;
  }

  public setViewPreset(preset: ViewPreset): void {
    if (preset === 'top') {
      this.camera.position.set(0, 780, 10);
      this.orbit.target.set(0, 0, 0);
    } else if (preset === 'front') {
      this.camera.position.set(0, 160, 780);
      this.orbit.target.set(0, 80, 0);
    } else if (preset === 'right') {
      this.camera.position.set(780, 160, 0);
      this.orbit.target.set(0, 80, 0);
    } else if (preset === 'fit') {
      const box = new THREE.Box3();
      let hasAny = false;
      for (const data of this.modelData.values()) {
        if (!data.visible) continue;
        const m = buildTransformMatrix(data.transform);
        data.geometry.computeBoundingBox();
        const b = data.geometry.boundingBox!.clone().applyMatrix4(m);
        box.union(b);
        hasAny = true;
      }
      if (hasAny) {
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z, 120);
        this.orbit.target.copy(center);
        this.camera.position.set(center.x + maxDim * 1.4, center.y + maxDim * 1.15, center.z + maxDim * 1.6);
      } else {
        this.setViewPreset('iso');
      }
    } else {
      this.camera.position.set(520, 420, 620);
      this.orbit.target.set(0, 60, 0);
    }
    this.orbit.update();
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.removeEventListener('pointermove', this.handlePointerMove);
    this.transformControls.dispose();
    this.orbit.dispose();
    this.buildVolume.dispose();
    this.clearMeasureVisuals();
    for (const mesh of this.meshes.values()) {
      (mesh.material as THREE.Material).dispose();
    }
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

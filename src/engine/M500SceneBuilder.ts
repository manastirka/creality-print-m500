import * as THREE from 'three';
import { BED_DEPTH, BED_HALF_X, BED_HALF_Y, BED_WIDTH, BUILD_HEIGHT } from '../utils/coords.ts';

/**
 * Generates the procedural Carborundum silicon-crystal glass build plate texture
 * for the Creality Sermoon M500 (510 x 510 mm).
 */
function createBedTexture(): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Dark textured Carborundum base
  ctx.fillStyle = '#181d25';
  ctx.fillRect(0, 0, size, size);

  // Subtle surface speckle
  ctx.fillStyle = 'rgba(255,255,255,0.018)';
  for (let i = 0; i < 6000; i++) {
    const x = (i * 7919) % size;
    const y = (i * 104729) % size;
    ctx.fillRect(x, y, 2, 2);
  }

  const mmToPx = size / BED_WIDTH;

  // Minor 10mm grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let mm = 0; mm <= BED_WIDTH; mm += 10) {
    const p = mm * mmToPx;
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
  }
  ctx.stroke();

  // Major 50mm grid
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.34)';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  for (let mm = 0; mm <= BED_WIDTH; mm += 50) {
    const p = mm * mmToPx;
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
  }
  ctx.stroke();

  // Center crosshair lines (X=255, Y=255)
  ctx.strokeStyle = 'rgba(0, 196, 140, 0.48)';
  ctx.lineWidth = 2;
  ctx.setLineDash([12, 8]);
  ctx.beginPath();
  ctx.moveTo(size / 2, 0);
  ctx.lineTo(size / 2, size);
  ctx.moveTo(0, size / 2);
  ctx.lineTo(size, size / 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Outer perimeter safety border
  ctx.strokeStyle = 'rgba(0, 196, 140, 0.8)';
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, size - 6, size - 6);

  // Subtle corner screw/CR-Touch zones
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.25)';
  ctx.lineWidth = 2;
  for (const [cx, cy] of [[40, 40], [470, 40], [255, 470]]) {
    ctx.beginPath();
    ctx.arc(cx * mmToPx, (BED_DEPTH - cy) * mmToPx, 14, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Axis numbers along bottom (X) and left (Y)
  ctx.fillStyle = 'rgba(203, 213, 225, 0.72)';
  ctx.font = '600 18px JetBrains Mono, monospace';
  ctx.textAlign = 'center';
  for (let mm = 50; mm < BED_WIDTH; mm += 50) {
    ctx.fillText(String(mm), mm * mmToPx, size - 16);
  }
  ctx.textAlign = 'left';
  for (let mm = 50; mm < BED_DEPTH; mm += 50) {
    ctx.fillText(String(mm), 12, size - mm * mmToPx + 6);
  }

  // Watermark
  ctx.fillStyle = 'rgba(241, 245, 249, 0.14)';
  ctx.font = '700 44px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('CREALITY SERMOON M500', size / 2, size / 2 - 14);
  ctx.font = '600 22px JetBrains Mono, monospace';
  ctx.fillStyle = 'rgba(0, 196, 140, 0.34)';
  ctx.fillText('510 × 510 × 610 mm  ·  CARBORUNDUM GLASS', size / 2, size / 2 + 24);

  // Front indicator badge
  ctx.fillStyle = 'rgba(0, 196, 140, 0.85)';
  ctx.fillRect(size / 2 - 64, size - 48, 128, 24);
  ctx.fillStyle = '#072018';
  ctx.font = '700 14px Inter, sans-serif';
  ctx.fillText('▲ FRONT', size / 2, size - 31);

  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export interface BuildVolumeAssembly {
  root: THREE.Group;
  cage: THREE.Group;
  dispose(): void;
}

export function createM500BuildVolume(): BuildVolumeAssembly {
  const root = new THREE.Group();

  // Solid base plate underneath (aluminum heater + glass thickness)
  const plateGeo = new THREE.BoxGeometry(BED_WIDTH, 10, BED_DEPTH);
  const plateMat = new THREE.MeshStandardMaterial({
    color: 0x222933,
    roughness: 0.72,
    metalness: 0.35,
  });
  const plateMesh = new THREE.Mesh(plateGeo, plateMat);
  plateMesh.position.set(0, -5.2, 0);
  plateMesh.receiveShadow = true;
  root.add(plateMesh);

  // Top textured surface exactly at Y = 0
  const tex = createBedTexture();
  const topGeo = new THREE.PlaneGeometry(BED_WIDTH, BED_DEPTH);
  topGeo.rotateX(-Math.PI / 2);
  const topMat = new THREE.MeshStandardMaterial({
    map: tex,
    roughness: 0.48,
    metalness: 0.15,
  });
  const topMesh = new THREE.Mesh(topGeo, topMat);
  topMesh.position.y = -0.05;
  topMesh.receiveShadow = true;
  root.add(topMesh);

  // Enclosed Chamber Frame & Build Height Silhouette (up to 610 mm)
  const cage = new THREE.Group();
  const boxGeo = new THREE.BoxGeometry(BED_WIDTH, BUILD_HEIGHT, BED_DEPTH);
  const edgesGeo = new THREE.EdgesGeometry(boxGeo);
  const edgesMat = new THREE.LineBasicMaterial({
    color: 0x3b495c,
    transparent: true,
    opacity: 0.65,
  });
  const wireframe = new THREE.LineSegments(edgesGeo, edgesMat);
  wireframe.position.set(0, BUILD_HEIGHT / 2, 0);
  cage.add(wireframe);

  // Subtle corner structural pillars mimicking Sermoon M500 industrial frame
  const pillarGeo = new THREE.BoxGeometry(7, BUILD_HEIGHT, 7);
  const pillarMat = new THREE.MeshStandardMaterial({
    color: 0x28313e,
    roughness: 0.55,
    metalness: 0.6,
    transparent: true,
    opacity: 0.45,
  });
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const p = new THREE.Mesh(pillarGeo, pillarMat);
      p.position.set(sx * (BED_HALF_X + 3.5), BUILD_HEIGHT / 2, sz * (BED_HALF_Y + 3.5));
      cage.add(p);
    }
  }
  root.add(cage);

  // Origin RGB Triad at Printer (0, 0, 0) -> Three (-255, 0, +255)
  const triad = new THREE.Group();
  triad.position.set(-BED_HALF_X, 0.5, BED_HALF_Y);
  const makeAxis = (to: THREE.Vector3, color: number) => {
    const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), to]);
    return new THREE.Line(g, new THREE.LineBasicMaterial({ color }));
  };
  triad.add(makeAxis(new THREE.Vector3(45, 0, 0), 0xef4444)); // +X printer (right)
  triad.add(makeAxis(new THREE.Vector3(0, 0, -45), 0x22c55e)); // +Y printer (back)
  triad.add(makeAxis(new THREE.Vector3(0, 45, 0), 0x3b82f6)); // +Z printer (up)
  root.add(triad);

  return {
    root,
    cage,
    dispose() {
      tex.dispose();
      plateGeo.dispose();
      plateMat.dispose();
      topGeo.dispose();
      topMat.dispose();
      boxGeo.dispose();
      edgesGeo.dispose();
      edgesMat.dispose();
      pillarGeo.dispose();
      pillarMat.dispose();
    },
  };
}

export function createSpritePrinthead(): THREE.Group {
  const g = new THREE.Group();
  const bodyGeo = new THREE.BoxGeometry(28, 30, 24);
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.65, roughness: 0.3 });
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  body.position.y = 22;
  g.add(body);

  const shroudGeo = new THREE.BoxGeometry(30, 8, 26);
  const shroudMat = new THREE.MeshStandardMaterial({ color: 0x00c48c, metalness: 0.3, roughness: 0.45 });
  const shroud = new THREE.Mesh(shroudGeo, shroudMat);
  shroud.position.y = 11;
  g.add(shroud);

  const nozzleGeo = new THREE.ConeGeometry(4.2, 10, 12);
  nozzleGeo.rotateX(Math.PI);
  const nozzleMat = new THREE.MeshStandardMaterial({ color: 0xf97316, emissive: 0x9a3412, emissiveIntensity: 0.55, metalness: 0.8, roughness: 0.2 });
  const nozzle = new THREE.Mesh(nozzleGeo, nozzleMat);
  nozzle.position.y = 5;
  g.add(nozzle);

  return g;
}

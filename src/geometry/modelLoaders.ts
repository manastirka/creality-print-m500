import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import JSZip from 'jszip';

export interface LoadedModel {
  name: string;
  geometry: THREE.BufferGeometry;
  triangleCount: number;
}

/**
 * Normalizes a geometry so it is non-indexed, has valid vertex normals,
 * is centered around X/Z = 0, and rests at Y = 0 (Three.js Y-up).
 */
export function normalizeGeometry(input: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = input.index ? input.toNonIndexed() : input.clone();
  const posAttr = geo.getAttribute('position');
  if (!posAttr || posAttr.count === 0) {
    throw new Error('Model contains no valid triangle geometry.');
  }

  // Keep only position (drop mismatched UV/color attributes so merges are clean)
  for (const attrName of Object.keys(geo.attributes)) {
    if (attrName !== 'position') {
      geo.deleteAttribute(attrName);
    }
  }

  geo.computeBoundingBox();
  const box = geo.boundingBox!;
  const centerX = (box.min.x + box.max.x) / 2;
  const centerZ = (box.min.z + box.max.z) / 2;
  const minY = box.min.y;

  geo.translate(-centerX, -minY, -centerZ);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Merges multiple BufferGeometries into a single normalized non-indexed geometry.
 */
export function mergeNormalized(geometries: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const cleaned = geometries.map((g) => {
    const nonIdx = g.index ? g.toNonIndexed() : g.clone();
    for (const attrName of Object.keys(nonIdx.attributes)) {
      if (attrName !== 'position') {
        nonIdx.deleteAttribute(attrName);
      }
    }
    return nonIdx;
  });

  if (cleaned.length === 0) {
    throw new Error('No meshes found to merge.');
  }
  if (cleaned.length === 1) {
    return normalizeGeometry(cleaned[0]);
  }
  const merged = mergeGeometries(cleaned, false);
  cleaned.forEach((g) => g.dispose());
  if (!merged) {
    throw new Error('Failed to merge model meshes.');
  }
  return normalizeGeometry(merged);
}

function parse3mfTransform(transformStr: string | null): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  if (!transformStr) return m;
  const parts = transformStr.trim().split(/\s+/).map(Number);
  if (parts.length !== 12 || parts.some((n) => !Number.isFinite(n))) {
    return m;
  }
  // 3MF stores 4x3 row-major affine: m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32
  m.set(
    parts[0], parts[3], parts[6], parts[9],
    parts[1], parts[4], parts[7], parts[10],
    parts[2], parts[5], parts[8], parts[11],
    0, 0, 0, 1
  );
  return m;
}

export async function parse3mfArrayBuffer(buffer: ArrayBuffer): Promise<THREE.BufferGeometry> {
  const zip = await JSZip.loadAsync(buffer);
  const modelEntry = Object.keys(zip.files).find((k) =>
    k.toLowerCase().endsWith('.model') && k.toLowerCase().includes('3d/')
  );
  if (!modelEntry) {
    throw new Error('Invalid 3MF archive: missing 3D/3dmodel.model file.');
  }

  const xmlText = await zip.files[modelEntry].async('string');
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const parserError = doc.querySelector('parsererror');
  if (parserError) {
    throw new Error('Invalid 3MF XML structure.');
  }

  const objectsMap = new Map<string, THREE.BufferGeometry>();
  const objectNodes = Array.from(doc.getElementsByTagName('object'));

  for (const objNode of objectNodes) {
    const id = objNode.getAttribute('id');
    const meshNode = objNode.getElementsByTagName('mesh')[0];
    if (!id || !meshNode) continue;

    const vertexNodes = Array.from(meshNode.getElementsByTagName('vertex'));
    const triangleNodes = Array.from(meshNode.getElementsByTagName('triangle'));

    const vertices: number[] = [];
    for (const v of vertexNodes) {
      vertices.push(
        Number(v.getAttribute('x') ?? 0),
        Number(v.getAttribute('y') ?? 0),
        Number(v.getAttribute('z') ?? 0)
      );
    }

    const positions: number[] = [];
    for (const t of triangleNodes) {
      const v1 = Number(t.getAttribute('v1')) * 3;
      const v2 = Number(t.getAttribute('v2')) * 3;
      const v3 = Number(t.getAttribute('v3')) * 3;
      positions.push(
        vertices[v1], vertices[v1 + 1], vertices[v1 + 2],
        vertices[v2], vertices[v2 + 1], vertices[v2 + 2],
        vertices[v3], vertices[v3 + 1], vertices[v3 + 2]
      );
    }

    if (positions.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      objectsMap.set(id, geo);
    }
  }

  const buildItems = Array.from(doc.getElementsByTagName('item'));
  const parts: THREE.BufferGeometry[] = [];

  if (buildItems.length > 0) {
    for (const item of buildItems) {
      const objId = item.getAttribute('objectid');
      const base = objId ? objectsMap.get(objId) : undefined;
      if (!base) continue;
      const clone = base.clone();
      const mat = parse3mfTransform(item.getAttribute('transform'));
      clone.applyMatrix4(mat);
      // 3MF is Z-up; convert to Three.js Y-up (-90° around X)
      clone.rotateX(-Math.PI / 2);
      parts.push(clone);
    }
  } else {
    for (const base of objectsMap.values()) {
      const clone = base.clone();
      clone.rotateX(-Math.PI / 2);
      parts.push(clone);
    }
  }

  objectsMap.forEach((g) => g.dispose());
  if (parts.length === 0) {
    throw new Error('3MF file contains no printable mesh items.');
  }
  const merged = mergeNormalized(parts);
  parts.forEach((g) => g.dispose());
  return merged;
}

export async function loadModelFile(file: File): Promise<LoadedModel> {
  const lower = file.name.toLowerCase();
  const baseName = file.name.replace(/\.[^.]+$/, '');
  const buffer = await file.arrayBuffer();

  let geometry: THREE.BufferGeometry;

  if (lower.endsWith('.stl')) {
    const loader = new STLLoader();
    const raw = loader.parse(buffer);
    // STL files from CAD/slicers are conventionally Z-up; rotate into Three.js Y-up
    raw.rotateX(-Math.PI / 2);
    geometry = normalizeGeometry(raw);
    raw.dispose();
  } else if (lower.endsWith('.obj')) {
    const loader = new OBJLoader();
    const text = new TextDecoder().decode(buffer);
    const group = loader.parse(text);
    const geos: THREE.BufferGeometry[] = [];
    group.updateMatrixWorld(true);
    group.traverse((child) => {
      if (child instanceof THREE.Mesh && child.geometry) {
        const cloned = child.geometry.clone();
        cloned.applyMatrix4(child.matrixWorld);
        geos.push(cloned);
      }
    });
    if (geos.length === 0) {
      throw new Error('OBJ file contains no mesh faces.');
    }
    geometry = mergeNormalized(geos);
    geos.forEach((g) => g.dispose());
  } else if (lower.endsWith('.3mf')) {
    geometry = await parse3mfArrayBuffer(buffer);
  } else {
    throw new Error(`Unsupported 3D model format: ${file.name}. Use .stl, .obj, or .3mf.`);
  }

  const count = geometry.getAttribute('position').count / 3;
  return {
    name: baseName,
    geometry,
    triangleCount: Math.floor(count),
  };
}

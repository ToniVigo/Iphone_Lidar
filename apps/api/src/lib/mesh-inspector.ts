import { NodeIO, type Document, type Mesh, type Node } from "@gltf-transform/core";
import type { BoundingBox3D } from "@lidar-mapper/shared";
import { extname } from "node:path";

export class MeshValidationError extends Error {
  public readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = "MeshValidationError";
  }
}

type Vec3 = [number, number, number];
type Mat4 = readonly number[] | Float32Array | number[];

interface BoundsAccumulator {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  count: number;
}

function createBoundsAccumulator(): BoundsAccumulator {
  return {
    minX: Infinity,
    minY: Infinity,
    minZ: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
    maxZ: -Infinity,
    count: 0,
  };
}

function pushPoint(acc: BoundsAccumulator, x: number, y: number, z: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new MeshValidationError("La malla contiene coordenadas no finitas.");
  }
  if (x < acc.minX) acc.minX = x;
  if (y < acc.minY) acc.minY = y;
  if (z < acc.minZ) acc.minZ = z;
  if (x > acc.maxX) acc.maxX = x;
  if (y > acc.maxY) acc.maxY = y;
  if (z > acc.maxZ) acc.maxZ = z;
  acc.count += 1;
}

function toBoundingBox3D(acc: BoundsAccumulator): BoundingBox3D {
  if (acc.count === 0) {
    throw new MeshValidationError("La malla no contiene vértices.");
  }
  return {
    min: { x: acc.minX, y: acc.minY, z: acc.minZ },
    max: { x: acc.maxX, y: acc.maxY, z: acc.maxZ },
    size: {
      x: acc.maxX - acc.minX,
      y: acc.maxY - acc.minY,
      z: acc.maxZ - acc.minZ,
    },
  };
}

function transformPoint(matrix: Mat4, x: number, y: number, z: number): Vec3 {
  const m = matrix;
  const tx = (m[0] ?? 1) * x + (m[4] ?? 0) * y + (m[8] ?? 0) * z + (m[12] ?? 0);
  const ty = (m[1] ?? 0) * x + (m[5] ?? 1) * y + (m[9] ?? 0) * z + (m[13] ?? 0);
  const tz = (m[2] ?? 0) * x + (m[6] ?? 0) * y + (m[10] ?? 1) * z + (m[14] ?? 0);
  const tw = (m[3] ?? 0) * x + (m[7] ?? 0) * y + (m[11] ?? 0) * z + (m[15] ?? 1);
  if (tw !== 0 && tw !== 1) {
    return [tx / tw, ty / tw, tz / tw];
  }
  return [tx, ty, tz];
}

function isIdentityMatrix(matrix: Mat4): boolean {
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (let i = 0; i < 16; i += 1) {
    if ((matrix[i] ?? identity[i]) !== identity[i]) return false;
  }
  return true;
}

function getTriangleCountForPrimitive(
  mode: number,
  indexCount: number | null,
  vertexCount: number
): number {
  const count = indexCount ?? vertexCount;
  // glTF primitive modes: POINTS=0, LINES=1, LINE_LOOP=2, LINE_STRIP=3,
  // TRIANGLES=4, TRIANGLE_STRIP=5, TRIANGLE_FAN=6
  switch (mode) {
    case 4: // TRIANGLES
      return Math.floor(count / 3);
    case 5: // TRIANGLE_STRIP
    case 6: // TRIANGLE_FAN
      return Math.max(0, count - 2);
    default:
      return 0;
  }
}

async function inspectGlbBuffer(buffer: Buffer): Promise<{
  vertexCount: number;
  triangleCount: number;
  boundingBox: BoundingBox3D;
}> {
  if (buffer.length < 12) {
    throw new MeshValidationError("El archivo GLB es demasiado pequeño para ser válido.");
  }

  const magic = buffer.readUInt32LE(0);
  if (magic !== 0x46546c67) {
    throw new MeshValidationError(
      "Cabecera GLB inválida: se esperaba la firma mágica 'glTF' (0x46546C67)."
    );
  }

  let document: Document;
  try {
    const io = new NodeIO();
    document = await io.readBinary(new Uint8Array(buffer));
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new MeshValidationError(`No se pudo leer el GLB: ${message}`);
  }

  const root = document.getRoot();
  const nodesWithMesh = root
    .listNodes()
    .filter((node): node is Node & { getMesh(): Mesh } => node.getMesh() !== null);

  const meshInstances: Array<{ mesh: Mesh; matrix: Mat4 | null }> = [];
  if (nodesWithMesh.length > 0) {
    for (const node of nodesWithMesh) {
      const mesh = node.getMesh();
      if (!mesh) continue;
      meshInstances.push({ mesh, matrix: node.getWorldMatrix() });
    }
  } else {
    const meshes = root.listMeshes();
    for (const mesh of meshes) {
      meshInstances.push({ mesh, matrix: null });
    }
  }

  const bounds = createBoundsAccumulator();
  let totalVertexCount = 0;
  let totalTriangleCount = 0;

  for (const { mesh, matrix } of meshInstances) {
    const useMatrix = matrix !== null && !isIdentityMatrix(matrix);
    for (const primitive of mesh.listPrimitives()) {
      const positionAccessor = primitive.getAttribute("POSITION");
      if (!positionAccessor) {
        continue;
      }

      const vertexCount = positionAccessor.getCount();
      totalVertexCount += vertexCount;

      const indicesAccessor = primitive.getIndices();
      const indexCount = indicesAccessor ? indicesAccessor.getCount() : null;
      const mode = primitive.getMode();
      totalTriangleCount += getTriangleCountForPrimitive(mode, indexCount, vertexCount);

      const positionArray = positionAccessor.getArray();
      if (!positionArray) {
        throw new MeshValidationError(
          "La malla GLB contiene un atributo POSITION sin datos."
        );
      }

      // POSITION is VEC3
      for (let i = 0; i < vertexCount; i += 1) {
        const base = i * 3;
        const x = Number(positionArray[base] ?? 0);
        const y = Number(positionArray[base + 1] ?? 0);
        const z = Number(positionArray[base + 2] ?? 0);
        if (useMatrix && matrix) {
          const [tx, ty, tz] = transformPoint(matrix, x, y, z);
          pushPoint(bounds, tx, ty, tz);
        } else {
          pushPoint(bounds, x, y, z);
        }
      }
    }
  }

  if (totalVertexCount === 0) {
    throw new MeshValidationError("La malla GLB no contiene vértices.");
  }

  return {
    vertexCount: totalVertexCount,
    triangleCount: totalTriangleCount,
    boundingBox: toBoundingBox3D(bounds),
  };
}

function parseObjIndex(token: string, vertexCount: number): number {
  const slashIndex = token.indexOf("/");
  const raw = slashIndex >= 0 ? token.slice(0, slashIndex) : token;
  const index = Number.parseInt(raw, 10);
  if (!Number.isInteger(index) || index === 0) {
    throw new MeshValidationError(`Índice de cara OBJ inválido: '${token}'.`);
  }
  if (index > 0) {
    return index - 1;
  }
  // Negative indices are relative to the end of the vertex list.
  return vertexCount + index;
}

function inspectObjBuffer(buffer: Buffer): {
  vertexCount: number;
  triangleCount: number;
  boundingBox: BoundingBox3D;
} {
  const text = buffer.toString("utf8");
  const lines = text.split(/\r?\n/);

  const vertices: Vec3[] = [];
  const bounds = createBoundsAccumulator();
  let triangleCount = 0;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;

    if (line.startsWith("v ")) {
      const parts = line.split(/\s+/);
      if (parts.length < 4) {
        throw new MeshValidationError(`Vértice OBJ inválido: '${line}'.`);
      }
      const x = Number.parseFloat(parts[1] ?? "");
      const y = Number.parseFloat(parts[2] ?? "");
      const z = Number.parseFloat(parts[3] ?? "");
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        throw new MeshValidationError(`Vértice OBJ con coordenadas inválidas: '${line}'.`);
      }
      vertices.push([x, y, z]);
      pushPoint(bounds, x, y, z);
      continue;
    }

    if (line.startsWith("f ")) {
      const parts = line.split(/\s+/).slice(1).filter((p) => p.length > 0);
      if (parts.length < 3) {
        throw new MeshValidationError(`Cara OBJ inválida (se esperan >= 3 vértices): '${line}'.`);
      }

      // Validate indices resolve (even if we only count triangles).
      for (const token of parts) {
        const idx = parseObjIndex(token, vertices.length);
        if (idx < 0 || idx >= vertices.length) {
          throw new MeshValidationError(
            `Índice de cara OBJ fuera de rango: '${token}' (vértices disponibles: ${vertices.length}).`
          );
        }
      }

      const n = parts.length;
      triangleCount += Math.max(0, n - 2);
    }
  }

  if (vertices.length === 0) {
    throw new MeshValidationError("La malla OBJ no contiene vértices.");
  }

  return {
    vertexCount: vertices.length,
    triangleCount,
    boundingBox: toBoundingBox3D(bounds),
  };
}

export async function inspectMeshBuffer(
  buffer: Buffer,
  filename: string
): Promise<{
  format: "GLB" | "OBJ";
  vertexCount: number;
  triangleCount: number;
  boundingBox: BoundingBox3D;
}> {
  const ext = extname(filename).toLowerCase();

  if (ext === ".glb") {
    const result = await inspectGlbBuffer(buffer);
    return { format: "GLB", ...result };
  }

  if (ext === ".obj") {
    const result = inspectObjBuffer(buffer);
    return { format: "OBJ", ...result };
  }

  throw new MeshValidationError(
    `Formato de malla no soportado: '${ext || "(sin extensión)"}'. Se esperaba .glb o .obj.`
  );
}

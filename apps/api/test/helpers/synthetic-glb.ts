import { Document, NodeIO } from "@gltf-transform/core";

export interface SyntheticRoomOptions {
  width?: number;
  height?: number;
  depth?: number;
}

/**
 * Crea un GLB sintético de una habitación/caja rectangular.
 * Sistema Y-up, escala métrica real (1 unidad = 1 metro).
 */
export async function createSyntheticRoomGlb(
  opts?: SyntheticRoomOptions
): Promise<Buffer> {
  const { width = 4, height = 2.5, depth = 3 } = opts ?? {};

  const doc = new Document();
  const buffer = doc.createBuffer("room-buffer");

  const positions = new Float32Array([
    0, 0, 0,
    width, 0, 0,
    width, 0, depth,
    0, 0, depth,
    0, height, 0,
    width, height, 0,
    width, height, depth,
    0, height, depth,
  ]);

  const indices = new Uint16Array([
    0, 1, 2, 2, 3, 0, // inferior (Y=0)
    4, 5, 6, 6, 7, 4, // superior (Y=height)
    0, 3, 7, 7, 4, 0, // izquierda (X=0)
    1, 5, 6, 6, 2, 1, // derecha (X=width)
    3, 2, 6, 6, 7, 3, // atrás (Z=depth)
    0, 1, 5, 5, 4, 0, // frente (Z=0)
  ]);

  const colors = new Float32Array([
    0.8, 0.8, 0.8, 1,
    0.8, 0.8, 0.8, 1,
    0.8, 0.8, 0.8, 1,
    0.8, 0.8, 0.8, 1,
    1.0, 1.0, 1.0, 1,
    1.0, 1.0, 1.0, 1,
    1.0, 1.0, 1.0, 1,
    1.0, 1.0, 1.0, 1,
  ]);

  const posAccessor = doc
    .createAccessor("POSITION")
    .setType("VEC3")
    .setArray(positions)
    .setBuffer(buffer);

  const colorAccessor = doc
    .createAccessor("COLOR_0")
    .setType("VEC4")
    .setArray(colors)
    .setBuffer(buffer);

  const idxAccessor = doc
    .createAccessor("INDICES")
    .setType("SCALAR")
    .setArray(indices)
    .setBuffer(buffer);

  const primitive = doc
    .createPrimitive()
    .setAttribute("POSITION", posAccessor)
    .setAttribute("COLOR_0", colorAccessor)
    .setIndices(idxAccessor);

  const mesh = doc.createMesh("room-mesh").addPrimitive(primitive);
  const node = doc.createNode("room-node").setMesh(mesh);
  doc.createScene("room-scene").addChild(node);

  const io = new NodeIO();
  return Buffer.from(await io.writeBinary(doc));
}

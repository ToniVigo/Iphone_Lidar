import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Prisma, ReconstructionJob as ReconstructionJobModel, ZoneDetectedInstance as ZoneDetectedInstanceModel } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import {
  BoundingBox3DSchema,
  CreateZoneMetadataSchema,
  UpdateZoneSchema,
  type AnnotationCategory,
  type BoundingBox3D,
  type CaptureSource,
  type CreateZoneMetadata,
  type ReconstructionJob,
  type ReconstructionStatus,
  type ScanAsset as ScanAssetDto,
  type ScanFormat,
  type Vec3,
  type ZoneAnnotation as ZoneAnnotationDto,
  type ZoneDetail,
  type ZoneDetectedInstance,
  type ZoneMeasurement as ZoneMeasurementDto,
  type ZoneSummary,
} from "@lidar-mapper/shared";
import { getConfig } from "../config.js";
import { inspectMeshBuffer } from "../lib/mesh-inspector.js";
import { prisma } from "../lib/prisma.js";
import {
  deleteObjectSafe,
  getObjectStreamOrBytes,
  uploadBuffer,
} from "../lib/storage.js";

const THUMBNAIL_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

const zoneRelations = {
  assets: { orderBy: { createdAt: "desc" } },
  measurements: { orderBy: { createdAt: "asc" } },
  annotations: {
    orderBy: { createdAt: "asc" },
    include: { attachments: { orderBy: { createdAt: "asc" } } },
  },
  reconstructionJobs: { orderBy: { createdAt: "desc" } },
  detectedInstances: { orderBy: { confidence: "desc" } },
} satisfies Prisma.ZoneInclude;

type ZoneWithRelations = Prisma.ZoneGetPayload<{
  include: {
    assets: true;
    measurements: true;
    annotations: { include: { attachments: true } };
    reconstructionJobs: true;
    detectedInstances: true;
  };
}>;
type ScanAssetModel = ZoneWithRelations["assets"][number];
type ZoneMeasurementModel = ZoneWithRelations["measurements"][number];
type ZoneAnnotationModel = ZoneWithRelations["annotations"][number];

type InspectedMesh = Awaited<ReturnType<typeof inspectMeshBuffer>>;

interface MultipartUploadParts {
  metadataRaw: string | null;
  modelBuffer: Buffer | null;
  modelFilename: string | null;
  thumbnailBuffer: Buffer | null;
  thumbnailMimeType: string | null;
}

export function createHttpError(statusCode: number, message: string): Error {
  const error = new Error(message) as Error & { statusCode: number };
  error.statusCode = statusCode;
  return error;
}

export function toIsoString(value: Date): string {
  return value.toISOString();
}

export function parseBoundingBox(value: Prisma.JsonValue | null): BoundingBox3D | null {
  if (value === null || typeof value !== "object") {
    return null;
  }
  const parsed = BoundingBox3DSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function normalizeScanFormat(format: string): ScanFormat {
  return format === "OBJ" ? "OBJ" : "GLB";
}

function modelExtension(format: ScanFormat): string {
  return format === "GLB" ? ".glb" : ".obj";
}

function modelContentType(format: ScanFormat): string {
  return format === "GLB" ? "model/gltf-binary" : "text/plain; charset=utf-8";
}

function thumbnailExtension(mimeType: string): string {
  switch (mimeType) {
    case "image/png":
      return ".png";
    case "image/jpeg":
      return ".jpg";
    case "image/webp":
      return ".webp";
    default:
      return ".img";
  }
}

function thumbnailContentType(
  key: string,
  storedContentType?: string
): string {
  if (storedContentType && storedContentType.startsWith("image/")) {
    return storedContentType;
  }
  switch (extname(key).toLowerCase()) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    default:
      return "application/octet-stream";
  }
}

function isS3NotFoundError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const candidate = error as {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    candidate.$metadata?.httpStatusCode === 404 ||
    candidate.name === "NotFound" ||
    candidate.name === "NoSuchKey" ||
    candidate.Code === "NoSuchKey"
  );
}

export function serializeAsset(asset: ScanAssetModel): ScanAssetDto {
  return {
    id: asset.id,
    zoneId: asset.zoneId,
    format: normalizeScanFormat(asset.format),
    fileSizeBytes: asset.fileSizeBytes,
    vertexCount: asset.vertexCount,
    triangleCount: asset.triangleCount,
    boundingBox: parseBoundingBox(asset.boundingBox),
    modelUrl: `/api/assets/${asset.id}/file`,
    thumbnailUrl: asset.thumbnailKey
      ? `/api/assets/${asset.id}/thumbnail`
      : null,
    createdAt: toIsoString(asset.createdAt),
  };
}

function serializeMeasurement(
  measurement: ZoneMeasurementModel
): ZoneMeasurementDto {
  const type = measurement.type === "AREA" ? "AREA" : "DISTANCE";
  const points = Array.isArray(measurement.points)
    ? (measurement.points as unknown as Vec3[])
    : [];

  return {
    id: measurement.id,
    zoneId: measurement.zoneId,
    type,
    label: measurement.label,
    points,
    unit: type === "AREA" ? "m2" : "m",
    value: measurement.valueMetersOrSqMeters,
    createdAt: toIsoString(measurement.createdAt),
  };
}

function serializeAnnotation(
  annotation: ZoneAnnotationModel
): ZoneAnnotationDto {
  return {
    id: annotation.id,
    zoneId: annotation.zoneId,
    title: annotation.title,
    category: annotation.category as AnnotationCategory,
    description: annotation.description,
    posX: annotation.posX,
    posY: annotation.posY,
    posZ: annotation.posZ,
    attachments: annotation.attachments.map((attachment) => ({
      id: attachment.id,
      annotationId: attachment.annotationId,
      mimeType: attachment.mimeType,
      fileSizeBytes: attachment.fileSizeBytes,
      url: `/api/attachments/${attachment.id}/file`,
      createdAt: toIsoString(attachment.createdAt),
    })),
    createdAt: toIsoString(annotation.createdAt),
  };
}

export function serializeReconstructionJob(
  job: ReconstructionJobModel,
  detectedInstanceCount: number
): ReconstructionJob {
  return {
    id: job.id,
    zoneId: job.zoneId,
    status: job.status as ReconstructionStatus,
    progressPct: job.progressPct,
    stage: job.stage,
    frameCount: job.frameCount,
    voxelSizeM: job.voxelSizeM,
    resultAssetId: job.resultAssetId,
    detectedInstanceCount,
    errorMessage: job.errorMessage,
    createdAt: toIsoString(job.createdAt),
    updatedAt: toIsoString(job.updatedAt),
    completedAt: job.completedAt ? toIsoString(job.completedAt) : null,
  };
}

export function serializeDetectedInstance(
  inst: ZoneDetectedInstanceModel
): ZoneDetectedInstance {
  return {
    id: inst.id,
    zoneId: inst.zoneId,
    instanceTrackId: inst.instanceTrackId,
    className: inst.className,
    confidence: inst.confidence,
    frameCount: inst.frameCount,
    voxelCount: inst.voxelCount,
    centroid: { x: inst.centroidX, y: inst.centroidY, z: inst.centroidZ },
    boundingBox:
      parseBoundingBox(inst.boundingBox) ?? {
        min: { x: inst.centroidX, y: inst.centroidY, z: inst.centroidZ },
        max: { x: inst.centroidX, y: inst.centroidY, z: inst.centroidZ },
        size: { x: 0, y: 0, z: 0 },
      },
    colorHex: inst.colorHex,
    createdAt: toIsoString(inst.createdAt),
  };
}

export function serializeZoneSummary(zone: ZoneWithRelations): ZoneSummary {
  const primaryAsset =
    zone.assets.length > 0 ? serializeAsset(zone.assets[0]!) : null;

  return {
    id: zone.id,
    name: zone.name,
    description: zone.description,
    latitude: zone.latitude,
    longitude: zone.longitude,
    altitude: zone.altitude,
    headingDeg: zone.headingDeg,
    horizontalAccuracyM: zone.horizontalAccuracyM,
    ownerId: zone.ownerId,
    capturedAt: toIsoString(zone.capturedAt),
    createdAt: toIsoString(zone.createdAt),
    updatedAt: toIsoString(zone.updatedAt),
    primaryAsset,
    measurementCount: zone.measurements.length,
    annotationCount: zone.annotations.length,
    captureSource: (zone.captureSource as CaptureSource) ?? "WEB_UPLOAD",
    detectedInstanceCount: zone.detectedInstances.length,
    latestReconstructionJob:
      zone.reconstructionJobs.length > 0
        ? serializeReconstructionJob(
            zone.reconstructionJobs[0]!,
            zone.detectedInstances.length
          )
        : null,
  };
}

export function serializeZoneDetail(zone: ZoneWithRelations): ZoneDetail {
  return {
    ...serializeZoneSummary(zone),
    assets: zone.assets.map(serializeAsset),
    measurements: zone.measurements.map(serializeMeasurement),
    annotations: zone.annotations.map(serializeAnnotation),
    detectedInstances: zone.detectedInstances.map(serializeDetectedInstance),
    reconstructionJobs: zone.reconstructionJobs.map((j) =>
      serializeReconstructionJob(j, zone.detectedInstances.length)
    ),
  };
}

export async function findZoneWithRelations(
  id: string
): Promise<ZoneWithRelations | null> {
  return prisma.zone.findUnique({
    where: { id },
    include: zoneRelations,
  });
}

async function readMultipartParts(
  request: FastifyRequest
): Promise<MultipartUploadParts> {
  let metadataRaw: string | null = null;
  let modelBuffer: Buffer | null = null;
  let modelFilename: string | null = null;
  let thumbnailBuffer: Buffer | null = null;
  let thumbnailMimeType: string | null = null;

  for await (const part of request.parts()) {
    if (part.type === "field") {
      if (part.fieldname === "metadata") {
        metadataRaw = String(part.value);
      }
      continue;
    }

    if (part.fieldname === "model") {
      modelBuffer = await part.toBuffer();
      modelFilename = part.filename;
      continue;
    }

    if (part.fieldname === "thumbnail") {
      if (!THUMBNAIL_MIME_TYPES.has(part.mimetype)) {
        await part.toBuffer();
        throw createHttpError(
          400,
          `Tipo MIME de miniatura no permitido: '${part.mimetype}'. Se esperaba image/png, image/jpeg o image/webp.`
        );
      }
      thumbnailBuffer = await part.toBuffer();
      thumbnailMimeType = part.mimetype;
      continue;
    }

    // Consume unknown file parts so the multipart parser never stalls.
    await part.toBuffer();
  }

  return {
    metadataRaw,
    modelBuffer,
    modelFilename,
    thumbnailBuffer,
    thumbnailMimeType,
  };
}

export function parseZoneMetadata(rawMetadata: string | null): CreateZoneMetadata {
  if (rawMetadata === null || rawMetadata.trim().length === 0) {
    throw createHttpError(
      400,
      "Falta el campo 'metadata' en el formulario multipart."
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawMetadata);
  } catch {
    throw createHttpError(
      400,
      "El campo 'metadata' no contiene JSON válido."
    );
  }

  return CreateZoneMetadataSchema.parse(parsedJson);
}

export function buildZoneCreateData(
  metadata: CreateZoneMetadata,
  ownerId: string,
  captureSourceOverride?: CaptureSource
): Prisma.ZoneUncheckedCreateInput {
  return {
    name: metadata.name,
    description: metadata.description,
    latitude: metadata.latitude ?? null,
    longitude: metadata.longitude ?? null,
    altitude: metadata.altitude ?? null,
    headingDeg: metadata.headingDeg ?? null,
    horizontalAccuracyM: metadata.horizontalAccuracyM ?? null,
    captureSource: captureSourceOverride ?? metadata.captureSource ?? "WEB_UPLOAD",
    ownerId,
    capturedAt: metadata.capturedAt
      ? new Date(metadata.capturedAt)
      : new Date(),
  };
}

export async function persistScanAsset(params: {
  zoneId: string;
  modelBuffer: Buffer;
  inspected: InspectedMesh;
  thumbnailBuffer: Buffer | null;
  thumbnailMimeType: string | null;
}): Promise<ScanAssetModel> {
  const config = getConfig();
  const objectKey = `zones/${params.zoneId}/${randomUUID()}${modelExtension(
    params.inspected.format
  )}`;

  await uploadBuffer({
    bucket: config.S3_BUCKET_MODELS,
    key: objectKey,
    body: params.modelBuffer,
    contentType: modelContentType(params.inspected.format),
  });

  let thumbnailKey: string | null = null;
  if (params.thumbnailBuffer && params.thumbnailMimeType) {
    thumbnailKey = `zones/${params.zoneId}/${randomUUID()}${thumbnailExtension(
      params.thumbnailMimeType
    )}`;
    await uploadBuffer({
      bucket: config.S3_BUCKET_MODELS,
      key: thumbnailKey,
      body: params.thumbnailBuffer,
      contentType: params.thumbnailMimeType,
    });
  }

  return prisma.scanAsset.create({
    data: {
      zoneId: params.zoneId,
      format: params.inspected.format,
      objectKey,
      thumbnailKey,
      fileSizeBytes: params.modelBuffer.length,
      vertexCount: params.inspected.vertexCount,
      triangleCount: params.inspected.triangleCount,
      boundingBox:
        params.inspected.boundingBox as unknown as Prisma.InputJsonValue,
    },
  });
}

export async function registerZoneRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get(
    "/api/zones",
    { preHandler: [app.authenticate] },
    async () => {
      const zones = await prisma.zone.findMany({
        orderBy: { createdAt: "desc" },
        include: zoneRelations,
      });

      return { zones: zones.map(serializeZoneSummary) };
    }
  );

  app.post(
    "/api/zones",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      if (request.isMultipart()) {
        const parts = await readMultipartParts(request);
        const metadata = parseZoneMetadata(parts.metadataRaw);

        if (parts.modelBuffer !== null) {
          const modelFilename = parts.modelFilename ?? "model.glb";
          const inspected = await inspectMeshBuffer(
            parts.modelBuffer,
            modelFilename
          );

          const zone = await prisma.zone.create({
            data: {
              ...buildZoneCreateData(
                metadata,
                request.user.sub,
                metadata.captureSource ?? "LIDAR_IOS"
              ),
              id: randomUUID(),
            },
          });

          await persistScanAsset({
            zoneId: zone.id,
            modelBuffer: parts.modelBuffer,
            inspected,
            thumbnailBuffer: parts.thumbnailBuffer,
            thumbnailMimeType: parts.thumbnailMimeType,
          });

          const created = await findZoneWithRelations(zone.id);
          if (!created) {
            throw createHttpError(500, "No se pudo recuperar la zona creada.");
          }

          return reply.code(201).send(serializeZoneDetail(created));
        }

        const zone = await prisma.zone.create({
          data: buildZoneCreateData(
            metadata,
            request.user.sub,
            metadata.captureSource ?? (parts.modelBuffer !== null ? "LIDAR_IOS" : "WEB_UPLOAD")
          ),
        });

        const created = await findZoneWithRelations(zone.id);
        if (!created) {
          throw createHttpError(500, "No se pudo recuperar la zona creada.");
        }

        return reply.code(201).send(serializeZoneDetail(created));
      }

      const metadata = CreateZoneMetadataSchema.parse(request.body);
      const zone = await prisma.zone.create({
        data: buildZoneCreateData(metadata, request.user.sub),
      });

      const created = await findZoneWithRelations(zone.id);
      if (!created) {
        throw createHttpError(500, "No se pudo recuperar la zona creada.");
      }

      return reply.code(201).send(serializeZoneDetail(created));
    }
  );

  app.get(
    "/api/zones/:id",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!isUuid(id)) {
        return reply.code(404).send({ error: "Zona no encontrada." });
      }

      const zone = await findZoneWithRelations(id);

      if (!zone) {
        return reply.code(404).send({ error: "Zona no encontrada." });
      }

      return serializeZoneDetail(zone);
    }
  );

  app.patch(
    "/api/zones/:id",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const update = UpdateZoneSchema.parse(request.body);

      if (!isUuid(id)) {
        return reply.code(404).send({ error: "Zona no encontrada." });
      }

      const existing = await prisma.zone.findUnique({
        where: { id },
        select: { id: true },
      });
      if (!existing) {
        return reply.code(404).send({ error: "Zona no encontrada." });
      }

      const data: Prisma.ZoneUpdateInput = {};
      if (update.name !== undefined) data.name = update.name;
      if (update.description !== undefined) {
        data.description = update.description;
      }
      if (update.latitude !== undefined) data.latitude = update.latitude;
      if (update.longitude !== undefined) data.longitude = update.longitude;
      if (update.altitude !== undefined) data.altitude = update.altitude;
      if (update.headingDeg !== undefined) {
        data.headingDeg = update.headingDeg;
      }
      if (update.horizontalAccuracyM !== undefined) {
        data.horizontalAccuracyM = update.horizontalAccuracyM;
      }
      if (update.capturedAt !== undefined) {
        data.capturedAt = new Date(update.capturedAt);
      }

      await prisma.zone.update({ where: { id }, data });

      const zone = await findZoneWithRelations(id);
      if (!zone) {
        return reply.code(404).send({ error: "Zona no encontrada." });
      }

      return serializeZoneDetail(zone);
    }
  );

  app.delete(
    "/api/zones/:id",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const config = getConfig();

      if (!isUuid(id)) {
        return reply.code(404).send({ error: "Zona no encontrada." });
      }

      const zone = await prisma.zone.findUnique({
        where: { id },
        include: {
          assets: true,
          annotations: { include: { attachments: true } },
        },
      });

      if (!zone) {
        return reply.code(404).send({ error: "Zona no encontrada." });
      }

      const deletions: Array<Promise<void>> = [];
      for (const asset of zone.assets) {
        deletions.push(
          deleteObjectSafe({
            bucket: config.S3_BUCKET_MODELS,
            key: asset.objectKey,
          })
        );
        if (asset.thumbnailKey) {
          deletions.push(
            deleteObjectSafe({
              bucket: config.S3_BUCKET_MODELS,
              key: asset.thumbnailKey,
            })
          );
        }
      }
      for (const annotation of zone.annotations) {
        for (const attachment of annotation.attachments) {
          deletions.push(
            deleteObjectSafe({
              bucket: config.S3_BUCKET_ATTACHMENTS,
              key: attachment.objectKey,
            })
          );
        }
      }

      await Promise.all(deletions);
      await prisma.zone.delete({ where: { id } });

      return reply.code(204).send();
    }
  );

  app.post(
    "/api/zones/:id/assets",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { id } = request.params as { id: string };

      if (!isUuid(id)) {
        return reply.code(404).send({ error: "Zona no encontrada." });
      }

      const zone = await prisma.zone.findUnique({
        where: { id },
        select: { id: true },
      });
      if (!zone) {
        return reply.code(404).send({ error: "Zona no encontrada." });
      }

      if (!request.isMultipart()) {
        throw createHttpError(
          400,
          "Se requiere multipart/form-data con un campo 'model'."
        );
      }

      const parts = await readMultipartParts(request);
      if (parts.modelBuffer === null) {
        throw createHttpError(
          400,
          "Falta el campo 'model' con la malla .glb o .obj."
        );
      }

      const inspected = await inspectMeshBuffer(
        parts.modelBuffer,
        parts.modelFilename ?? "model.glb"
      );

      const asset = await persistScanAsset({
        zoneId: zone.id,
        modelBuffer: parts.modelBuffer,
        inspected,
        thumbnailBuffer: parts.thumbnailBuffer,
        thumbnailMimeType: parts.thumbnailMimeType,
      });

      return reply.code(201).send(serializeAsset(asset));
    }
  );

  app.get(
    "/api/assets/:assetId/file",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { assetId } = request.params as { assetId: string };
      const config = getConfig();

      if (!isUuid(assetId)) {
        return reply.code(404).send({ error: "Activo no encontrado." });
      }

      const asset = await prisma.scanAsset.findUnique({
        where: { id: assetId },
      });
      if (!asset) {
        return reply.code(404).send({ error: "Activo no encontrado." });
      }

      try {
        const { body } = await getObjectStreamOrBytes({
          bucket: config.S3_BUCKET_MODELS,
          key: asset.objectKey,
        });
        const format = normalizeScanFormat(asset.format);

        return reply
          .code(200)
          .type(modelContentType(format))
          .send(Buffer.from(body));
      } catch (error: unknown) {
        if (isS3NotFoundError(error)) {
          return reply.code(404).send({ error: "Archivo no encontrado." });
        }
        throw error;
      }
    }
  );

  app.get(
    "/api/assets/:assetId/thumbnail",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { assetId } = request.params as { assetId: string };
      const config = getConfig();

      if (!isUuid(assetId)) {
        return reply.code(404).send({ error: "Miniatura no encontrada." });
      }

      const asset = await prisma.scanAsset.findUnique({
        where: { id: assetId },
      });
      if (!asset || !asset.thumbnailKey) {
        return reply.code(404).send({ error: "Miniatura no encontrada." });
      }

      try {
        const { body, contentType } = await getObjectStreamOrBytes({
          bucket: config.S3_BUCKET_MODELS,
          key: asset.thumbnailKey,
        });

        return reply
          .code(200)
          .type(thumbnailContentType(asset.thumbnailKey, contentType))
          .send(Buffer.from(body));
      } catch (error: unknown) {
        if (isS3NotFoundError(error)) {
          return reply.code(404).send({ error: "Miniatura no encontrada." });
        }
        throw error;
      }
    }
  );
}

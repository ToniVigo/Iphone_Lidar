import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { z } from "zod";
import { VisionCaptureManifestSchema, WorkerDetectedInstanceInputSchema, WorkerProgressPayloadSchema, type VisionCaptureManifest } from "@lidar-mapper/shared";
import { getConfig } from "../config.js";
import { inspectMeshBuffer } from "../lib/mesh-inspector.js";
import { prisma } from "../lib/prisma.js";
import { getObjectStreamOrBytes, uploadBuffer } from "../lib/storage.js";
import { buildZoneCreateData, createHttpError, findZoneWithRelations, isUuid, parseZoneMetadata, persistScanAsset, serializeDetectedInstance, serializeReconstructionJob, serializeZoneDetail } from "./zones.js";

const THUMBNAIL_MIME_TYPES: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

function verifyWorkerSecret(request: FastifyRequest, reply: FastifyReply): boolean {
  if (request.headers["x-worker-secret"] !== getConfig().RECON_WORKER_SECRET) {
    void reply.code(401).send({ error: "Unauthorized worker" });
    return false;
  }
  return true;
}

function thumbnailExtensionForMime(mimeType: string): string | null {
  return THUMBNAIL_MIME_TYPES[mimeType] ?? null;
}

function isFrameFilename(filename: string): boolean {
  const lower = filename.toLowerCase();
  return lower.endsWith(".jpg") || lower.endsWith(".jpeg") || lower.endsWith(".png");
}

function asSingleString(value: unknown): string | null {
  if (typeof value === "string") return value;
  return null;
}

export async function registerReconstructionRoutes(app: FastifyInstance): Promise<void> {
  // --- Rutas de usuario (autenticadas) ---

  app.post(
    "/api/zones/reconstruct",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      if (!request.isMultipart()) {
        throw createHttpError(400, "Se requiere multipart/form-data con metadata, visionManifest y frames.");
      }

      let metadataRaw: string | null = null;
      let visionManifestRaw: string | null = null;
      let thumbnailBuffer: Buffer | null = null;
      let thumbnailMimeType: string | null = null;
      const frames = new Map<string, { buffer: Buffer; mimeType: string }>();

      for await (const part of request.parts()) {
        if (part.type === "field") {
          if (part.fieldname === "metadata") {
            metadataRaw = asSingleString(part.value);
          } else if (part.fieldname === "visionManifest") {
            visionManifestRaw = asSingleString(part.value);
          }
          continue;
        }

        if (part.fieldname === "visionManifest") {
          visionManifestRaw = (await part.toBuffer()).toString("utf8");
          continue;
        }
        if (part.fieldname === "metadata") {
          metadataRaw = (await part.toBuffer()).toString("utf8");
          continue;
        }

        if (part.fieldname === "thumbnail") {
          const ext = thumbnailExtensionForMime(part.mimetype);
          if (!ext) {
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

        const filename = basename(part.filename || "");
        const isFrameField = part.fieldname === "frames" || part.fieldname === "frame" || isFrameFilename(filename);
        if (isFrameField && filename.length > 0) {
          const buffer = await part.toBuffer();
          frames.set(filename, { buffer, mimeType: part.mimetype || "image/jpeg" });
          continue;
        }

        // Consume unknown file parts so the multipart parser never stalls.
        await part.toBuffer();
      }

      const metadata = parseZoneMetadata(metadataRaw);

      if (visionManifestRaw === null || visionManifestRaw.trim().length === 0) {
        throw createHttpError(400, "Falta el campo 'visionManifest' en el formulario multipart.");
      }

      let manifestJson: unknown;
      try {
        manifestJson = JSON.parse(visionManifestRaw);
      } catch {
        throw createHttpError(400, "El campo 'visionManifest' no contiene JSON válido.");
      }
      const manifest: VisionCaptureManifest = VisionCaptureManifestSchema.parse(manifestJson);

      for (const kf of manifest.keyframes) {
        const frameKey = basename(kf.filename);
        if (!frames.has(frameKey)) {
          throw createHttpError(400, `Falta el fotograma '${frameKey}' referenciado en el manifiesto.`);
        }
      }

      const config = getConfig();
      const zoneId = randomUUID();
      const jobId = randomUUID();
      const inputPrefixKey = `reconstructions/${zoneId}/${jobId}`;

      await uploadBuffer({
        bucket: config.S3_BUCKET_MODELS,
        key: `${inputPrefixKey}/manifest.json`,
        body: Buffer.from(JSON.stringify(manifest), "utf8"),
        contentType: "application/json; charset=utf-8",
      });

      for (const kf of manifest.keyframes) {
        const frameKey = basename(kf.filename);
        const frame = frames.get(frameKey);
        if (!frame) {
          throw createHttpError(400, `Falta el fotograma '${frameKey}' referenciado en el manifiesto.`);
        }
        await uploadBuffer({
          bucket: config.S3_BUCKET_MODELS,
          key: `${inputPrefixKey}/frames/${frameKey}`,
          body: frame.buffer,
          contentType: frame.mimeType,
        });
      }

      if (thumbnailBuffer && thumbnailMimeType) {
        const ext = thumbnailExtensionForMime(thumbnailMimeType);
        if (ext) {
          await uploadBuffer({
            bucket: config.S3_BUCKET_MODELS,
            key: `${inputPrefixKey}/thumbnail${ext}`,
            body: thumbnailBuffer,
            contentType: thumbnailMimeType,
          });
        }
      }

      await prisma.zone.create({
        data: {
          ...buildZoneCreateData(metadata, request.user.sub, "RGB_VIO_IOS"),
          id: zoneId,
        },
      });

      const jobRow = await prisma.reconstructionJob.create({
        data: {
          id: jobId,
          zoneId,
          status: "QUEUED",
          progressPct: 0,
          stage: "En cola para reconstrucción IA",
          frameCount: manifest.keyframes.length,
          voxelSizeM: manifest.voxelSizeM,
          inputPrefixKey,
        },
      });

      const created = await findZoneWithRelations(zoneId);
      if (!created) {
        throw createHttpError(500, "No se pudo recuperar la zona creada.");
      }

      return reply.code(202).send({
        zone: serializeZoneDetail(created),
        job: serializeReconstructionJob(jobRow, 0),
      });
    }
  );

  app.get(
    "/api/zones/:id/reconstruction",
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

      const detail = serializeZoneDetail(zone);
      return {
        zoneId: id,
        latestJob: detail.latestReconstructionJob,
        primaryAsset: detail.primaryAsset,
        detectedInstances: detail.detectedInstances,
      };
    }
  );

  app.get(
    "/api/zones/:id/instances",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!isUuid(id)) {
        return reply.code(404).send({ error: "Zona no encontrada." });
      }

      const zone = await prisma.zone.findUnique({
        where: { id },
        include: { detectedInstances: { orderBy: { confidence: "desc" } } },
      });
      if (!zone) {
        return reply.code(404).send({ error: "Zona no encontrada." });
      }

      return { instances: zone.detectedInstances.map(serializeDetectedInstance) };
    }
  );

  // --- Rutas internas del worker (sin auth de usuario, solo secreto compartido) ---

  app.post("/api/internal/recon/claim", async (request, reply) => {
    if (!verifyWorkerSecret(request, reply)) return;

    const candidate = await prisma.reconstructionJob.findFirst({
      where: { status: "QUEUED" },
      orderBy: { createdAt: "asc" },
    });
    if (!candidate) {
      return reply.code(204).send();
    }

    const updated = await prisma.reconstructionJob.updateMany({
      where: { id: candidate.id, status: "QUEUED" },
      data: {
        status: "PROCESSING",
        progressPct: 5,
        stage: "Descargando fotogramas y poses VIO",
      },
    });
    if (updated.count === 0) {
      return reply.code(204).send();
    }

    const claimedJob = await prisma.reconstructionJob.findUnique({
      where: { id: candidate.id },
    });
    if (!claimedJob) {
      return reply.code(204).send();
    }

    const config = getConfig();
    const { body } = await getObjectStreamOrBytes({
      bucket: config.S3_BUCKET_MODELS,
      key: `${claimedJob.inputPrefixKey}/manifest.json`,
    });
    const manifest = VisionCaptureManifestSchema.parse(
      JSON.parse(Buffer.from(body).toString("utf8"))
    );

    return reply.code(200).send({
      job: serializeReconstructionJob(claimedJob, 0),
      manifest,
    });
  });

  app.get("/api/internal/recon/:jobId/frames/:filename", async (request, reply) => {
    if (!verifyWorkerSecret(request, reply)) return;

    const { jobId, filename } = request.params as { jobId: string; filename: string };
    if (!isUuid(jobId)) {
      return reply.code(400).send({ error: "Identificador de trabajo inválido." });
    }

    const job = await prisma.reconstructionJob.findUnique({ where: { id: jobId } });
    if (!job) {
      return reply.code(404).send({ error: "Trabajo de reconstrucción no encontrado." });
    }

    const config = getConfig();
    const frameKey = basename(filename);
    const { body } = await getObjectStreamOrBytes({
      bucket: config.S3_BUCKET_MODELS,
      key: `${job.inputPrefixKey}/frames/${frameKey}`,
    });

    return reply.code(200).send(Buffer.from(body));
  });

  app.patch("/api/internal/recon/:jobId/progress", async (request, reply) => {
    if (!verifyWorkerSecret(request, reply)) return;

    const { jobId } = request.params as { jobId: string };
    if (!isUuid(jobId)) {
      return reply.code(400).send({ error: "Identificador de trabajo inválido." });
    }

    const payload = WorkerProgressPayloadSchema.parse(request.body);
    await prisma.reconstructionJob.update({
      where: { id: jobId },
      data: {
        progressPct: payload.progressPct,
        stage: payload.stage,
      },
    });

    return { ok: true };
  });

  app.post("/api/internal/recon/:jobId/complete", async (request, reply) => {
    if (!verifyWorkerSecret(request, reply)) return;

    const { jobId } = request.params as { jobId: string };
    if (!isUuid(jobId)) {
      return reply.code(400).send({ error: "Identificador de trabajo inválido." });
    }

    const job = await prisma.reconstructionJob.findUnique({ where: { id: jobId } });
    if (!job) {
      return reply.code(404).send({ error: "Trabajo de reconstrucción no encontrado." });
    }

    if (!request.isMultipart()) {
      throw createHttpError(400, "Se requiere multipart/form-data con 'model' e 'instances'.");
    }

    let instancesRaw: string | null = null;
    let modelBuffer: Buffer | null = null;
    let modelFilename: string | null = null;
    let thumbnailBuffer: Buffer | null = null;
    let thumbnailMimeType: string | null = null;

    for await (const part of request.parts()) {
      if (part.type === "field") {
        if (part.fieldname === "instances") {
          instancesRaw = asSingleString(part.value);
        }
        continue;
      }

      if (part.fieldname === "instances") {
        instancesRaw = (await part.toBuffer()).toString("utf8");
        continue;
      }

      if (part.fieldname === "model") {
        modelBuffer = await part.toBuffer();
        modelFilename = part.filename;
        continue;
      }

      if (part.fieldname === "thumbnail") {
        const ext = thumbnailExtensionForMime(part.mimetype);
        if (!ext) {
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

      await part.toBuffer();
    }

    if (modelBuffer === null) {
      throw createHttpError(400, "Falta el campo 'model' con la malla .glb resultante.");
    }

    const effectiveModelFilename = modelFilename ?? "reconstruction.glb";
    if (!effectiveModelFilename.toLowerCase().endsWith(".glb")) {
      throw createHttpError(400, "El modelo de reconstrucción debe ser un archivo .glb.");
    }

    if (!thumbnailBuffer) {
      const config = getConfig();
      for (const ext of [".jpg", ".png"] as const) {
        try {
          const { body } = await getObjectStreamOrBytes({
            bucket: config.S3_BUCKET_MODELS,
            key: `${job.inputPrefixKey}/thumbnail${ext}`,
          });
          thumbnailBuffer = Buffer.from(body);
          thumbnailMimeType = ext === ".jpg" ? "image/jpeg" : "image/png";
          break;
        } catch {
          // Ignorar: la miniatura es opcional.
        }
      }
    }

    const instances = z
      .array(WorkerDetectedInstanceInputSchema)
      .parse(instancesRaw ? JSON.parse(instancesRaw) : []);

    const inspected = await inspectMeshBuffer(modelBuffer, effectiveModelFilename);
    const asset = await persistScanAsset({
      zoneId: job.zoneId,
      modelBuffer,
      inspected,
      thumbnailBuffer,
      thumbnailMimeType,
    });

    await prisma.$transaction(async (tx) => {
      await tx.zoneDetectedInstance.deleteMany({ where: { zoneId: job.zoneId } });

      for (const inst of instances) {
        await tx.zoneDetectedInstance.create({
          data: {
            zoneId: job.zoneId,
            jobId: job.id,
            instanceTrackId: inst.instanceTrackId,
            className: inst.className,
            confidence: inst.confidence,
            frameCount: inst.frameCount,
            voxelCount: inst.voxelCount,
            centroidX: inst.centroid.x,
            centroidY: inst.centroid.y,
            centroidZ: inst.centroid.z,
            boundingBox: inst.boundingBox as unknown as Prisma.InputJsonValue,
            colorHex: inst.colorHex,
          },
        });
      }

      await tx.reconstructionJob.update({
        where: { id: job.id },
        data: {
          status: "COMPLETED",
          progressPct: 100,
          stage: "Mapa 3D e instancias completados",
          resultAssetId: asset.id,
          completedAt: new Date(),
        },
      });
    });

    return reply.code(200).send({
      ok: true,
      assetId: asset.id,
      detectedInstanceCount: instances.length,
    });
  });

  app.post("/api/internal/recon/:jobId/fail", async (request, reply) => {
    if (!verifyWorkerSecret(request, reply)) return;

    const { jobId } = request.params as { jobId: string };
    if (!isUuid(jobId)) {
      return reply.code(400).send({ error: "Identificador de trabajo inválido." });
    }

    const payload = z
      .object({ errorMessage: z.string().min(1).max(2000) })
      .parse(request.body);

    await prisma.reconstructionJob.update({
      where: { id: jobId },
      data: {
        status: "FAILED",
        stage: "Error en reconstrucción",
        errorMessage: payload.errorMessage,
      },
    });

    return { ok: true };
  });
}

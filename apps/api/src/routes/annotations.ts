import { randomUUID } from "node:crypto";
import type {
  AnnotationAttachment as AttachmentRecord,
  Prisma,
  ZoneAnnotation as AnnotationRecord,
} from "@prisma/client";
import type { MultipartFile } from "@fastify/multipart";
import type { FastifyInstance } from "fastify";
import {
  CreateAnnotationSchema,
  UpdateAnnotationSchema,
  type AnnotationAttachment,
  type AnnotationCategory,
  type UpdateAnnotation,
  type ZoneAnnotation,
} from "@lidar-mapper/shared";
import { getConfig } from "../config.js";
import { prisma } from "../lib/prisma.js";
import {
  deleteObjectSafe,
  getObjectStreamOrBytes,
  uploadBuffer,
} from "../lib/storage.js";

const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;

type AnnotationWithAttachments = AnnotationRecord & {
  attachments: AttachmentRecord[];
};

function serializeAttachment(
  attachment: AttachmentRecord
): AnnotationAttachment {
  return {
    id: attachment.id,
    annotationId: attachment.annotationId,
    mimeType: attachment.mimeType,
    fileSizeBytes: attachment.fileSizeBytes,
    url: `/api/attachments/${attachment.id}/file`,
    createdAt: attachment.createdAt.toISOString(),
  };
}

function serializeAnnotation(
  annotation: AnnotationWithAttachments
): ZoneAnnotation {
  return {
    id: annotation.id,
    zoneId: annotation.zoneId,
    title: annotation.title,
    category: annotation.category as AnnotationCategory,
    description: annotation.description,
    posX: annotation.posX,
    posY: annotation.posY,
    posZ: annotation.posZ,
    attachments: annotation.attachments.map(serializeAttachment),
    createdAt: annotation.createdAt.toISOString(),
  };
}

async function zoneExists(zoneId: string): Promise<boolean> {
  const zone = await prisma.zone.findUnique({
    where: { id: zoneId },
    select: { id: true },
  });
  return zone !== null;
}

function getImageExtension(file: MultipartFile): string | null {
  switch (file.mimetype) {
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/webp":
      return "webp";
    default:
      return null;
  }
}

function buildAnnotationUpdateData(
  parsed: UpdateAnnotation
): Prisma.ZoneAnnotationUpdateInput {
  const data: Prisma.ZoneAnnotationUpdateInput = {};
  if (parsed.title !== undefined) data.title = parsed.title;
  if (parsed.category !== undefined) data.category = parsed.category;
  if (parsed.description !== undefined) data.description = parsed.description;
  if (parsed.posX !== undefined) data.posX = parsed.posX;
  if (parsed.posY !== undefined) data.posY = parsed.posY;
  if (parsed.posZ !== undefined) data.posZ = parsed.posZ;
  return data;
}

export async function registerAnnotationRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get<{ Params: { id: string } }>(
    "/api/zones/:id/annotations",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { id } = request.params;

      if (!(await zoneExists(id))) {
        return reply.code(404).send({ error: "Zone not found" });
      }

      const annotations = await prisma.zoneAnnotation.findMany({
        where: { zoneId: id },
        include: { attachments: true },
        orderBy: { createdAt: "asc" },
      });

      return { annotations: annotations.map(serializeAnnotation) };
    }
  );

  app.post<{ Params: { id: string } }>(
    "/api/zones/:id/annotations",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { id } = request.params;

      if (!(await zoneExists(id))) {
        return reply.code(404).send({ error: "Zone not found" });
      }

      const parsed = CreateAnnotationSchema.parse(request.body);

      const annotation = await prisma.zoneAnnotation.create({
        data: {
          zoneId: id,
          title: parsed.title,
          category: parsed.category,
          description: parsed.description,
          posX: parsed.posX,
          posY: parsed.posY,
          posZ: parsed.posZ,
        },
        include: { attachments: true },
      });

      return reply.code(201).send(serializeAnnotation(annotation));
    }
  );

  app.patch<{ Params: { id: string; annotationId: string } }>(
    "/api/zones/:id/annotations/:annotationId",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { id, annotationId } = request.params;

      const parsed = UpdateAnnotationSchema.parse(request.body);

      const existing = await prisma.zoneAnnotation.findFirst({
        where: { id: annotationId, zoneId: id },
        select: { id: true },
      });

      if (!existing) {
        return reply.code(404).send({ error: "Annotation not found" });
      }

      const annotation = await prisma.zoneAnnotation.update({
        where: { id: annotationId },
        data: buildAnnotationUpdateData(parsed),
        include: { attachments: true },
      });

      return serializeAnnotation(annotation);
    }
  );

  app.delete<{ Params: { id: string; annotationId: string } }>(
    "/api/zones/:id/annotations/:annotationId",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { id, annotationId } = request.params;

      const annotation = await prisma.zoneAnnotation.findFirst({
        where: { id: annotationId, zoneId: id },
        include: { attachments: true },
      });

      if (!annotation) {
        return reply.code(404).send({ error: "Annotation not found" });
      }

      const config = getConfig();
      for (const attachment of annotation.attachments) {
        await deleteObjectSafe({
          bucket: config.S3_BUCKET_ATTACHMENTS,
          key: attachment.objectKey,
        });
      }

      await prisma.zoneAnnotation.delete({ where: { id: annotationId } });

      return reply.code(204).send();
    }
  );

  app.post<{ Params: { id: string; annotationId: string } }>(
    "/api/zones/:id/annotations/:annotationId/attachments",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { id, annotationId } = request.params;

      const annotation = await prisma.zoneAnnotation.findFirst({
        where: { id: annotationId, zoneId: id },
        select: { id: true },
      });

      if (!annotation) {
        return reply.code(404).send({ error: "Annotation not found" });
      }

      const file = await request.file();
      if (!file) {
        return reply.code(400).send({ error: "Missing file" });
      }

      const buffer = await file.toBuffer();
      const extension = getImageExtension(file);

      if (!extension || buffer.length > MAX_ATTACHMENT_BYTES) {
        return reply.code(400).send({
          error:
            "Invalid attachment: expected a PNG, JPEG or WebP image up to 15 MB",
        });
      }

      const config = getConfig();
      const objectKey = `annotations/${annotationId}/${randomUUID()}.${extension}`;

      await uploadBuffer({
        bucket: config.S3_BUCKET_ATTACHMENTS,
        key: objectKey,
        body: buffer,
        contentType: file.mimetype,
      });

      const attachment = await prisma.annotationAttachment.create({
        data: {
          annotationId,
          objectKey,
          mimeType: file.mimetype,
          fileSizeBytes: buffer.length,
        },
      });

      return reply.code(201).send(serializeAttachment(attachment));
    }
  );

  app.get<{ Params: { attachmentId: string } }>(
    "/api/attachments/:attachmentId/file",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { attachmentId } = request.params;

      const attachment = await prisma.annotationAttachment.findUnique({
        where: { id: attachmentId },
      });

      if (!attachment) {
        return reply.code(404).send({ error: "Attachment not found" });
      }

      const config = getConfig();
      const { body } = await getObjectStreamOrBytes({
        bucket: config.S3_BUCKET_ATTACHMENTS,
        key: attachment.objectKey,
      });

      reply.type(attachment.mimeType);
      return reply.send(Buffer.from(body));
    }
  );
}

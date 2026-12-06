import { z } from "zod";

// Categorías de anotación
export const AnnotationCategorySchema = z.enum([
  "INFO",
  "ISSUE",
  "MEASUREMENT_NOTE",
  "LANDMARK",
]);

export type AnnotationCategory = z.infer<typeof AnnotationCategorySchema>;

// Anotación a crear
export const CreateAnnotationSchema = z.object({
  title: z.string().trim().min(1).max(160),
  category: AnnotationCategorySchema.default("INFO"),
  description: z.string().max(4000).default(""),
  posX: z.number().finite(),
  posY: z.number().finite(),
  posZ: z.number().finite(),
});

export type CreateAnnotation = z.infer<typeof CreateAnnotationSchema>;

// Anotación a actualizar (parcial)
export const UpdateAnnotationSchema = CreateAnnotationSchema.partial();

export type UpdateAnnotation = z.infer<typeof UpdateAnnotationSchema>;

// Adjunto de archivo a anotación
export const AnnotationAttachmentSchema = z.object({
  id: z.string().uuid(),
  annotationId: z.string().uuid(),
  mimeType: z.string(),
  fileSizeBytes: z.number().int().nonnegative(),
  url: z.string(),
  createdAt: z.string().datetime(),
});

export type AnnotationAttachment = z.infer<typeof AnnotationAttachmentSchema>;

// Anotación completa con adjuntos
export const ZoneAnnotationSchema = z.object({
  id: z.string().uuid(),
  zoneId: z.string().uuid(),
  title: z.string(),
  category: AnnotationCategorySchema,
  description: z.string(),
  posX: z.number().finite(),
  posY: z.number().finite(),
  posZ: z.number().finite(),
  attachments: z.array(AnnotationAttachmentSchema),
  createdAt: z.string().datetime(),
});

export type ZoneAnnotation = z.infer<typeof ZoneAnnotationSchema>;
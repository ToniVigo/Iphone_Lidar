import { z } from "zod";
import {
  BoundingBox3DSchema,
  GpsCoordinatesSchema,
} from "./geometry.js";
import { ZoneMeasurementSchema } from "./measurement.js";
import { ZoneAnnotationSchema } from "./annotation.js";
import {
  CaptureSourceSchema,
  ReconstructionJobSchema,
  ZoneDetectedInstanceSchema,
} from "./reconstruction.js";

// Formatos de escaneo admitidos
export const ScanFormatSchema = z.enum(["GLB", "OBJ"]);

export type ScanFormat = z.infer<typeof ScanFormatSchema>;

// Activo de escaneo (malla 3D)
export const ScanAssetSchema = z.object({
  id: z.string().uuid(),
  zoneId: z.string().uuid(),
  format: ScanFormatSchema,
  fileSizeBytes: z.number().int().nonnegative(),
  vertexCount: z.number().int().nonnegative(),
  triangleCount: z.number().int().nonnegative(),
  boundingBox: BoundingBox3DSchema.nullable(),
  modelUrl: z.string(),
  thumbnailUrl: z.string().nullable(),
  createdAt: z.string().datetime(),
});

export type ScanAsset = z.infer<typeof ScanAssetSchema>;

// Metadatos de zona para creación
export const CreateZoneMetadataSchema = GpsCoordinatesSchema.extend({
  name: z.string().trim().min(1).max(160),
  description: z.string().max(4000).default(""),
  capturedAt: z.string().datetime().optional(),
  captureSource: CaptureSourceSchema.optional(),
});

export type CreateZoneMetadata = z.infer<typeof CreateZoneMetadataSchema>;

// Zona a actualizar (parcial con GPS)
export const UpdateZoneSchema = GpsCoordinatesSchema.extend({
  name: z.string().trim().min(1).max(160),
  description: z.string().max(4000),
  capturedAt: z.string().datetime(),
}).partial();

export type UpdateZone = z.infer<typeof UpdateZoneSchema>;

// Resumen de zona (lista)
export const ZoneSummarySchema = GpsCoordinatesSchema.extend({
  id: z.string().uuid(),
  name: z.string(),
  description: z.string(),
  ownerId: z.string().uuid(),
  capturedAt: z.string().datetime(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  primaryAsset: ScanAssetSchema.nullable(),
  measurementCount: z.number().int().nonnegative(),
  annotationCount: z.number().int().nonnegative(),
  captureSource: CaptureSourceSchema.default("WEB_UPLOAD"),
  detectedInstanceCount: z.number().int().nonnegative().default(0),
  latestReconstructionJob: ReconstructionJobSchema.nullable().default(null),
});

export type ZoneSummary = z.infer<typeof ZoneSummarySchema>;

// Detalle completo de zona
export const ZoneDetailSchema = ZoneSummarySchema.extend({
  assets: z.array(ScanAssetSchema),
  measurements: z.array(ZoneMeasurementSchema),
  annotations: z.array(ZoneAnnotationSchema),
  detectedInstances: z.array(ZoneDetectedInstanceSchema).default([]),
  reconstructionJobs: z.array(ReconstructionJobSchema).default([]),
});

export type ZoneDetail = z.infer<typeof ZoneDetailSchema>;
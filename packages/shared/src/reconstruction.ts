import { z } from "zod";
import { BoundingBox3DSchema, Vec3Schema } from "./geometry.js";

// CaptureSourceSchema
export const CaptureSourceSchema = z.enum(["LIDAR_IOS", "RGB_VIO_IOS", "WEB_UPLOAD"]);
export type CaptureSource = z.infer<typeof CaptureSourceSchema>;

// ReconstructionStatusSchema
export const ReconstructionStatusSchema = z.enum(["QUEUED", "PROCESSING", "COMPLETED", "FAILED"]);
export type ReconstructionStatus = z.infer<typeof ReconstructionStatusSchema>;

// CameraIntrinsicsSchema
export const CameraIntrinsicsSchema = z.object({
  fx: z.number().positive().finite(),
  fy: z.number().positive().finite(),
  cx: z.number().nonnegative().finite(),
  cy: z.number().nonnegative().finite(),
});
export type CameraIntrinsics = z.infer<typeof CameraIntrinsicsSchema>;

// VisionKeyframeSchema
export const VisionKeyframeSchema = z.object({
  index: z.number().int().nonnegative(),
  filename: z.string().min(1).max(120),
  timestamp: z.number().finite(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  intrinsics: CameraIntrinsicsSchema,
  cameraToWorld: z.array(z.number().finite()).length(16),
  validLuminanceRatio: z.number().min(0).max(1).default(0.5),
  featurePoints: z.array(Vec3Schema).max(1024).default([]),
});
export type VisionKeyframe = z.infer<typeof VisionKeyframeSchema>;

// VisionCaptureManifestSchema
export const VisionCaptureManifestSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  voxelSizeM: z.number().min(0.015).max(0.08).default(0.025),
  torchEnabled: z.boolean().default(true),
  keyframes: z.array(VisionKeyframeSchema).min(1).max(200),
});
export type VisionCaptureManifest = z.infer<typeof VisionCaptureManifestSchema>;

// ZoneDetectedInstanceSchema
export const ZoneDetectedInstanceSchema = z.object({
  id: z.string().uuid(),
  zoneId: z.string().uuid(),
  instanceTrackId: z.number().int().nonnegative(),
  className: z.string().min(1).max(120),
  confidence: z.number().min(0).max(1),
  frameCount: z.number().int().positive(),
  voxelCount: z.number().int().positive(),
  centroid: Vec3Schema,
  boundingBox: BoundingBox3DSchema,
  colorHex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  createdAt: z.string().datetime(),
});
export type ZoneDetectedInstance = z.infer<typeof ZoneDetectedInstanceSchema>;

// ReconstructionJobSchema
export const ReconstructionJobSchema = z.object({
  id: z.string().uuid(),
  zoneId: z.string().uuid(),
  status: ReconstructionStatusSchema,
  progressPct: z.number().int().min(0).max(100),
  stage: z.string(),
  frameCount: z.number().int().nonnegative(),
  voxelSizeM: z.number().positive(),
  resultAssetId: z.string().uuid().nullable(),
  detectedInstanceCount: z.number().int().nonnegative(),
  errorMessage: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  completedAt: z.string().datetime().nullable(),
});
export type ReconstructionJob = z.infer<typeof ReconstructionJobSchema>;

// WorkerProgressPayloadSchema
export const WorkerProgressPayloadSchema = z.object({
  progressPct: z.number().int().min(0).max(100),
  stage: z.string().min(1).max(160),
});
export type WorkerProgressPayload = z.infer<typeof WorkerProgressPayloadSchema>;

// WorkerDetectedInstanceInputSchema
export const WorkerDetectedInstanceInputSchema = z.object({
  instanceTrackId: z.number().int().nonnegative(),
  className: z.string().min(1).max(120),
  confidence: z.number().min(0).max(1),
  frameCount: z.number().int().positive(),
  voxelCount: z.number().int().positive(),
  centroid: Vec3Schema,
  boundingBox: BoundingBox3DSchema,
  colorHex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
});
export type WorkerDetectedInstanceInput = z.infer<typeof WorkerDetectedInstanceInputSchema>;
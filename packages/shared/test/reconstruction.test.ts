import { describe, it, expect } from "vitest";

import { VisionCaptureManifestSchema } from "../src/index.js";
import { ZoneDetectedInstanceSchema, ReconstructionJobSchema } from "../src/index.js";
import { ZoneSummarySchema, ZoneDetailSchema } from "../src/index.js";

describe("VisionCaptureManifestSchema", () => {
  it("acepta un manifiesto válido con matriz cameraToWorld de 16 floats", () => {
    const validManifest = {
      schemaVersion: 1,
      voxelSizeM: 0.025,
      torchEnabled: true,
      keyframes: [
        {
          index: 0,
          filename: "frame_001.jpg",
          timestamp: 1000000,
          width: 1920,
          height: 1080,
          intrinsics: { fx: 1000, fy: 1000, cx: 960, cy: 540 },
          cameraToWorld: [
            1, 0, 0, 0,
            0, 1, 0, 0,
            0, 0, 1, 0,
            0, 0, 0, 1,
          ],
          validLuminanceRatio: 0.5,
          featurePoints: [],
        },
      ],
    };
    const result = VisionCaptureManifestSchema.safeParse(validManifest);
    expect(result.success).toBe(true);
  });

  it("rechaza voxelSizeM menor de 0.015", () => {
    const result = VisionCaptureManifestSchema.safeParse({
      schemaVersion: 1,
      voxelSizeM: 0.01,
      torchEnabled: true,
      keyframes: [{ index: 0, filename: "f.jpg", timestamp: 1, width: 1, height: 1, intrinsics: { fx: 1, fy: 1, cx: 0, cy: 0 }, cameraToWorld: new Array(16).fill(1) }],
    });
    expect(result.success).toBe(false);
  });

  it("rechaza voxelSizeM mayor de 0.08", () => {
    const result = VisionCaptureManifestSchema.safeParse({
      schemaVersion: 1,
      voxelSizeM: 0.1,
      torchEnabled: true,
      keyframes: [{ index: 0, filename: "f.jpg", timestamp: 1, width: 1, height: 1, intrinsics: { fx: 1, fy: 1, cx: 0, cy: 0 }, cameraToWorld: new Array(16).fill(1) }],
    });
    expect(result.success).toBe(false);
  });

  it("rechaza matriz cameraToWorld de longitud distinta de 16", () => {
    const result = VisionCaptureManifestSchema.safeParse({
      schemaVersion: 1,
      voxelSizeM: 0.025,
      torchEnabled: true,
      keyframes: [
        {
          index: 0,
          filename: "f.jpg",
          timestamp: 1,
          width: 1,
          height: 1,
          intrinsics: { fx: 1, fy: 1, cx: 0, cy: 0 },
          cameraToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0],
        },
      ],
    });
    expect(result.success).toBe(false);
  });
});

describe("ZoneDetectedInstanceSchema", () => {
  it("acepta un instance detectado válido con UUID, colorHex y progressPct", () => {
    const result = ZoneDetectedInstanceSchema.safeParse({
      id: "11111111-1111-1111-1111-111111111111",
      zoneId: "22222222-2222-2222-2222-222222222222",
      instanceTrackId: 1,
      className: "test_class",
      confidence: 0.95,
      frameCount: 5,
      voxelCount: 1000,
      centroid: { x: 1.0, y: 2.0, z: 3.0 },
      boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 }, size: { x: 10, y: 10, z: 10 } },
      colorHex: "#FF5733",
      createdAt: "2024-01-01T00:00:00Z",
    });
    expect(result.success).toBe(true);
  });

  it("rechaza colorHex sin el formato #RRGGBB", () => {
    const result = ZoneDetectedInstanceSchema.safeParse({
      id: "11111111-1111-1111-1111-111111111111",
      zoneId: "22222222-2222-2222-2222-222222222222",
      instanceTrackId: 1,
      className: "test_class",
      confidence: 0.95,
      frameCount: 5,
      voxelCount: 1000,
      centroid: { x: 1.0, y: 2.0, z: 3.0 },
      boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 }, size: { x: 10, y: 10, z: 10 } },
      colorHex: "FF5733",
      createdAt: "2024-01-01T00:00:00Z",
    });
    expect(result.success).toBe(false);
  });

  it("rechaza UUIDs inválidos", () => {
    const result = ZoneDetectedInstanceSchema.safeParse({
      id: "not-a-uuid",
      zoneId: "22222222-2222-2222-2222-222222222222",
      instanceTrackId: 1,
      className: "test_class",
      confidence: 0.95,
      frameCount: 5,
      voxelCount: 1000,
      centroid: { x: 1.0, y: 2.0, z: 3.0 },
      boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 }, size: { x: 10, y: 10, z: 10 } },
      colorHex: "#FF5733",
      createdAt: "2024-01-01T00:00:00Z",
    });
    expect(result.success).toBe(false);
  });
});

describe("ReconstructionJobSchema", () => {
  it("acepta un job de reconstrucción válido", () => {
    const result = ReconstructionJobSchema.safeParse({
      id: "11111111-1111-1111-1111-111111111111",
      zoneId: "22222222-2222-2222-2222-222222222222",
      status: "PROCESSING",
      progressPct: 50,
      stage: "meshing",
      frameCount: 100,
      voxelSizeM: 0.025,
      resultAssetId: "33333333-3333-3333-3333-333333333333",
      detectedInstanceCount: 5,
      errorMessage: null,
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-02T00:00:00Z",
      completedAt: "2024-01-03T00:00:00Z",
    });
    expect(result.success).toBe(true);
  });

  it("rechaza progressPct menor de 0", () => {
    const result = ReconstructionJobSchema.safeParse({
      id: "11111111-1111-1111-1111-111111111111",
      zoneId: "22222222-2222-2222-2222-222222222222",
      status: "PROCESSING",
      progressPct: -1,
      stage: "meshing",
      frameCount: 100,
      voxelSizeM: 0.025,
      resultAssetId: "33333333-3333-3333-3333-333333333333",
      detectedInstanceCount: 5,
      errorMessage: null,
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-02T00:00:00Z",
      completedAt: "2024-01-03T00:00:00Z",
    });
    expect(result.success).toBe(false);
  });

  it("rechaza progressPct mayor de 100", () => {
    const result = ReconstructionJobSchema.safeParse({
      id: "11111111-1111-1111-1111-111111111111",
      zoneId: "22222222-2222-2222-2222-222222222222",
      status: "PROCESSING",
      progressPct: 101,
      stage: "meshing",
      frameCount: 100,
      voxelSizeM: 0.025,
      resultAssetId: "33333333-3333-3333-3333-333333333333",
      detectedInstanceCount: 5,
      errorMessage: null,
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-02T00:00:00Z",
      completedAt: "2024-01-03T00:00:00Z",
    });
    expect(result.success).toBe(false);
  });

  it("rechaza fechas no ISO", () => {
    const result = ReconstructionJobSchema.safeParse({
      id: "11111111-1111-1111-1111-111111111111",
      zoneId: "22222222-2222-2222-2222-222222222222",
      status: "PROCESSING",
      progressPct: 50,
      stage: "meshing",
      frameCount: 100,
      voxelSizeM: 0.025,
      resultAssetId: "33333333-3333-3333-3333-333333333333",
      detectedInstanceCount: 5,
      errorMessage: null,
      createdAt: "invalid-date",
      updatedAt: "2024-01-02T00:00:00Z",
      completedAt: "2024-01-03T00:00:00Z",
    });
    expect(result.success).toBe(false);
  });
});

describe("ZoneSummarySchema retrocompatibilidad", () => {
  it("rellena captureSource con WEB_UPLOAD por defecto", () => {
    const oldZone = {
      id: "11111111-1111-1111-1111-111111111111",
      name: "Old Zone",
      description: "Desc",
      ownerId: "44444444-4444-4444-4444-444444444444",
      capturedAt: "2024-01-01T00:00:00Z",
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
      primaryAsset: null,
      measurementCount: 0,
      annotationCount: 0,
    };
    const result = ZoneSummarySchema.safeParse(oldZone);
    expect(result.success).toBe(true);
    expect(result.data.captureSource).toBe("WEB_UPLOAD");
  });

  it("rellena detectedInstanceCount con 0 por defecto", () => {
    const oldZone = {
      id: "11111111-1111-1111-1111-111111111111",
      name: "Old Zone",
      description: "Desc",
      ownerId: "44444444-4444-4444-4444-444444444444",
      capturedAt: "2024-01-01T00:00:00Z",
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
      primaryAsset: null,
      measurementCount: 0,
      annotationCount: 0,
    };
    const result = ZoneSummarySchema.safeParse(oldZone);
    expect(result.success).toBe(true);
    expect(result.data.detectedInstanceCount).toBe(0);
  });

  it("rellena latestReconstructionJob con null por defecto", () => {
    const oldZone = {
      id: "11111111-1111-1111-1111-111111111111",
      name: "Old Zone",
      description: "Desc",
      ownerId: "44444444-4444-4444-4444-444444444444",
      capturedAt: "2024-01-01T00:00:00Z",
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
      primaryAsset: null,
      measurementCount: 0,
      annotationCount: 0,
    };
    const result = ZoneSummarySchema.safeParse(oldZone);
    expect(result.success).toBe(true);
    expect(result.data.latestReconstructionJob).toBeNull();
  });
});

describe("ZoneDetailSchema retrocompatibilidad", () => {
  it("rellena detectedInstances con array vacío por defecto", () => {
    const oldZone = {
      id: "11111111-1111-1111-1111-111111111111",
      name: "Old Zone",
      description: "Desc",
      ownerId: "44444444-4444-4444-4444-444444444444",
      capturedAt: "2024-01-01T00:00:00Z",
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
      primaryAsset: null,
      measurementCount: 0,
      annotationCount: 0,
      assets: [],
      measurements: [],
      annotations: [],
    };
    const result = ZoneDetailSchema.safeParse(oldZone);
    expect(result.success).toBe(true);
    expect(result.data.detectedInstances).toEqual([]);
  });

  it("rellena reconstructionJobs con array vacío por defecto", () => {
    const oldZone = {
      id: "11111111-1111-1111-1111-111111111111",
      name: "Old Zone",
      description: "Desc",
      ownerId: "44444444-4444-4444-4444-444444444444",
      capturedAt: "2024-01-01T00:00:00Z",
      createdAt: "2024-01-01T00:00:00Z",
      updatedAt: "2024-01-01T00:00:00Z",
      primaryAsset: null,
      measurementCount: 0,
      annotationCount: 0,
      assets: [],
      measurements: [],
      annotations: [],
    };
    const result = ZoneDetailSchema.safeParse(oldZone);
    expect(result.success).toBe(true);
    expect(result.data.reconstructionJobs).toEqual([]);
  });
});
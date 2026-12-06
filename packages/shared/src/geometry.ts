import { z } from "zod";

// Vector 3D - coordenadas en metros (Y-up system)
export const Vec3Schema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  z: z.number().finite(),
});

export type Vec3 = z.infer<typeof Vec3Schema>;

// Bounding Box 3D - cálculo exacto según convención del proyecto
export const BoundingBox3DSchema = z.object({
  min: Vec3Schema,
  max: Vec3Schema,
  size: Vec3Schema,
});

export type BoundingBox3D = z.infer<typeof BoundingBox3DSchema>;

// Coordenadas GPS - opcionales para coherencia con datos de campo
export const GpsCoordinatesSchema = z.object({
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  altitude: z.number().finite().nullable().optional(),
  headingDeg: z.number().min(0).max(360).nullable().optional(),
  horizontalAccuracyM: z.number().nonnegative().finite().nullable().optional(),
});

export type GpsCoordinates = z.infer<typeof GpsCoordinatesSchema>;
import { z } from "zod";
import { Vec3Schema, type Vec3 } from "./geometry.js";

// Tipos de medición soportados
export const MeasurementTypeSchema = z.enum(["DISTANCE", "AREA"]);

export type MeasurementType = z.infer<typeof MeasurementTypeSchema>;

// Unidades métricas
export const MeasurementUnitSchema = z.enum(["m", "m2"]);

export type MeasurementUnit = z.infer<typeof MeasurementUnitSchema>;

// Schema base para creación de mediciones
const BaseCreateMeasurementSchema = z.object({
  type: MeasurementTypeSchema,
  label: z.string().trim().min(1).max(120),
  points: z.array(Vec3Schema).min(2).max(200),
});

// Medición refinada con validación condicional
export const CreateMeasurementSchema = BaseCreateMeasurementSchema.superRefine(
  (data, ctx) => {
    if (data.type === "DISTANCE" && data.points.length < 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.too_small,
        minimum: 2,
        type: "array",
        inclusive: true,
        path: ["points"],
        message: "Las medidas de distancia requieren al menos 2 puntos",
      });
    }
    if (data.type === "AREA" && data.points.length < 3) {
      ctx.addIssue({
        code: z.ZodIssueCode.too_small,
        minimum: 3,
        type: "array",
        inclusive: true,
        path: ["points"],
        message: "Las medidas de área requieren al menos 3 puntos",
      });
    }
  }
);

export type CreateMeasurement = z.infer<typeof CreateMeasurementSchema>;

// Medición asignada a zona
export const ZoneMeasurementSchema = z.object({
  id: z.string().uuid(),
  zoneId: z.string().uuid(),
  type: MeasurementTypeSchema,
  label: z.string(),
  points: z.array(Vec3Schema),
  unit: MeasurementUnitSchema,
  value: z.number().nonnegative().finite(),
  createdAt: z.string().datetime(),
});

export type ZoneMeasurement = z.infer<typeof ZoneMeasurementSchema>;

/**
 * Calcula la distancia total de una polilínea en metros.
 * Usa distancia euclídea 3D entre puntos consecutivos.
 * Devuelve 0 si hay menos de 2 puntos.
 */
export function computePolylineDistanceMeters(points: Vec3[]): number {
  if (points.length < 2) {
    return 0;
  }

  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - points[i - 1].x;
    const dy = points[i].y - points[i - 1].y;
    const dz = points[i].z - points[i - 1].z;
    total += Math.hypot(dx, dy, dz);
  }
  return total;
}

/**
 * Calcula el área de un polígono 3D en metros cuadrados.
 * Usa el método de Newell trasladando al primer vértice para estabilidad numérica.
 * Funciona en suelo XZ, paredes XY/YZ o planos inclinados en sistema Y-up.
 * Devuelve 0 si hay menos de 3 puntos.
 */
export function computePolygonAreaSqMeters(points: Vec3[]): number {
  if (points.length < 3) {
    return 0;
  }

  const n = points.length;
  const p0 = points[0];
  
  let nx = 0;
  let ny = 0;
  let nz = 0;

  for (let i = 0; i < n; i++) {
    const a = {
      x: points[i].x - p0.x,
      y: points[i].y - p0.y,
      z: points[i].z - p0.z,
    };
    const b = {
      x: points[(i + 1) % n].x - p0.x,
      y: points[(i + 1) % n].y - p0.y,
      z: points[(i + 1) % n].z - p0.z,
    };
    nx += a.y * b.z - a.z * b.y;
    ny += a.z * b.x - a.x * b.z;
    nz += a.x * b.y - a.y * b.x;
  }

  return 0.5 * Math.hypot(nx, ny, nz);
}
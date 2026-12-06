import type {
  Prisma,
  ZoneMeasurement as ZoneMeasurementRecord,
} from "@prisma/client";
import type { FastifyInstance } from "fastify";
import {
  CreateMeasurementSchema,
  computePolygonAreaSqMeters,
  computePolylineDistanceMeters,
  type MeasurementType,
  type Vec3,
  type ZoneMeasurement,
} from "@lidar-mapper/shared";
import { prisma } from "../lib/prisma.js";

function parsePoints(value: Prisma.JsonValue): Vec3[] {
  return value as unknown as Vec3[];
}

function serializeMeasurement(
  measurement: ZoneMeasurementRecord
): ZoneMeasurement {
  return {
    id: measurement.id,
    zoneId: measurement.zoneId,
    type: measurement.type as MeasurementType,
    label: measurement.label,
    points: parsePoints(measurement.points),
    unit: measurement.type === "AREA" ? "m2" : "m",
    value: measurement.valueMetersOrSqMeters,
    createdAt: measurement.createdAt.toISOString(),
  };
}

async function zoneExists(zoneId: string): Promise<boolean> {
  const zone = await prisma.zone.findUnique({
    where: { id: zoneId },
    select: { id: true },
  });
  return zone !== null;
}

export async function registerMeasurementRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get<{ Params: { id: string } }>(
    "/api/zones/:id/measurements",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { id } = request.params;

      if (!(await zoneExists(id))) {
        return reply.code(404).send({ error: "Zone not found" });
      }

      const measurements = await prisma.zoneMeasurement.findMany({
        where: { zoneId: id },
        orderBy: { createdAt: "asc" },
      });

      return { measurements: measurements.map(serializeMeasurement) };
    }
  );

  app.post<{ Params: { id: string } }>(
    "/api/zones/:id/measurements",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { id } = request.params;

      if (!(await zoneExists(id))) {
        return reply.code(404).send({ error: "Zone not found" });
      }

      const parsed = CreateMeasurementSchema.parse(request.body);
      const value =
        parsed.type === "AREA"
          ? computePolygonAreaSqMeters(parsed.points)
          : computePolylineDistanceMeters(parsed.points);

      const measurement = await prisma.zoneMeasurement.create({
        data: {
          zoneId: id,
          type: parsed.type,
          label: parsed.label,
          points: parsed.points as unknown as Prisma.InputJsonValue,
          valueMetersOrSqMeters: value,
        },
      });

      return reply.code(201).send(serializeMeasurement(measurement));
    }
  );

  app.delete<{ Params: { id: string; measurementId: string } }>(
    "/api/zones/:id/measurements/:measurementId",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const { id, measurementId } = request.params;

      const measurement = await prisma.zoneMeasurement.findFirst({
        where: { id: measurementId, zoneId: id },
        select: { id: true },
      });

      if (!measurement) {
        return reply.code(404).send({ error: "Measurement not found" });
      }

      await prisma.zoneMeasurement.delete({ where: { id: measurementId } });

      return reply.code(204).send();
    }
  );
}

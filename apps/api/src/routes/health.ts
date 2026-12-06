import type { FastifyInstance } from "fastify";
import { prisma } from "../lib/prisma.js";

export async function registerHealthRoutes(
  app: FastifyInstance
): Promise<void> {
  app.get("/api/health", async () => {
    await prisma.$queryRaw`SELECT 1`;

    return {
      status: "ok",
      service: "lidar-mapper-api",
      timestamp: new Date().toISOString(),
    };
  });
}

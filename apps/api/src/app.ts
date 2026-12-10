import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { ZodError } from "zod";
import { getConfig } from "./config.js";
import { MeshValidationError } from "./lib/mesh-inspector.js";
import { registerAuthPlugin } from "./plugins/auth.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerZoneRoutes } from "./routes/zones.js";
import { registerMeasurementRoutes } from "./routes/measurements.js";
import { registerAnnotationRoutes } from "./routes/annotations.js";
import { registerReconstructionRoutes } from "./routes/reconstructions.js";

const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isPrivateOrTailscaleHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();

  if (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1"
  ) {
    return true;
  }

  // Tailscale MagicDNS
  if (normalized.endsWith(".ts.net")) {
    return true;
  }

  const match = IPV4_PATTERN.exec(normalized);
  if (!match) {
    return false;
  }

  const first = Number(match[1]);
  const second = Number(match[2]);

  // RFC 1918 private networks
  if (first === 10) return true;
  if (first === 192 && second === 168) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;

  // Tailscale CGNAT range 100.64.0.0/10 (work order: 100.*)
  if (first === 100) return true;

  return false;
}

function isAllowedOrigin(origin: string, allowedOrigins: string[]): boolean {
  if (allowedOrigins.includes(origin)) {
    return true;
  }

  let hostname: string;
  try {
    hostname = new URL(origin).hostname;
  } catch {
    return false;
  }

  return isPrivateOrTailscaleHostname(hostname);
}

export async function buildApp(): Promise<FastifyInstance> {
  const config = getConfig();
  const app = Fastify({ logger: false });

  const allowedOrigins = config.CORS_ORIGINS.split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  await app.register(cors, {
    origin: (origin, callback) => {
      // Requests without an Origin header (native clients, curl) are allowed.
      if (!origin) {
        callback(null, true);
        return;
      }
      callback(null, isAllowedOrigin(origin, allowedOrigins));
    },
  });

  await app.register(multipart, {
    limits: {
      fileSize: config.MAX_UPLOAD_MB * 1024 * 1024,
      files: 210,
      fieldSize: 10 * 1024 * 1024,
    },
  });

  await registerAuthPlugin(app, config);

  app.setErrorHandler((error: unknown, _request, reply) => {
    if (error instanceof ZodError || error instanceof MeshValidationError) {
      return reply.code(400).send({ error: error.message });
    }

    const errObj =
      typeof error === "object" && error !== null
        ? (error as { statusCode?: unknown; message?: unknown })
        : null;
    const statusCode =
      errObj && typeof errObj.statusCode === "number" ? errObj.statusCode : undefined;
    if (statusCode !== undefined && statusCode < 500) {
      const message =
        errObj && typeof errObj.message === "string" ? errObj.message : "Bad request";
      return reply.code(statusCode).send({ error: message });
    }

    return reply.code(500).send({ error: "Internal server error" });
  });

  await registerHealthRoutes(app);
  await registerAuthRoutes(app);
  await registerZoneRoutes(app);
  await registerMeasurementRoutes(app);
  await registerAnnotationRoutes(app);
  await registerReconstructionRoutes(app);

  return app;
}

import fastifyJwt from "@fastify/jwt";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppConfig } from "../config.js";

type AuthPayload = {
  sub: string;
  email: string;
  role: "ADMIN" | "MEMBER";
};

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: AuthPayload;
    user: AuthPayload;
  }
}

declare module "fastify" {
  interface FastifyInstance {
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

function getQueryToken(query: unknown): string | undefined {
  if (typeof query !== "object" || query === null) return undefined;
  const record = query as Record<string, unknown>;
  const token = record.token;
  if (typeof token === "string" && token.trim().length > 0) {
    return token;
  }
  if (Array.isArray(token)) {
    const first = token[0];
    if (typeof first === "string" && first.trim().length > 0) {
      return first;
    }
  }
  return undefined;
}

function isTokenQueryAllowed(request: FastifyRequest): boolean {
  if (request.method !== "GET") return false;
  const url = request.url;
  return url.startsWith("/api/assets/") || url.startsWith("/api/attachments/");
}

export async function registerAuthPlugin(
  app: FastifyInstance,
  config: AppConfig
): Promise<void> {
  await app.register(fastifyJwt, {
    secret: config.JWT_SECRET,
    sign: {
      expiresIn: config.JWT_EXPIRES_IN,
    },
  });

  app.decorate("authenticate", async (request: FastifyRequest, _reply: FastifyReply) => {
    // Primary path: Authorization: Bearer ...
    const authHeader = request.headers.authorization;
    if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
      await request.jwtVerify();
      return;
    }

    // Safe fallback for direct asset/attachment downloads (GET only).
    if (isTokenQueryAllowed(request)) {
      const token = getQueryToken(request.query);
      if (token) {
        const payload = app.jwt.verify<AuthPayload>(token);
        request.user = payload;
        return;
      }
    }

    // No supported credentials found: trigger standard JWT verification error.
    await request.jwtVerify();
  });
}

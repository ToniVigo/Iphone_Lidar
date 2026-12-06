import type { User } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import {
  LoginRequestSchema,
  type AuthUser,
  type UserRole,
} from "@lidar-mapper/shared";
import { verifyPassword } from "../lib/password.js";
import { prisma } from "../lib/prisma.js";

function serializeUser(user: User): AuthUser {
  return {
    id: user.id,
    email: user.email,
    role: user.role as UserRole,
    createdAt: user.createdAt.toISOString(),
  };
}

export async function registerAuthRoutes(
  app: FastifyInstance
): Promise<void> {
  app.post("/api/auth/login", async (request, reply) => {
    const body = LoginRequestSchema.parse(request.body);

    const user = await prisma.user.findUnique({
      where: { email: body.email.toLowerCase() },
    });

    if (!user || !verifyPassword(body.password, user.passwordHash)) {
      return reply.code(401).send({ error: "Invalid credentials" });
    }

    const token = app.jwt.sign({
      sub: user.id,
      email: user.email,
      role: user.role as "ADMIN" | "MEMBER",
    });

    return {
      token,
      user: serializeUser(user),
    };
  });

  app.get(
    "/api/auth/me",
    { preHandler: [app.authenticate] },
    async (request, reply) => {
      const user = await prisma.user.findUnique({
        where: { id: request.user.sub },
      });

      if (!user) {
        return reply.code(404).send({ error: "User not found" });
      }

      return serializeUser(user);
    }
  );
}

import { PrismaClient } from "@prisma/client";
import { hashPassword } from "./password.js";
import type { AppConfig } from "../config.js";

export const prisma = new PrismaClient();

export async function seedAdminUser(
  client: PrismaClient,
  config: AppConfig,
): Promise<void> {
  const email = config.ADMIN_EMAIL.toLowerCase();
  const existing = await client.user.findUnique({ where: { email } });
  if (existing) {
    return;
  }

  await client.user.create({
    data: {
      email,
      passwordHash: hashPassword(config.ADMIN_PASSWORD),
      role: "ADMIN",
    },
  });
}

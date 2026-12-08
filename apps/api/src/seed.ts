import { getConfig } from "./config.js";
import { prisma, seedAdminUser } from "./lib/prisma.js";

try {
  await seedAdminUser(prisma, getConfig());
  console.log("✅ Admin user seeded successfully");
} catch (error) {
  console.error("❌ Failed to seed admin user:", error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
import { buildApp } from "./app.js";
import { getConfig } from "./config.js";
import { prisma, seedAdminUser } from "./lib/prisma.js";
import { ensureBuckets } from "./lib/storage.js";

const config = getConfig();

await ensureBuckets();
await seedAdminUser(prisma, config);

const app = await buildApp();
await app.listen({ host: config.API_HOST, port: config.API_PORT });

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  try {
    await app.close();
  } catch (error: unknown) {
    console.error(`[api] Error cerrando Fastify tras ${signal}:`, error);
  }

  try {
    await prisma.$disconnect();
  } catch (error: unknown) {
    console.error(`[api] Error desconectando Prisma tras ${signal}:`, error);
  }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void shutdown(signal).then(
      () => process.exit(0),
      (error: unknown) => {
        console.error(`[api] Fallo durante el apagado (${signal}):`, error);
        process.exit(1);
      }
    );
  });
}

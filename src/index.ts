import { buildApp } from "./app.js";
import { loadConfig } from "./config/env.js";
import { createMariaDbPool } from "./db/mariadb.js";
import { runMigrations } from "./db/migrator.js";
import { createRedisClient } from "./db/redis.js";

async function main() {
  const config = loadConfig();
  const db = createMariaDbPool(config.mariadb);
  const redis = createRedisClient(config.redis);

  const app = buildApp({
    config,
    db,
    redis,
    logger: true,
  });

  try {
    await db.ping();
    const migrationResult = await runMigrations(db);
    app.log.info(
      {
        applied: migrationResult.applied,
        skipped: migrationResult.skipped,
      },
      "MariaDB migrations complete",
    );

    await redis.ping();
    await app.listen({ host: config.host, port: config.port });
  } catch (err) {
    app.log.fatal({ err }, "Failed to start fpixel-platform-core");
    await Promise.allSettled([app.close(), db.end(), redis.quit()]);
    process.exit(1);
  }

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "Shutting down fpixel-platform-core");
    await Promise.allSettled([app.close(), db.end(), redis.quit()]);
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

void main();

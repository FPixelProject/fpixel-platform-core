import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabasePool } from "./mariadb.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultMigrationsDir = path.resolve(__dirname, "../../migrations");

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

export async function runMigrations(
  db: DatabasePool,
  migrationsDir = defaultMigrationsDir,
): Promise<MigrationResult> {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(255) NOT NULL PRIMARY KEY,
      checksum CHAR(64) NOT NULL,
      applied_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const [existingRows] = await db.query<{ version: string; checksum: string }>(
    "SELECT version, checksum FROM schema_migrations ORDER BY version ASC",
  );
  const appliedMap = new Map(existingRows.map((row) => [row.version, row.checksum]));

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8").trim();
    const checksum = crypto.createHash("sha256").update(sql, "utf8").digest("hex");

    const previousChecksum = appliedMap.get(file);
    if (previousChecksum) {
      if (previousChecksum !== checksum) {
        throw new Error(
          `Migration checksum mismatch for ${file}: expected ${previousChecksum}, got ${checksum}`,
        );
      }
      skipped.push(file);
      continue;
    }

    const statements = sql
      .split(/;\s*(?:\r?\n|$)/)
      .map((s) => s.trim())
      .filter(Boolean);

    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      for (const stmt of statements) {
        await conn.execute(stmt);
      }
      await conn.execute(
        "INSERT INTO schema_migrations (version, checksum) VALUES (?, ?)",
        [file, checksum],
      );
      await conn.commit();
      applied.push(file);
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  return { applied, skipped };
}

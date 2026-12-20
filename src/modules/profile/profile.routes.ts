import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DatabasePool } from "../../db/mariadb.js";

interface ProfileJoinRow {
  fpixel_uuid: string;
  username: string;
  email: string;
  created_at: Date | string;
  rank_id: string | null;
  rank_weight: number | string | null;
  coins: number | string | null;
  level: number | string | null;
  experience: number | string | null;
  stats_json: string | Record<string, unknown> | null;
}

interface VaultCountRow {
  total: number | string | null;
  unclaimed: number | string | null;
}

function toIso(value: Date | string): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function parseStats(raw: string | Record<string, unknown> | null): Record<string, Record<string, number>> {
  if (!raw) return {};
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, Record<string, number>>;
    }
    return {};
  } catch {
    return {};
  }
}

function extractRows<T>(result: unknown): T[] {
  if (Array.isArray(result) && Array.isArray(result[0])) {
    return result[0] as T[];
  }
  if (Array.isArray(result)) {
    return result as T[];
  }
  return [];
}

export function registerProfileRoutes(
  app: FastifyInstance,
  db: DatabasePool,
  authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
): void {
  app.get("/me/profile", { preHandler: authenticate }, async (request, reply) => {
    const fpixelUuid = request.authUser!.fpixel_uuid;

    const profileResult = await db.query<ProfileJoinRow>(
      `SELECT a.fpixel_uuid, a.username, a.email, a.created_at,
              p.rank_id, p.rank_weight, p.coins, p.level, p.experience, p.stats_json
         FROM fpixel_accounts a
         LEFT JOIN player_profiles_v3 p ON p.fpixel_uuid = a.fpixel_uuid
        WHERE a.fpixel_uuid = ?
        LIMIT 1`,
      [fpixelUuid],
    );
    const row = extractRows<ProfileJoinRow>(profileResult)[0];
    if (!row) {
      return reply.status(404).send({
        error: "ACCOUNT_NOT_FOUND",
        message: "Account not found",
      });
    }

    const vaultResult = await db.query<VaultCountRow>(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN claimed_at IS NULL THEN 1 ELSE 0 END), 0) AS unclaimed
         FROM migration_vault_items
        WHERE fpixel_uuid = ?`,
      [fpixelUuid],
    );
    const vaultRow = extractRows<VaultCountRow>(vaultResult)[0];

    return reply.status(200).send({
      fpixel_uuid: row.fpixel_uuid,
      username: row.username,
      email: row.email,
      created_at: toIso(row.created_at),
      rank_id: row.rank_id ?? null,
      rank_weight: row.rank_weight !== null && row.rank_weight !== undefined ? Number(row.rank_weight) : null,
      coins: row.coins !== null && row.coins !== undefined ? Number(row.coins) : 0,
      level: row.level !== null && row.level !== undefined ? Number(row.level) : 0,
      experience: row.experience !== null && row.experience !== undefined ? Number(row.experience) : 0,
      stats: parseStats(row.stats_json),
      vault: {
        total: Number(vaultRow?.total ?? 0),
        unclaimed: Number(vaultRow?.unclaimed ?? 0),
      },
    });
  });
}

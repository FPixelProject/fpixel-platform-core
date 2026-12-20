import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DatabasePool } from "../../db/mariadb.js";
import type { RedisClient } from "../../db/redis.js";

export interface CloudWorldMember {
  fpixel_uuid: string;
  role: string;
}

export interface EnrichedWorldUser {
  fpixel_uuid: string;
  username: string | null;
  rank_id: string | null;
  rank_weight: number | null;
  migrated: boolean;
}

export interface EnrichedCloudWorldMember extends EnrichedWorldUser {
  role: string;
}

interface CloudWorldRow {
  world_id: string;
  owner_fpixel_uuid: string;
  name: string;
  description: string | null;
  template_id: string;
  state: "sleeping" | "starting" | "active" | "saving";
  max_players: number;
  idle_sleep_seconds: number;
  members_json: string | CloudWorldMember[];
  storage_size_bytes: number | string;
  connect_host?: string | null;
  connect_port?: number | string | null;
  container_id?: string | null;
  last_active_at: Date | string;
  created_at: Date | string;
}

interface AccountProfileLookupRow {
  fpixel_uuid: string;
  username: string;
  email: string;
  rank_id: string | null;
  rank_weight: number | string | null;
}

export interface CleanCloudWorld {
  world_id: string;
  owner_fpixel_uuid: string;
  owner: EnrichedWorldUser;
  name: string;
  description: string | null;
  template_id: string;
  state: "sleeping" | "starting" | "active" | "saving";
  max_players: number;
  idle_sleep_seconds: number;
  members: EnrichedCloudWorldMember[];
  storage_size_bytes: number;
  connect_host: string | null;
  connect_port: number | null;
  connect_address: string | null;
  container_id: string | null;
  last_active_at: string;
  created_at: string;
}

interface RawCloudWorld {
  world_id: string;
  owner_fpixel_uuid: string;
  name: string;
  description: string | null;
  template_id: string;
  state: "sleeping" | "starting" | "active" | "saving";
  max_players: number;
  idle_sleep_seconds: number;
  members: CloudWorldMember[];
  storage_size_bytes: number;
  connect_host: string | null;
  connect_port: number | null;
  connect_address: string | null;
  container_id: string | null;
  last_active_at: string;
  created_at: string;
}

const ENDPOINT_REDIS_TTL_SECONDS = 86_400;

function endpointRedisKey(worldId: string): string {
  return `world:${worldId}:endpoint`;
}

function formatConnectAddress(host: string | null, port: number | null): string | null {
  return host && port ? `${host}:${port}` : null;
}

function toIso(value: Date | string): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function parseMembers(raw: string | CloudWorldMember[]): CloudWorldMember[] {
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return Array.isArray(parsed) ? (parsed as CloudWorldMember[]) : [];
  } catch {
    return [];
  }
}

function parseRawWorld(row: CloudWorldRow): RawCloudWorld {
  const connectHost = row.connect_host ?? null;
  const connectPort =
    row.connect_port !== null && row.connect_port !== undefined ? Number(row.connect_port) : null;
  const validPort = connectPort !== null && Number.isFinite(connectPort) && connectPort > 0 ? connectPort : null;
  return {
    world_id: row.world_id,
    owner_fpixel_uuid: row.owner_fpixel_uuid,
    name: row.name,
    description: row.description ?? null,
    template_id: row.template_id,
    state: row.state,
    max_players: Number(row.max_players),
    idle_sleep_seconds: Number(row.idle_sleep_seconds),
    members: parseMembers(row.members_json),
    storage_size_bytes: Number(row.storage_size_bytes),
    connect_host: connectHost,
    connect_port: validPort,
    connect_address: formatConnectAddress(connectHost, validPort),
    container_id: row.container_id ?? null,
    last_active_at: toIso(row.last_active_at),
    created_at: toIso(row.created_at),
  };
}

function hasWorldAccess(world: RawCloudWorld, fpixelUuid: string): boolean {
  if (world.owner_fpixel_uuid === fpixelUuid) {
    return true;
  }
  return world.members.some((m) => m.fpixel_uuid === fpixelUuid);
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

function toEnrichedUser(
  fpixelUuid: string,
  lookup: Map<string, AccountProfileLookupRow>,
): EnrichedWorldUser {
  const account = lookup.get(fpixelUuid);
  const migrated = Boolean(
    account && account.email && !account.email.toLowerCase().endsWith("@fpixel.local"),
  );
  return {
    fpixel_uuid: fpixelUuid,
    username: account?.username ?? null,
    rank_id: account?.rank_id ?? null,
    rank_weight:
      account?.rank_weight !== null && account?.rank_weight !== undefined
        ? Number(account.rank_weight)
        : null,
    migrated,
  };
}

async function applyRedisEndpointFallback(
  redis: RedisClient,
  rawWorlds: RawCloudWorld[],
): Promise<RawCloudWorld[]> {
  const result: RawCloudWorld[] = [];
  for (const w of rawWorlds) {
    if (w.state === "active" && (!w.connect_host || !w.connect_port)) {
      try {
        const cached = await redis.get(endpointRedisKey(w.world_id));
        if (cached) {
          const parsed = JSON.parse(cached) as {
            connect_host?: string | null;
            connect_port?: number | null;
            connect_address?: string | null;
            container_id?: string | null;
          };
          const host = parsed.connect_host ?? null;
          const port = typeof parsed.connect_port === "number" ? parsed.connect_port : null;
          result.push({
            ...w,
            connect_host: host,
            connect_port: port,
            connect_address: parsed.connect_address ?? formatConnectAddress(host, port),
            container_id: parsed.container_id ?? w.container_id,
          });
          continue;
        }
      } catch {
        // ignore cache errors and return DB values
      }
    }
    result.push(w);
  }
  return result;
}

async function enrichWorlds(
  db: DatabasePool,
  redis: RedisClient,
  rawWorlds: RawCloudWorld[],
): Promise<CleanCloudWorld[]> {
  if (rawWorlds.length === 0) {
    return [];
  }

  const withEndpoints = await applyRedisEndpointFallback(redis, rawWorlds);

  const uuidSet = new Set<string>();
  for (const w of withEndpoints) {
    if (w.owner_fpixel_uuid) {
      uuidSet.add(w.owner_fpixel_uuid);
    }
    for (const m of w.members) {
      if (m.fpixel_uuid) {
        uuidSet.add(m.fpixel_uuid);
      }
    }
  }

  const uuids = Array.from(uuidSet);
  const lookup = new Map<string, AccountProfileLookupRow>();
  if (uuids.length > 0) {
    const placeholders = uuids.map(() => "?").join(", ");
    const accountResult = await db.query<AccountProfileLookupRow>(
      `SELECT a.fpixel_uuid, a.username, a.email, p.rank_id, p.rank_weight
         FROM fpixel_accounts a
         LEFT JOIN player_profiles_v3 p ON p.fpixel_uuid = a.fpixel_uuid
        WHERE a.fpixel_uuid IN (${placeholders})`,
      uuids,
    );
    for (const row of extractRows<AccountProfileLookupRow>(accountResult)) {
      lookup.set(row.fpixel_uuid, row);
    }
  }

  return withEndpoints.map((w) => ({
    ...w,
    owner: toEnrichedUser(w.owner_fpixel_uuid, lookup),
    members: w.members.map((m) => ({
      ...toEnrichedUser(m.fpixel_uuid, lookup),
      role: m.role,
    })),
  }));
}

async function fetchRawWorldById(db: DatabasePool, worldId: string): Promise<RawCloudWorld | null> {
  const result = await db.query<CloudWorldRow>(
    `SELECT world_id, owner_fpixel_uuid, name, description, template_id, state,
            max_players, idle_sleep_seconds, members_json, storage_size_bytes,
            connect_host, connect_port, container_id, last_active_at, created_at
       FROM cloud_worlds
      WHERE world_id = ?
      LIMIT 1`,
    [worldId],
  );
  const rows = extractRows<CloudWorldRow>(result);
  return rows[0] ? parseRawWorld(rows[0]) : null;
}

async function notifyServerEngine(
  serverEngineUrl: string,
  path: string,
  authorizationHeader?: string,
): Promise<{ ok: boolean; data?: Record<string, unknown> }> {
  if (!serverEngineUrl) {
    return { ok: false };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (authorizationHeader) {
      headers.Authorization = authorizationHeader;
    }
    const response = await fetch(`${serverEngineUrl}${path}`, {
      method: "POST",
      headers,
      body: "{}",
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!response.ok) {
      return { ok: false };
    }
    try {
      const data = (await response.json()) as Record<string, unknown>;
      return { ok: true, data };
    } catch {
      return { ok: true };
    }
  } catch {
    return { ok: false };
  }
}

export function registerCloudWorldsRoutes(
  app: FastifyInstance,
  db: DatabasePool,
  redis: RedisClient,
  authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
  serverEngineUrl = "",
): void {
  app.get("/cloud-worlds", { preHandler: authenticate }, async (request, reply) => {
    const fpixelUuid = request.authUser!.fpixel_uuid;
    const result = await db.query<CloudWorldRow>(
      `SELECT world_id, owner_fpixel_uuid, name, description, template_id, state,
              max_players, idle_sleep_seconds, members_json, storage_size_bytes,
              connect_host, connect_port, container_id, last_active_at, created_at
         FROM cloud_worlds
        WHERE owner_fpixel_uuid = ?
           OR JSON_CONTAINS(members_json, JSON_OBJECT('fpixel_uuid', ?))
        ORDER BY created_at DESC`,
      [fpixelUuid, fpixelUuid],
    );
    const rawWorlds = extractRows<CloudWorldRow>(result).map(parseRawWorld);
    const worlds = await enrichWorlds(db, redis, rawWorlds);
    return reply.status(200).send({ worlds });
  });

  app.post("/cloud-worlds/:worldId/start", { preHandler: authenticate }, async (request, reply) => {
    const { worldId } = request.params as { worldId: string };
    const fpixelUuid = request.authUser!.fpixel_uuid;

    const existing = await fetchRawWorldById(db, worldId);
    if (!existing) {
      return reply.status(404).send({
        error: "WORLD_NOT_FOUND",
        message: "Cloud world not found",
      });
    }
    if (!hasWorldAccess(existing, fpixelUuid)) {
      return reply.status(403).send({
        error: "FORBIDDEN",
        message: "You do not have access to this cloud world",
      });
    }

    if (existing.state !== "active") {
      await db.execute(
        `UPDATE cloud_worlds
            SET state = 'starting', last_active_at = CURRENT_TIMESTAMP(3)
          WHERE world_id = ?`,
        [worldId],
      );
    }

    const authHeader =
      typeof request.headers.authorization === "string"
        ? request.headers.authorization
        : undefined;
    const engineResult = await notifyServerEngine(
      serverEngineUrl,
      `/worlds/${encodeURIComponent(worldId)}/join`,
      authHeader,
    );

    const connectHost =
      typeof engineResult.data?.connect_host === "string"
        ? engineResult.data.connect_host
        : existing.connect_host;
    const connectPort =
      typeof engineResult.data?.connect_port === "number" &&
      Number.isFinite(engineResult.data.connect_port) &&
      engineResult.data.connect_port > 0
        ? engineResult.data.connect_port
        : existing.connect_port;
    const containerId =
      typeof engineResult.data?.container_id === "string"
        ? engineResult.data.container_id
        : existing.container_id;
    const connectAddress = formatConnectAddress(connectHost, connectPort);

    await db.execute(
      `UPDATE cloud_worlds
          SET state = 'active',
              connect_host = ?,
              connect_port = ?,
              container_id = ?,
              last_active_at = CURRENT_TIMESTAMP(3)
        WHERE world_id = ?`,
      [connectHost, connectPort, containerId, worldId],
    );

    if (connectHost && connectPort) {
      await redis.set(
        endpointRedisKey(worldId),
        JSON.stringify({
          connect_host: connectHost,
          connect_port: connectPort,
          connect_address: connectAddress,
          container_id: containerId,
        }),
        "EX",
        ENDPOINT_REDIS_TTL_SECONDS,
      );
    }

    const refreshed = (await fetchRawWorldById(db, worldId)) ?? {
      ...existing,
      state: "active" as const,
      connect_host: connectHost,
      connect_port: connectPort,
      connect_address: connectAddress,
      container_id: containerId,
      last_active_at: new Date().toISOString(),
    };
    const [updated] = await enrichWorlds(db, redis, [refreshed]);

    return reply.status(200).send({
      world: updated,
      engine_synced: engineResult.ok,
    });
  });

  app.post("/cloud-worlds/:worldId/sleep", { preHandler: authenticate }, async (request, reply) => {
    const { worldId } = request.params as { worldId: string };
    const fpixelUuid = request.authUser!.fpixel_uuid;

    const existing = await fetchRawWorldById(db, worldId);
    if (!existing) {
      return reply.status(404).send({
        error: "WORLD_NOT_FOUND",
        message: "Cloud world not found",
      });
    }
    if (!hasWorldAccess(existing, fpixelUuid)) {
      return reply.status(403).send({
        error: "FORBIDDEN",
        message: "You do not have access to this cloud world",
      });
    }

    const authHeader =
      typeof request.headers.authorization === "string"
        ? request.headers.authorization
        : undefined;
    await notifyServerEngine(
      serverEngineUrl,
      `/worlds/${encodeURIComponent(worldId)}/leave`,
      authHeader,
    );

    await db.execute(
      `UPDATE cloud_worlds
          SET state = 'sleeping',
              connect_host = NULL,
              connect_port = NULL,
              container_id = NULL,
              last_active_at = CURRENT_TIMESTAMP(3)
        WHERE world_id = ?`,
      [worldId],
    );
    await redis.del(endpointRedisKey(worldId));

    const refreshed = (await fetchRawWorldById(db, worldId)) ?? {
      ...existing,
      state: "sleeping" as const,
      connect_host: null,
      connect_port: null,
      connect_address: null,
      container_id: null,
      last_active_at: new Date().toISOString(),
    };
    const [updated] = await enrichWorlds(db, redis, [refreshed]);

    return reply.status(200).send({
      world: updated,
    });
  });

  app.patch("/cloud-worlds/:worldId", { preHandler: authenticate }, async (request, reply) => {
    const { worldId } = request.params as { worldId: string };
    const fpixelUuid = request.authUser!.fpixel_uuid;

    const existing = await fetchRawWorldById(db, worldId);
    if (!existing) {
      return reply.status(404).send({
        error: "WORLD_NOT_FOUND",
        message: "Cloud world not found",
      });
    }
    if (existing.owner_fpixel_uuid !== fpixelUuid) {
      return reply.status(403).send({
        error: "FORBIDDEN",
        message: "Only the world owner can change settings",
      });
    }

    const body = (request.body ?? {}) as {
      name?: unknown;
      description?: unknown;
      max_players?: unknown;
      idle_sleep_seconds?: unknown;
    };

    const setClauses: string[] = [];
    const values: unknown[] = [];

    if (body.name !== undefined) {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!name || name.length > 64) {
        return reply.status(400).send({
          error: "INVALID_WORLD_NAME",
          message: "World name must be between 1 and 64 characters",
        });
      }
      setClauses.push("name = ?");
      values.push(name);
    }

    if (body.description !== undefined) {
      if (body.description !== null && typeof body.description !== "string") {
        return reply.status(400).send({
          error: "INVALID_DESCRIPTION",
          message: "Description must be a string or null",
        });
      }
      setClauses.push("description = ?");
      values.push(body.description);
    }

    if (body.max_players !== undefined) {
      const maxPlayers = Number(body.max_players);
      if (!Number.isInteger(maxPlayers) || maxPlayers < 1 || maxPlayers > 64) {
        return reply.status(400).send({
          error: "INVALID_MAX_PLAYERS",
          message: "max_players must be an integer between 1 and 64",
        });
      }
      setClauses.push("max_players = ?");
      values.push(maxPlayers);
    }

    if (body.idle_sleep_seconds !== undefined) {
      const idleSleep = Number(body.idle_sleep_seconds);
      if (!Number.isInteger(idleSleep) || idleSleep < 0 || idleSleep > 86400) {
        return reply.status(400).send({
          error: "INVALID_IDLE_SLEEP",
          message: "idle_sleep_seconds must be an integer between 0 and 86400",
        });
      }
      setClauses.push("idle_sleep_seconds = ?");
      values.push(idleSleep);
    }

    if (setClauses.length > 0) {
      await db.execute(
        `UPDATE cloud_worlds SET ${setClauses.join(", ")} WHERE world_id = ?`,
        [...values, worldId],
      );
    }

    const refreshed = (await fetchRawWorldById(db, worldId)) ?? existing;
    const [updated] = await enrichWorlds(db, redis, [refreshed]);

    return reply.status(200).send({ world: updated });
  });
}

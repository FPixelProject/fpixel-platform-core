import crypto from "node:crypto";
import net from "node:net";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DatabasePool } from "../../db/mariadb.js";
import type { RedisClient } from "../../db/redis.js";

export type WorldKind = "realm" | "singleplayer";
export type GuestInviteStatus = "pending" | "consumed" | "revoked";

export interface VelocityProxyConfig {
  controlUrl: string;
  publicAddress: string;
  internalApiKey?: string;
}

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

export interface WorldSettingsPayload {
  gamemode?: string;
  difficulty?: string;
  pvp?: boolean;
  keep_inventory?: boolean;
  mob_griefing?: boolean;
  daylight_cycle?: boolean;
  packages?: string[];
}

interface CloudWorldRow {
  world_id: string;
  owner_fpixel_uuid: string;
  name: string;
  description: string | null;
  template_id: string;
  world_kind?: WorldKind | null;
  world_seed?: string | null;
  state: "sleeping" | "starting" | "active" | "saving";
  max_players: number;
  idle_sleep_seconds: number;
  members_json: string | CloudWorldMember[];
  settings_json?: string | WorldSettingsPayload | null;
  storage_size_bytes: number | string;
  connect_host?: string | null;
  connect_port?: number | string | null;
  container_id?: string | null;
  last_active_at: Date | string;
  created_at: Date | string;
}

interface GuestInviteRow {
  invite_id: string;
  world_id: string;
  host_fpixel_uuid: string;
  guest_fpixel_uuid: string;
  tunnel_token: string;
  status: GuestInviteStatus;
  created_at: Date | string;
  expires_at: Date | string;
  consumed_at: Date | string | null;
}

export interface EnrichedGuestInvite {
  invite_id: string;
  world_id: string;
  world_name: string;
  world_kind: WorldKind;
  world_state: "sleeping" | "starting" | "active" | "saving";
  host_fpixel_uuid: string;
  host_username: string | null;
  guest_fpixel_uuid: string;
  guest_username: string | null;
  tunnel_token: string;
  status: GuestInviteStatus;
  created_at: string;
  expires_at: string;
  consumed_at: string | null;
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
  world_kind: WorldKind;
  world_seed: string | null;
  state: "sleeping" | "starting" | "active" | "saving";
  max_players: number;
  idle_sleep_seconds: number;
  members: EnrichedCloudWorldMember[];
  settings: WorldSettingsPayload | null;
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
  world_kind: WorldKind;
  world_seed: string | null;
  state: "sleeping" | "starting" | "active" | "saving";
  max_players: number;
  idle_sleep_seconds: number;
  members: CloudWorldMember[];
  settings: WorldSettingsPayload | null;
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

function parseSettings(raw: string | WorldSettingsPayload | null | undefined): WorldSettingsPayload | null {
  if (!raw) return null;
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    let packages: string[] | undefined;
    if (Array.isArray(obj.packages)) {
      const seen = new Set<string>();
      for (const entry of obj.packages) {
        if (typeof entry !== "string") continue;
        const cleaned = entry.trim().toLowerCase();
        if (/^[a-z0-9][a-z0-9_-]{1,63}$/.test(cleaned) && !seen.has(cleaned)) {
          seen.add(cleaned);
          if (seen.size >= 32) break;
        }
      }
      packages = Array.from(seen);
    }
    return {
      ...(typeof obj.gamemode === "string" ? { gamemode: obj.gamemode } : {}),
      ...(typeof obj.difficulty === "string" ? { difficulty: obj.difficulty } : {}),
      ...(typeof obj.pvp === "boolean" ? { pvp: obj.pvp } : {}),
      ...(typeof obj.keep_inventory === "boolean" ? { keep_inventory: obj.keep_inventory } : {}),
      ...(typeof obj.mob_griefing === "boolean" ? { mob_griefing: obj.mob_griefing } : {}),
      ...(typeof obj.daylight_cycle === "boolean" ? { daylight_cycle: obj.daylight_cycle } : {}),
      ...(packages !== undefined ? { packages } : {}),
    };
  } catch {
    return null;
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
    world_kind: row.world_kind === "singleplayer" ? "singleplayer" : "realm",
    world_seed: typeof row.world_seed === "string" && row.world_seed.trim() ? row.world_seed.trim() : null,
    state: row.state,
    max_players: Number(row.max_players),
    idle_sleep_seconds: Number(row.idle_sleep_seconds),
    members: parseMembers(row.members_json),
    settings: parseSettings(row.settings_json),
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
  publicProxyAddress?: string,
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

  const normalizedProxy = publicProxyAddress?.trim() || "";
  return withEndpoints.map((w) => ({
    ...w,
    connect_address:
      w.state === "active" && normalizedProxy ? normalizedProxy : w.connect_address,
    owner: toEnrichedUser(w.owner_fpixel_uuid, lookup),
    members: w.members.map((m) => ({
      ...toEnrichedUser(m.fpixel_uuid, lookup),
      role: m.role,
    })),
  }));
}

async function fetchRawWorldById(db: DatabasePool, worldId: string): Promise<RawCloudWorld | null> {
  const result = await db.query<CloudWorldRow>(
    `SELECT world_id, owner_fpixel_uuid, name, description, template_id, world_kind, world_seed, state,
            max_players, idle_sleep_seconds, members_json, settings_json, storage_size_bytes,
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
  body: Record<string, unknown> = {},
): Promise<{ ok: boolean; status?: number; data?: Record<string, unknown> }> {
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
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!response.ok) {
      return { ok: false, status: response.status };
    }
    try {
      const data = (await response.json()) as Record<string, unknown>;
      return { ok: true, status: response.status, data };
    } catch {
      return { ok: true, status: response.status };
    }
  } catch {
    return { ok: false };
  }
}

function encodeVarInt(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) {
      b |= 0x80;
    }
    bytes.push(b);
  } while (v !== 0);
  return Buffer.from(bytes);
}

function buildSlpPingPacket(host: string, port: number): Buffer {
  const hostBuf = Buffer.from(host, "utf8");
  const portBuf = Buffer.alloc(2);
  portBuf.writeUInt16BE(port, 0);
  const hsBody = Buffer.concat([
    encodeVarInt(0x00),
    encodeVarInt(777),
    encodeVarInt(hostBuf.length),
    hostBuf,
    portBuf,
    encodeVarInt(1),
  ]);
  return Buffer.concat([encodeVarInt(hsBody.length), hsBody, Buffer.from([0x01, 0x00])]);
}

async function waitForMinecraftSlp(
  host: string,
  port: number,
  timeoutMs = 45_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const ping = buildSlpPingPacket(host, port);

  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const socket = net.createConnection({ host, port });
      let done = false;
      let attemptTimer: ReturnType<typeof setTimeout> | undefined;
      const finish = (result: boolean) => {
        if (done) return;
        done = true;
        if (attemptTimer) clearTimeout(attemptTimer);
        socket.destroy();
        resolve(result);
      };
      attemptTimer = setTimeout(() => finish(false), 2500);
      socket.setTimeout(2000);
      socket.on("connect", () => {
        socket.write(ping);
      });
      socket.on("data", (chunk) => {
        finish(chunk.length > 0);
      });
      socket.on("end", () => finish(false));
      socket.on("close", () => finish(false));
      socket.on("timeout", () => finish(false));
      socket.on("error", () => finish(false));
    });
    if (ok) {
      return true;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

async function notifyVelocityProxy(
  proxy: VelocityProxyConfig,
  path: string,
  payload: Record<string, unknown>,
): Promise<{ ok: boolean; data?: Record<string, unknown> }> {
  if (!proxy.controlUrl || !proxy.internalApiKey) {
    return { ok: false };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    const response = await fetch(`${proxy.controlUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Internal-Api-Key": proxy.internalApiKey,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!response.ok) {
      return { ok: false };
    }
    const data = (await response.json()) as Record<string, unknown>;
    return { ok: true, data };
  } catch {
    return { ok: false };
  }
}

const ALLOWED_TEMPLATES = new Set(["survival_base", "creative_plot", "void_arena"]);
const GUEST_INVITE_TTL_MS = 30 * 60_000;

async function enrichGuestInvites(
  db: DatabasePool,
  rows: GuestInviteRow[],
): Promise<EnrichedGuestInvite[]> {
  if (rows.length === 0) {
    return [];
  }
  const userIds = Array.from(
    new Set(rows.flatMap((r) => [r.host_fpixel_uuid, r.guest_fpixel_uuid])),
  );
  const worldIds = Array.from(new Set(rows.map((r) => r.world_id)));

  const userMap = new Map<string, string>();
  if (userIds.length > 0) {
    const placeholders = userIds.map(() => "?").join(", ");
    const accRes = await db.query<{ fpixel_uuid: string; username: string }>(
      `SELECT fpixel_uuid, username FROM fpixel_accounts WHERE fpixel_uuid IN (${placeholders})`,
      userIds,
    );
    for (const a of extractRows<{ fpixel_uuid: string; username: string }>(accRes)) {
      userMap.set(a.fpixel_uuid, a.username);
    }
  }

  const worldMap = new Map<string, RawCloudWorld>();
  for (const wid of worldIds) {
    const w = await fetchRawWorldById(db, wid);
    if (w) worldMap.set(wid, w);
  }

  return rows.map((r) => {
    const w = worldMap.get(r.world_id);
    return {
      invite_id: r.invite_id,
      world_id: r.world_id,
      world_name: w?.name ?? "Unknown World",
      world_kind: w?.world_kind ?? "singleplayer",
      world_state: w?.state ?? "sleeping",
      host_fpixel_uuid: r.host_fpixel_uuid,
      host_username: userMap.get(r.host_fpixel_uuid) ?? null,
      guest_fpixel_uuid: r.guest_fpixel_uuid,
      guest_username: userMap.get(r.guest_fpixel_uuid) ?? null,
      tunnel_token: r.tunnel_token,
      status: r.status,
      created_at: toIso(r.created_at),
      expires_at: toIso(r.expires_at),
      consumed_at: r.consumed_at ? toIso(r.consumed_at) : null,
    };
  });
}

export function registerCloudWorldsRoutes(
  app: FastifyInstance,
  db: DatabasePool,
  redis: RedisClient,
  authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
  serverEngineUrl = "",
  velocityProxy: VelocityProxyConfig = { controlUrl: "", publicAddress: "" },
): void {
  app.get("/cloud-worlds", { preHandler: authenticate }, async (request, reply) => {
    const fpixelUuid = request.authUser!.fpixel_uuid;
    const query = (request.query ?? {}) as { kind?: string };
    const kindFilter =
      query.kind === "singleplayer" || query.kind === "realm" ? query.kind : null;

    const result = await db.query<CloudWorldRow>(
      `SELECT world_id, owner_fpixel_uuid, name, description, template_id, world_kind, world_seed, state,
              max_players, idle_sleep_seconds, members_json, settings_json, storage_size_bytes,
              connect_host, connect_port, container_id, last_active_at, created_at
         FROM cloud_worlds
        WHERE owner_fpixel_uuid = ?
           OR JSON_CONTAINS(members_json, JSON_OBJECT('fpixel_uuid', ?))
        ORDER BY created_at DESC`,
      [fpixelUuid, fpixelUuid],
    );
    let rawWorlds = extractRows<CloudWorldRow>(result).map(parseRawWorld);
    if (kindFilter) {
      rawWorlds = rawWorlds.filter((w) => w.world_kind === kindFilter);
    }
    const worlds = await enrichWorlds(db, redis, rawWorlds, velocityProxy.publicAddress);
    return reply.status(200).send({ worlds });
  });

  app.post("/cloud-worlds", { preHandler: authenticate }, async (request, reply) => {
    const fpixelUuid = request.authUser!.fpixel_uuid;
    const body = (request.body ?? {}) as {
      name?: unknown;
      description?: unknown;
      template_id?: unknown;
      world_kind?: unknown;
      seed?: unknown;
      max_players?: unknown;
      settings?: unknown;
    };

    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 64) {
      return reply.status(400).send({
        error: "INVALID_WORLD_NAME",
        message: "World name must be between 1 and 64 characters",
      });
    }

    const templateId =
      typeof body.template_id === "string" && ALLOWED_TEMPLATES.has(body.template_id.trim())
        ? body.template_id.trim()
        : "survival_base";
    const worldKind: WorldKind =
      body.world_kind === "realm" ? "realm" : "singleplayer";
    const worldSeed =
      typeof body.seed === "string" && body.seed.trim()
        ? body.seed.trim().slice(0, 128)
        : null;
    const settingsObj = parseSettings(body.settings as WorldSettingsPayload | null | undefined);
    const defaultMaxPlayers = worldKind === "singleplayer" ? 4 : 8;
    const maxPlayers =
      body.max_players !== undefined && Number.isInteger(Number(body.max_players))
        ? Math.min(64, Math.max(1, Number(body.max_players)))
        : defaultMaxPlayers;
    const description =
      typeof body.description === "string" ? body.description.trim() || null : null;

    const worldId = crypto.randomUUID();
    const now = new Date();

    await db.execute(
      `INSERT INTO cloud_worlds
         (world_id, owner_fpixel_uuid, name, description, template_id, world_kind, world_seed, state,
          max_players, idle_sleep_seconds, members_json, settings_json, storage_size_bytes, last_active_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'sleeping', ?, 300, '[]', ?, 0, ?, ?)`,
      [
        worldId,
        fpixelUuid,
        name,
        description,
        templateId,
        worldKind,
        worldSeed,
        maxPlayers,
        settingsObj ? JSON.stringify(settingsObj) : null,
        now,
        now,
      ],
    );

    const created = (await fetchRawWorldById(db, worldId)) ?? {
      world_id: worldId,
      owner_fpixel_uuid: fpixelUuid,
      name,
      description,
      template_id: templateId,
      world_kind: worldKind,
      world_seed: worldSeed,
      state: "sleeping" as const,
      max_players: maxPlayers,
      idle_sleep_seconds: 300,
      members: [],
      settings: settingsObj,
      storage_size_bytes: 0,
      connect_host: null,
      connect_port: null,
      connect_address: null,
      container_id: null,
      last_active_at: now.toISOString(),
      created_at: now.toISOString(),
    };
    const [enriched] = await enrichWorlds(db, redis, [created]);
    return reply.status(201).send({ world: enriched });
  });

  app.get("/cloud-worlds/:worldId/plugins", { preHandler: authenticate }, async (request, reply) => {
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
        message: "You do not have access to this world",
      });
    }

    if (!serverEngineUrl) {
      return reply.status(200).send({ plugins: [] });
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5_000);
      const headers: Record<string, string> = {};
      if (typeof request.headers.authorization === "string") {
        headers.Authorization = request.headers.authorization;
      }
      const response = await fetch(
        `${serverEngineUrl}/worlds/${encodeURIComponent(worldId)}/plugins`,
        {
          method: "GET",
          headers,
          signal: controller.signal,
        },
      );
      clearTimeout(timer);
      if (!response.ok) {
        return reply.status(200).send({ plugins: [] });
      }
      const data = (await response.json()) as { plugins?: unknown[] };
      return reply.status(200).send({ plugins: Array.isArray(data.plugins) ? data.plugins : [] });
    } catch {
      return reply.status(200).send({ plugins: [] });
    }
  });

  app.post(
    "/cloud-worlds/:worldId/guest-invite",
    { preHandler: authenticate },
    async (request, reply) => {
      const { worldId } = request.params as { worldId: string };
      const hostUuid = request.authUser!.fpixel_uuid;

      const world = await fetchRawWorldById(db, worldId);
      if (!world) {
        return reply.status(404).send({
          error: "WORLD_NOT_FOUND",
          message: "Cloud world not found",
        });
      }
      if (world.owner_fpixel_uuid !== hostUuid) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: "Only the world owner can send a guest tunnel invite",
        });
      }

      const body = (request.body ?? {}) as {
        friend_uuid?: unknown;
        identifier?: unknown;
      };
      const identifier =
        typeof body.friend_uuid === "string" && body.friend_uuid.trim()
          ? body.friend_uuid.trim()
          : typeof body.identifier === "string"
            ? body.identifier.trim()
            : "";
      if (!identifier) {
        return reply.status(400).send({
          error: "INVALID_GUEST",
          message: "friend_uuid or identifier is required",
        });
      }

      const targetRes = await db.query<{ fpixel_uuid: string; username: string }>(
        `SELECT fpixel_uuid, username FROM fpixel_accounts WHERE fpixel_uuid = ? OR LOWER(username) = LOWER(?) LIMIT 1`,
        [identifier, identifier],
      );
      const guest = extractRows<{ fpixel_uuid: string; username: string }>(targetRes)[0];
      if (!guest) {
        return reply.status(404).send({
          error: "PLAYER_NOT_FOUND",
          message: "Target player not found",
        });
      }
      if (guest.fpixel_uuid === hostUuid) {
        return reply.status(400).send({
          error: "CANNOT_INVITE_SELF",
          message: "You cannot send a guest invite to yourself",
        });
      }

      const inviteId = crypto.randomUUID();
      const tunnelToken = crypto.randomBytes(24).toString("hex");
      const now = new Date();
      const expiresAt = new Date(now.getTime() + GUEST_INVITE_TTL_MS);

      await db.execute(
        `UPDATE world_guest_invites
            SET status = 'revoked'
          WHERE world_id = ? AND guest_fpixel_uuid = ? AND status = 'pending'`,
        [worldId, guest.fpixel_uuid],
      );

      await db.execute(
        `INSERT INTO world_guest_invites
           (invite_id, world_id, host_fpixel_uuid, guest_fpixel_uuid, tunnel_token, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
        [inviteId, worldId, hostUuid, guest.fpixel_uuid, tunnelToken, now, expiresAt],
      );

      const [invite] = await enrichGuestInvites(db, [
        {
          invite_id: inviteId,
          world_id: worldId,
          host_fpixel_uuid: hostUuid,
          guest_fpixel_uuid: guest.fpixel_uuid,
          tunnel_token: tunnelToken,
          status: "pending",
          created_at: now,
          expires_at: expiresAt,
          consumed_at: null,
        },
      ]);

      return reply.status(201).send({ invite });
    },
  );

  app.get("/guest-invites", { preHandler: authenticate }, async (request, reply) => {
    const myUuid = request.authUser!.fpixel_uuid;
    const now = new Date();
    const result = await db.query<GuestInviteRow>(
      `SELECT invite_id, world_id, host_fpixel_uuid, guest_fpixel_uuid, tunnel_token, status,
              created_at, expires_at, consumed_at
         FROM world_guest_invites
        WHERE (guest_fpixel_uuid = ? OR host_fpixel_uuid = ?)
          AND status = 'pending'
          AND expires_at > ?
        ORDER BY created_at DESC`,
      [myUuid, myUuid, now],
    );
    const rows = extractRows<GuestInviteRow>(result);
    const enriched = await enrichGuestInvites(db, rows);
    return reply.status(200).send({
      incoming: enriched.filter((i) => i.guest_fpixel_uuid === myUuid),
      outgoing: enriched.filter((i) => i.host_fpixel_uuid === myUuid),
    });
  });

  app.post(
    "/guest-invites/:inviteId/join",
    { preHandler: authenticate },
    async (request, reply) => {
      const { inviteId } = request.params as { inviteId: string };
      const guestUuid = request.authUser!.fpixel_uuid;

      const invRes = await db.query<GuestInviteRow>(
        `SELECT invite_id, world_id, host_fpixel_uuid, guest_fpixel_uuid, tunnel_token, status,
                created_at, expires_at, consumed_at
           FROM world_guest_invites
          WHERE invite_id = ?
          LIMIT 1`,
        [inviteId],
      );
      const invite = extractRows<GuestInviteRow>(invRes)[0];
      if (!invite) {
        return reply.status(404).send({
          error: "INVITE_NOT_FOUND",
          message: "Guest invite not found",
        });
      }
      if (invite.guest_fpixel_uuid !== guestUuid) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: "This guest invite is for a different player",
        });
      }
      if (invite.status !== "pending") {
        return reply.status(410).send({
          error: "INVITE_ALREADY_USED",
          message: "This one-time guest invite has already been used or revoked",
        });
      }
      if (new Date(invite.expires_at).getTime() <= Date.now()) {
        return reply.status(410).send({
          error: "INVITE_EXPIRED",
          message: "This guest invite has expired",
        });
      }

      const existing = await fetchRawWorldById(db, invite.world_id);
      if (!existing) {
        return reply.status(404).send({
          error: "WORLD_NOT_FOUND",
          message: "Target world no longer exists",
        });
      }

      const authHeader =
        typeof request.headers.authorization === "string"
          ? request.headers.authorization
          : undefined;
      const engineResult = await notifyServerEngine(
        serverEngineUrl,
        `/worlds/${encodeURIComponent(existing.world_id)}/join`,
        authHeader,
        { guest_tunnel: true },
      );

      if (engineResult.status === 409) {
        return reply.status(409).send({
          error: "HOST_WORLD_OFFLINE",
          message: "Host's local singleplayer world is not running right now.",
        });
      }

      const [consumeHeader] = await db.execute(
        `UPDATE world_guest_invites
            SET status = 'consumed', consumed_at = CURRENT_TIMESTAMP(3)
          WHERE invite_id = ? AND status = 'pending'`,
        [inviteId],
      );
      if (consumeHeader.affectedRows === 0) {
        return reply.status(410).send({
          error: "INVITE_ALREADY_USED",
          message: "This one-time guest invite has already been used or revoked",
        });
      }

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
      const containerName =
        typeof engineResult.data?.container_name === "string"
          ? engineResult.data.container_name
          : `fpixel-world-${existing.world_id}`;
      const connectAddress = formatConnectAddress(connectHost, connectPort);

      await db.execute(
        `UPDATE cloud_worlds
            SET state = 'active',
                connect_host = ?,
                connect_port = ?,
                container_id = ?,
                last_active_at = CURRENT_TIMESTAMP(3)
          WHERE world_id = ?`,
        [connectHost, connectPort, containerId, existing.world_id],
      );

      if (connectHost && connectPort) {
        await redis.set(
          endpointRedisKey(existing.world_id),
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

      let proxyTransferred = false;
      if (velocityProxy.controlUrl) {
        const isLocalTunnel = containerId === "local-tunnel";
        const proxyTargetHost = isLocalTunnel && connectHost ? connectHost : containerName;
        const proxyTargetPort = isLocalTunnel && connectPort ? connectPort : 25565;
        if (!isLocalTunnel && existing.state !== "active") {
          await waitForMinecraftSlp(proxyTargetHost, proxyTargetPort, 60_000);
        }
        const transferRes = await notifyVelocityProxy(velocityProxy, "/internal/players/transfer", {
          fpixel_uuid: guestUuid,
          username: request.authUser!.username,
          world_id: existing.world_id,
          host: proxyTargetHost,
          port: proxyTargetPort,
        });
        proxyTransferred = transferRes.ok && transferRes.data?.transferred === true;
      }

      const refreshed = (await fetchRawWorldById(db, existing.world_id)) ?? {
        ...existing,
        state: "active" as const,
        connect_host: connectHost,
        connect_port: connectPort,
        connect_address: connectAddress,
        container_id: containerId,
        last_active_at: new Date().toISOString(),
      };
      const [updated] = await enrichWorlds(db, redis, [refreshed], velocityProxy.publicAddress);

      return reply.status(200).send({
        world: updated,
        invite_id: inviteId,
        tunnel_consumed: true,
        proxy_address: velocityProxy.publicAddress || null,
        proxy_transferred: proxyTransferred,
      });
    },
  );

  app.post(
    "/guest-invites/:inviteId/revoke",
    { preHandler: authenticate },
    async (request, reply) => {
      const { inviteId } = request.params as { inviteId: string };
      const myUuid = request.authUser!.fpixel_uuid;

      const invRes = await db.query<GuestInviteRow>(
        `SELECT invite_id, world_id, host_fpixel_uuid, guest_fpixel_uuid, tunnel_token, status,
                created_at, expires_at, consumed_at
           FROM world_guest_invites
          WHERE invite_id = ?
          LIMIT 1`,
        [inviteId],
      );
      const invite = extractRows<GuestInviteRow>(invRes)[0];
      if (!invite) {
        return reply.status(404).send({
          error: "INVITE_NOT_FOUND",
          message: "Guest invite not found",
        });
      }
      if (invite.host_fpixel_uuid !== myUuid && invite.guest_fpixel_uuid !== myUuid) {
        return reply.status(403).send({
          error: "FORBIDDEN",
          message: "You cannot revoke this guest invite",
        });
      }

      await db.execute(
        `UPDATE world_guest_invites SET status = 'revoked' WHERE invite_id = ?`,
        [inviteId],
      );
      return reply.status(200).send({
        invite_id: inviteId,
        status: "revoked",
      });
    },
  );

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
    const containerName =
      typeof engineResult.data?.container_name === "string"
        ? engineResult.data.container_name
        : `fpixel-world-${worldId}`;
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

    let proxyTransferred = false;
    if (velocityProxy.controlUrl) {
      const isLocalTunnel = containerId === "local-tunnel";
      const proxyTargetHost = isLocalTunnel && connectHost ? connectHost : containerName;
      const proxyTargetPort = isLocalTunnel && connectPort ? connectPort : 25565;
      if (!isLocalTunnel && existing.state !== "active") {
        await waitForMinecraftSlp(proxyTargetHost, proxyTargetPort, 60_000);
      }
      const transferRes = await notifyVelocityProxy(velocityProxy, "/internal/players/transfer", {
        fpixel_uuid: fpixelUuid,
        username: request.authUser!.username,
        world_id: worldId,
        host: proxyTargetHost,
        port: proxyTargetPort,
      });
      proxyTransferred = transferRes.ok && transferRes.data?.transferred === true;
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
    const [updated] = await enrichWorlds(db, redis, [refreshed], velocityProxy.publicAddress);

    return reply.status(200).send({
      world: updated,
      engine_synced: engineResult.ok,
      proxy_address: velocityProxy.publicAddress || null,
      proxy_transferred: proxyTransferred,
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
    const [updated] = await enrichWorlds(db, redis, [refreshed], velocityProxy.publicAddress);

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
      settings?: unknown;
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

    if (body.settings !== undefined) {
      if (body.settings === null) {
        setClauses.push("settings_json = ?");
        values.push(null);
      } else {
        const incoming = parseSettings(body.settings as WorldSettingsPayload);
        const merged: WorldSettingsPayload = {
          ...(existing.settings ?? {}),
          ...(incoming ?? {}),
        };
        setClauses.push("settings_json = ?");
        values.push(Object.keys(merged).length > 0 ? JSON.stringify(merged) : null);
      }
    }

    if (setClauses.length > 0) {
      await db.execute(
        `UPDATE cloud_worlds SET ${setClauses.join(", ")} WHERE world_id = ?`,
        [...values, worldId],
      );
    }

    const refreshed = (await fetchRawWorldById(db, worldId)) ?? existing;
    const [updated] = await enrichWorlds(db, redis, [refreshed], velocityProxy.publicAddress);

    return reply.status(200).send({ world: updated });
  });
}

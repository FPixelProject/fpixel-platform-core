import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DatabasePool } from "../../db/mariadb.js";

export type MinigameMapStatus = "draft" | "in_review" | "approved" | "rejected";

interface MinigameMapRow {
  map_id: string;
  owner_fpixel_uuid: string;
  name: string;
  gamemode: string;
  min_players: number;
  max_players: number;
  status: MinigameMapStatus;
  markers_json: string | Record<string, number>;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface CleanMinigameMap {
  map_id: string;
  owner_fpixel_uuid: string;
  name: string;
  gamemode: string;
  min_players: number;
  max_players: number;
  status: MinigameMapStatus;
  markers: Record<string, number>;
  created_at: string;
  updated_at: string;
}

function toIso(value: Date | string): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function parseMarkers(raw: string | Record<string, number>): Record<string, number> {
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, number>;
    }
    return {};
  } catch {
    return {};
  }
}

function serializeMap(row: MinigameMapRow): CleanMinigameMap {
  return {
    map_id: row.map_id,
    owner_fpixel_uuid: row.owner_fpixel_uuid,
    name: row.name,
    gamemode: row.gamemode,
    min_players: Number(row.min_players),
    max_players: Number(row.max_players),
    status: row.status,
    markers: parseMarkers(row.markers_json),
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
  };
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

async function fetchMapById(db: DatabasePool, mapId: string): Promise<CleanMinigameMap | null> {
  const result = await db.query<MinigameMapRow>(
    `SELECT map_id, owner_fpixel_uuid, name, gamemode, min_players, max_players,
            status, markers_json, created_at, updated_at
       FROM minigame_maps
      WHERE map_id = ?
      LIMIT 1`,
    [mapId],
  );
  const rows = extractRows<MinigameMapRow>(result);
  return rows[0] ? serializeMap(rows[0]) : null;
}

export function registerMapsRoutes(
  app: FastifyInstance,
  db: DatabasePool,
  authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
): void {
  app.get("/maps", { preHandler: authenticate }, async (request, reply) => {
    const ownerUuid = request.authUser!.fpixel_uuid;
    const query = (request.query ?? {}) as { gamemode?: string };
    const gamemode = typeof query.gamemode === "string" ? query.gamemode.trim() : "";

    if (gamemode) {
      const result = await db.query<MinigameMapRow>(
        `SELECT map_id, owner_fpixel_uuid, name, gamemode, min_players, max_players,
                status, markers_json, created_at, updated_at
           FROM minigame_maps
          WHERE owner_fpixel_uuid = ? AND gamemode = ?
          ORDER BY updated_at DESC`,
        [ownerUuid, gamemode],
      );
      return reply.status(200).send({
        maps: extractRows<MinigameMapRow>(result).map(serializeMap),
      });
    }

    const result = await db.query<MinigameMapRow>(
      `SELECT map_id, owner_fpixel_uuid, name, gamemode, min_players, max_players,
              status, markers_json, created_at, updated_at
         FROM minigame_maps
        WHERE owner_fpixel_uuid = ?
        ORDER BY updated_at DESC`,
      [ownerUuid],
    );
    return reply.status(200).send({
      maps: extractRows<MinigameMapRow>(result).map(serializeMap),
    });
  });

  app.post("/maps", { preHandler: authenticate }, async (request, reply) => {
    const ownerUuid = request.authUser!.fpixel_uuid;
    const body = (request.body ?? {}) as {
      name?: unknown;
      gamemode?: unknown;
      min_players?: unknown;
      max_players?: unknown;
      markers?: unknown;
    };

    const name = typeof body.name === "string" ? body.name.trim() : "";
    const gamemode = typeof body.gamemode === "string" ? body.gamemode.trim() : "";
    const minPlayers = Number(body.min_players ?? 2);
    const maxPlayers = Number(body.max_players ?? 8);
    const markers =
      body.markers && typeof body.markers === "object" && !Array.isArray(body.markers)
        ? (body.markers as Record<string, number>)
        : {};

    if (!name || name.length > 64) {
      return reply.status(400).send({
        error: "INVALID_MAP_NAME",
        message: "Map name must be between 1 and 64 characters",
      });
    }
    if (!gamemode || gamemode.length > 32) {
      return reply.status(400).send({
        error: "INVALID_GAMEMODE",
        message: "Gamemode is required and must be at most 32 characters",
      });
    }
    if (
      !Number.isInteger(minPlayers) ||
      !Number.isInteger(maxPlayers) ||
      minPlayers < 1 ||
      maxPlayers > 64 ||
      maxPlayers < minPlayers
    ) {
      return reply.status(400).send({
        error: "INVALID_PLAYER_RANGE",
        message: "Player range must be integers between 1 and 64 with max >= min",
      });
    }

    const mapId = crypto.randomUUID();
    const now = new Date();
    const markersJson = JSON.stringify(markers);

    await db.execute(
      `INSERT INTO minigame_maps (map_id, owner_fpixel_uuid, name, gamemode, min_players, max_players, status, markers_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`,
      [mapId, ownerUuid, name, gamemode, minPlayers, maxPlayers, markersJson, now, now],
    );

    const created = (await fetchMapById(db, mapId)) ?? {
      map_id: mapId,
      owner_fpixel_uuid: ownerUuid,
      name,
      gamemode,
      min_players: minPlayers,
      max_players: maxPlayers,
      status: "draft" as const,
      markers,
      created_at: now.toISOString(),
      updated_at: now.toISOString(),
    };

    return reply.status(201).send({ map: created });
  });

  app.post("/maps/:mapId/start", { preHandler: authenticate }, async (request, reply) => {
    const { mapId } = request.params as { mapId: string };
    const ownerUuid = request.authUser!.fpixel_uuid;

    const existing = await fetchMapById(db, mapId);
    if (!existing) {
      return reply.status(404).send({
        error: "MAP_NOT_FOUND",
        message: "Map not found",
      });
    }
    if (existing.owner_fpixel_uuid !== ownerUuid) {
      return reply.status(403).send({
        error: "FORBIDDEN",
        message: "You do not own this map",
      });
    }

    return reply.status(200).send({
      map: existing,
      session_status: "ready",
    });
  });

  app.post("/maps/:mapId/submit-review", { preHandler: authenticate }, async (request, reply) => {
    const { mapId } = request.params as { mapId: string };
    const ownerUuid = request.authUser!.fpixel_uuid;

    const existing = await fetchMapById(db, mapId);
    if (!existing) {
      return reply.status(404).send({
        error: "MAP_NOT_FOUND",
        message: "Map not found",
      });
    }
    if (existing.owner_fpixel_uuid !== ownerUuid) {
      return reply.status(403).send({
        error: "FORBIDDEN",
        message: "You do not own this map",
      });
    }

    await db.execute(
      `UPDATE minigame_maps
          SET status = 'in_review', updated_at = CURRENT_TIMESTAMP(3)
        WHERE map_id = ?`,
      [mapId],
    );

    const updated = (await fetchMapById(db, mapId)) ?? {
      ...existing,
      status: "in_review" as const,
      updated_at: new Date().toISOString(),
    };

    return reply.status(200).send({ map: updated });
  });
}

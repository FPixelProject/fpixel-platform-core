import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { DatabasePool } from "../../db/mariadb.js";
import type { MapPackagePublisher } from "./map-publisher.js";

export type MinigameMapStatus = "draft" | "in_review" | "approved" | "rejected";
export type MinigameMapStage = "building" | "submitted" | "live";
export type MinigameMapSecondaryStatus = "in_review" | "rejected" | null;

interface MinigameMapRow {
  map_id: string;
  owner_fpixel_uuid: string;
  build_world_id: string | null;
  name: string;
  gamemode: string;
  min_players: number;
  max_players: number;
  status: MinigameMapStatus;
  stage: MinigameMapStage;
  live_version: number;
  live_package_sha256: string | null;
  live_package_path: string | null;
  secondary_map_id: string | null;
  secondary_status: MinigameMapSecondaryStatus;
  secondary_package_sha256: string | null;
  secondary_package_path: string | null;
  markers_json: string | Record<string, number>;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface CleanMinigameMap {
  map_id: string;
  owner_fpixel_uuid: string;
  build_world_id: string | null;
  name: string;
  gamemode: string;
  min_players: number;
  max_players: number;
  status: MinigameMapStatus;
  stage: MinigameMapStage;
  live_version: number;
  live_package_sha256: string | null;
  live_package_path: string | null;
  secondary_map_id: string | null;
  secondary_status: MinigameMapSecondaryStatus;
  secondary_package_sha256: string | null;
  secondary_package_path: string | null;
  markers: Record<string, number>;
  created_at: string;
  updated_at: string;
}

const SELECT_MAP_COLUMNS = `
  map_id, owner_fpixel_uuid, build_world_id, name, gamemode,
  min_players, max_players, status, stage, live_version,
  live_package_sha256, live_package_path,
  secondary_map_id, secondary_status, secondary_package_sha256, secondary_package_path,
  markers_json, created_at, updated_at
`;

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
    build_world_id: row.build_world_id ?? null,
    name: row.name,
    gamemode: row.gamemode,
    min_players: Number(row.min_players),
    max_players: Number(row.max_players),
    status: row.status,
    stage: row.stage ?? (row.status === "approved" ? "live" : row.status === "in_review" ? "submitted" : "building"),
    live_version: Number(row.live_version ?? 0),
    live_package_sha256: row.live_package_sha256 ?? null,
    live_package_path: row.live_package_path ?? null,
    secondary_map_id: row.secondary_map_id ?? null,
    secondary_status: row.secondary_status ?? null,
    secondary_package_sha256: row.secondary_package_sha256 ?? null,
    secondary_package_path: row.secondary_package_path ?? null,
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
    `SELECT ${SELECT_MAP_COLUMNS} FROM minigame_maps WHERE map_id = ? LIMIT 1`,
    [mapId],
  );
  const rows = extractRows<MinigameMapRow>(result);
  return rows[0] ? serializeMap(rows[0]) : null;
}

async function createSingleplayerBuildWorld(
  db: DatabasePool,
  ownerUuid: string,
  mapName: string,
): Promise<string> {
  const buildWorldId = crypto.randomUUID();
  const now = new Date();
  const worldName = `[Map] ${mapName}`.slice(0, 64);
  const settingsJson = JSON.stringify({
    gamemode: "Creative",
    difficulty: "Peaceful",
    pvp: false,
    keep_inventory: true,
    mob_griefing: false,
    daylight_cycle: false,
  });

  await db.execute(
    `INSERT INTO cloud_worlds
       (world_id, owner_fpixel_uuid, name, description, template_id, world_kind, world_seed, state, max_players, idle_sleep_seconds, members_json, settings_json, storage_size_bytes, last_active_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'sleeping', ?, 300, '[]', ?, 0, ?, ?)`,
    [
      buildWorldId,
      ownerUuid,
      worldName,
      `Map Maker build world for ${mapName}`.slice(0, 256),
      "void_arena",
      "singleplayer",
      null,
      4,
      settingsJson,
      now,
      now,
    ],
  );

  return buildWorldId;
}

export function registerMapsRoutes(
  app: FastifyInstance,
  db: DatabasePool,
  authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
  internalApiKeyGuard?: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
  publisher?: MapPackagePublisher,
): void {
  app.get("/maps", { preHandler: authenticate }, async (request, reply) => {
    const ownerUuid = request.authUser!.fpixel_uuid;
    const query = (request.query ?? {}) as { gamemode?: string };
    const gamemode = typeof query.gamemode === "string" ? query.gamemode.trim() : "";

    if (gamemode) {
      const result = await db.query<MinigameMapRow>(
        `SELECT ${SELECT_MAP_COLUMNS} FROM minigame_maps WHERE owner_fpixel_uuid = ? AND gamemode = ? ORDER BY updated_at DESC`,
        [ownerUuid, gamemode],
      );
      return reply.status(200).send({
        maps: extractRows<MinigameMapRow>(result).map(serializeMap),
      });
    }

    const result = await db.query<MinigameMapRow>(
      `SELECT ${SELECT_MAP_COLUMNS} FROM minigame_maps WHERE owner_fpixel_uuid = ? ORDER BY updated_at DESC`,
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
    const buildWorldId = await createSingleplayerBuildWorld(db, ownerUuid, name);
    const now = new Date();
    const markersJson = JSON.stringify(markers);

    await db.execute(
      `INSERT INTO minigame_maps (map_id, owner_fpixel_uuid, build_world_id, name, gamemode, min_players, max_players, status, stage, live_version, markers_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', 'building', 0, ?, ?, ?)`,
      [mapId, ownerUuid, buildWorldId, name, gamemode, minPlayers, maxPlayers, markersJson, now, now],
    );

    const created = (await fetchMapById(db, mapId)) ?? {
      map_id: mapId,
      owner_fpixel_uuid: ownerUuid,
      build_world_id: buildWorldId,
      name,
      gamemode,
      min_players: minPlayers,
      max_players: maxPlayers,
      status: "draft" as const,
      stage: "building" as const,
      live_version: 0,
      live_package_sha256: null,
      live_package_path: null,
      secondary_map_id: null,
      secondary_status: null,
      secondary_package_sha256: null,
      secondary_package_path: null,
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

    let buildWorldId = existing.build_world_id;
    let map = existing;
    if (!buildWorldId) {
      buildWorldId = await createSingleplayerBuildWorld(db, ownerUuid, existing.name);
      publisher?.copySeedWorldIfNeeded(mapId, buildWorldId);
      await db.execute(
        `UPDATE minigame_maps SET build_world_id = ?, updated_at = CURRENT_TIMESTAMP(3) WHERE map_id = ?`,
        [buildWorldId, mapId],
      );
      map = (await fetchMapById(db, mapId)) ?? { ...existing, build_world_id: buildWorldId };
    }

    return reply.status(200).send({
      map,
      build_world_id: buildWorldId,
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

    // Live map update flow -> assign temporary secondary_map_id while keeping live map active
    if (existing.stage === "live") {
      if (existing.secondary_status === "in_review" && existing.secondary_map_id) {
        return reply.status(409).send({
          error: "UPDATE_ALREADY_IN_REVIEW",
          message: "An update for this map is already waiting for review",
        });
      }

      const secondaryMapId = crypto.randomUUID();
      const publish = publisher
        ? await publisher.packageAndSubmit({
            mapId,
            revisionId: secondaryMapId,
            name: existing.name,
            gamemode: existing.gamemode,
            ownerFpixelUuid: existing.owner_fpixel_uuid,
            buildWorldId: existing.build_world_id,
            markers: existing.markers,
          })
        : null;

      await db.execute(
        `UPDATE minigame_maps
            SET secondary_map_id = ?,
                secondary_status = 'in_review',
                secondary_package_sha256 = ?,
                secondary_package_path = ?,
                updated_at = CURRENT_TIMESTAMP(3)
          WHERE map_id = ?`,
        [secondaryMapId, publish?.sha256 ?? null, publish?.packagePath ?? null, mapId],
      );

      const updated = (await fetchMapById(db, mapId)) ?? {
        ...existing,
        secondary_map_id: secondaryMapId,
        secondary_status: "in_review" as const,
        secondary_package_sha256: publish?.sha256 ?? null,
        secondary_package_path: publish?.packagePath ?? null,
        updated_at: new Date().toISOString(),
      };

      return reply.status(200).send({ map: updated, publish });
    }

    // Initial submission flow (building/rejected -> submitted)
    const publish = publisher
      ? await publisher.packageAndSubmit({
          mapId,
          revisionId: null,
          name: existing.name,
          gamemode: existing.gamemode,
          ownerFpixelUuid: existing.owner_fpixel_uuid,
          buildWorldId: existing.build_world_id,
          markers: existing.markers,
        })
      : null;

    await db.execute(
      `UPDATE minigame_maps
          SET status = 'in_review',
              stage = 'submitted',
              secondary_map_id = NULL,
              secondary_status = NULL,
              secondary_package_sha256 = ?,
              secondary_package_path = ?,
              updated_at = CURRENT_TIMESTAMP(3)
        WHERE map_id = ?`,
      [publish?.sha256 ?? null, publish?.packagePath ?? null, mapId],
    );

    const updated = (await fetchMapById(db, mapId)) ?? {
      ...existing,
      status: "in_review" as const,
      stage: "submitted" as const,
      secondary_map_id: null,
      secondary_status: null,
      secondary_package_sha256: publish?.sha256 ?? null,
      secondary_package_path: publish?.packagePath ?? null,
      updated_at: new Date().toISOString(),
    };

    return reply.status(200).send({ map: updated, publish });
  });

  if (internalApiKeyGuard) {
    app.post(
      "/internal/maps/:mapId/approve",
      { preHandler: internalApiKeyGuard },
      async (request, reply) => {
        const { mapId } = request.params as { mapId: string };
        const existing = await fetchMapById(db, mapId);
        if (!existing) {
          return reply.status(404).send({
            error: "MAP_NOT_FOUND",
            message: "Map not found",
          });
        }

        const isPendingInitial = existing.stage === "submitted";
        const isPendingUpdate = existing.stage === "live" && Boolean(existing.secondary_map_id);
        if (!isPendingInitial && !isPendingUpdate) {
          return reply.status(409).send({
            error: "MAP_NOT_PENDING_REVIEW",
            message: "Map has no pending submission or update to approve",
          });
        }

        const promotedFromSecondaryId = existing.secondary_map_id;
        const newVersion = existing.live_version + 1;

        const publish = publisher
          ? await publisher.promoteToLive({
              mapId,
              secondaryMapId: promotedFromSecondaryId,
              newVersion,
              name: existing.name,
              gamemode: existing.gamemode,
              ownerFpixelUuid: existing.owner_fpixel_uuid,
            })
          : null;

        const nextLiveSha = publish?.sha256 ?? existing.secondary_package_sha256 ?? existing.live_package_sha256;
        const nextLivePath =
          publish?.livePackagePath ?? `maps/${mapId}/live/package.tar.gz`;

        await db.execute(
          `UPDATE minigame_maps
              SET status = 'approved',
                  stage = 'live',
                  live_version = ?,
                  live_package_sha256 = ?,
                  live_package_path = ?,
                  secondary_map_id = NULL,
                  secondary_status = NULL,
                  secondary_package_sha256 = NULL,
                  secondary_package_path = NULL,
                  updated_at = CURRENT_TIMESTAMP(3)
            WHERE map_id = ?`,
          [newVersion, nextLiveSha, nextLivePath, mapId],
        );

        const updated = (await fetchMapById(db, mapId)) ?? {
          ...existing,
          status: "approved" as const,
          stage: "live" as const,
          live_version: newVersion,
          live_package_sha256: nextLiveSha,
          live_package_path: nextLivePath,
          secondary_map_id: null,
          secondary_status: null,
          secondary_package_sha256: null,
          secondary_package_path: null,
          updated_at: new Date().toISOString(),
        };

        return reply.status(200).send({
          map: updated,
          promoted_from_secondary_id: promotedFromSecondaryId,
          publish,
        });
      },
    );

    app.post(
      "/internal/maps/:mapId/reject",
      { preHandler: internalApiKeyGuard },
      async (request, reply) => {
        const { mapId } = request.params as { mapId: string };
        const existing = await fetchMapById(db, mapId);
        if (!existing) {
          return reply.status(404).send({
            error: "MAP_NOT_FOUND",
            message: "Map not found",
          });
        }

        const isPendingInitial = existing.stage === "submitted";
        const isPendingUpdate = existing.stage === "live" && Boolean(existing.secondary_map_id);
        if (!isPendingInitial && !isPendingUpdate) {
          return reply.status(409).send({
            error: "MAP_NOT_PENDING_REVIEW",
            message: "Map has no pending submission or update to reject",
          });
        }

        await publisher?.discardSubmission({
          mapId,
          secondaryMapId: existing.secondary_map_id,
        });

        if (isPendingUpdate) {
          await db.execute(
            `UPDATE minigame_maps
                SET secondary_map_id = NULL,
                    secondary_status = 'rejected',
                    secondary_package_sha256 = NULL,
                    secondary_package_path = NULL,
                    updated_at = CURRENT_TIMESTAMP(3)
              WHERE map_id = ?`,
            [mapId],
          );
        } else {
          await db.execute(
            `UPDATE minigame_maps
                SET status = 'rejected',
                    stage = 'building',
                    secondary_map_id = NULL,
                    secondary_status = NULL,
                    secondary_package_sha256 = NULL,
                    secondary_package_path = NULL,
                    updated_at = CURRENT_TIMESTAMP(3)
              WHERE map_id = ?`,
            [mapId],
          );
        }

        const updated = (await fetchMapById(db, mapId))!;
        return reply.status(200).send({ map: updated });
      },
    );
  }
}

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { RedisClient } from "../../db/redis.js";

export type PresenceStatus = "offline" | "online" | "in_game";
export type PresenceActivityKind = "launcher" | "singleplayer" | "realm" | "minigame";

export interface PlayerPresence {
  online: boolean;
  status: PresenceStatus;
  activity_kind: PresenceActivityKind | null;
  activity_label: string | null;
  world_id: string | null;
  updated_at: string | null;
}

export interface PresenceUpdateInput {
  status?: PresenceStatus;
  activity_kind?: PresenceActivityKind | null;
  activity_label?: string | null;
  world_id?: string | null;
}

const PRESENCE_KEY_PREFIX = "fpixel:presence:";
const PRESENCE_TTL_SECONDS = 180;

export function offlinePresence(): PlayerPresence {
  return {
    online: false,
    status: "offline",
    activity_kind: null,
    activity_label: null,
    world_id: null,
    updated_at: null,
  };
}

/**
 * Turns raw activity labels or internal map/instance codes (e.g. "bw-map-19494993")
 * into clean player-facing labels (e.g. "Bedwars").
 */
export function sanitizeActivityLabel(
  kind: PresenceActivityKind | null | undefined,
  rawLabel: string | null | undefined,
): string | null {
  const trimmed = (rawLabel ?? "").trim();
  const lower = trimmed.toLowerCase();

  if (kind === "launcher" || (!kind && !trimmed)) {
    return "In Launcher";
  }

  // Always map known minigame prefixes/codes cleanly
  if (lower.startsWith("bw-") || lower.startsWith("bw_") || lower.includes("bedwars")) {
    return "Bedwars";
  }
  if (lower.startsWith("tnt-") || lower.startsWith("tnt_") || lower.includes("tntrun") || lower.includes("tnt run")) {
    return "TNTRun";
  }
  if (lower.startsWith("sumo-") || lower.startsWith("sumo_") || lower === "sumo" || lower.includes("sumo")) {
    return "Sumo";
  }
  if (lower.startsWith("mm-") || lower.startsWith("mm_") || lower.includes("murder")) {
    return "MurderMystery";
  }
  if (lower.startsWith("ph-") || lower.startsWith("ph_") || lower.includes("prophunt") || lower.includes("prop hunt")) {
    return "PropHunt";
  }

  if (!trimmed) {
    if (kind === "minigame") return "Minigame";
    if (kind === "realm") return "Realm";
    if (kind === "singleplayer") return "Singleplayer";
    return "In Launcher";
  }

  // Avoid exposing raw internal "<prefix>-map-<id>" or UUID-like codes for minigames
  if (kind === "minigame" && (/\d{4,}/.test(trimmed) || trimmed.includes("-map-"))) {
    return "Minigame";
  }

  return trimmed.slice(0, 64);
}

export class PresenceStore {
  private readonly memoryFallback = new Map<string, { data: PlayerPresence; expiresAt: number }>();

  constructor(private readonly redis?: RedisClient) {}

  async setPresence(fpixelUuid: string, input: PresenceUpdateInput): Promise<PlayerPresence> {
    const now = new Date().toISOString();
    const rawKind = input.activity_kind ?? (input.status === "in_game" ? "realm" : "launcher");
    const allowedKinds: PresenceActivityKind[] = ["launcher", "singleplayer", "realm", "minigame"];
    const activityKind: PresenceActivityKind = allowedKinds.includes(rawKind) ? rawKind : "launcher";

    const status: PresenceStatus =
      input.status === "offline"
        ? "offline"
        : activityKind === "launcher" && input.status !== "in_game"
          ? "online"
          : "in_game";

    if (status === "offline") {
      await this.clearPresence(fpixelUuid);
      return offlinePresence();
    }

    const presence: PlayerPresence = {
      online: true,
      status,
      activity_kind: activityKind,
      activity_label: sanitizeActivityLabel(activityKind, input.activity_label),
      world_id: status === "in_game" ? (input.world_id?.trim() || null) : null,
      updated_at: now,
    };

    const key = `${PRESENCE_KEY_PREFIX}${fpixelUuid}`;
    if (this.redis) {
      await this.redis.set(key, JSON.stringify(presence), "EX", PRESENCE_TTL_SECONDS);
    } else {
      this.memoryFallback.set(key, {
        data: presence,
        expiresAt: Date.now() + PRESENCE_TTL_SECONDS * 1000,
      });
    }
    return presence;
  }

  async clearPresence(fpixelUuid: string): Promise<void> {
    const key = `${PRESENCE_KEY_PREFIX}${fpixelUuid}`;
    if (this.redis) {
      await this.redis.del(key);
    } else {
      this.memoryFallback.delete(key);
    }
  }

  async getPresence(fpixelUuid: string): Promise<PlayerPresence> {
    const map = await this.getPresenceMany([fpixelUuid]);
    return map.get(fpixelUuid) ?? offlinePresence();
  }

  async getPresenceMany(uuids: string[]): Promise<Map<string, PlayerPresence>> {
    const unique = Array.from(new Set(uuids.filter(Boolean)));
    const out = new Map<string, PlayerPresence>();
    await Promise.all(
      unique.map(async (uuid) => {
        const key = `${PRESENCE_KEY_PREFIX}${uuid}`;
        if (this.redis) {
          const raw = await this.redis.get(key);
          if (!raw) {
            out.set(uuid, offlinePresence());
            return;
          }
          try {
            out.set(uuid, JSON.parse(raw) as PlayerPresence);
          } catch {
            out.set(uuid, offlinePresence());
          }
        } else {
          const entry = this.memoryFallback.get(key);
          if (!entry || entry.expiresAt <= Date.now()) {
            this.memoryFallback.delete(key);
            out.set(uuid, offlinePresence());
          } else {
            out.set(uuid, entry.data);
          }
        }
      }),
    );
    return out;
  }
}

export function registerPresenceRoutes(
  app: FastifyInstance,
  presenceStore: PresenceStore,
  authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
): void {
  app.post("/me/presence", { preHandler: [authenticate] }, async (request, reply) => {
    const userUuid = request.authUser!.fpixel_uuid;
    const body = (request.body ?? {}) as PresenceUpdateInput;
    const presence = await presenceStore.setPresence(userUuid, body);
    return reply.status(200).send({ presence });
  });

  app.delete("/me/presence", { preHandler: [authenticate] }, async (request, reply) => {
    const userUuid = request.authUser!.fpixel_uuid;
    await presenceStore.clearPresence(userUuid);
    return reply.status(200).send({ ok: true });
  });
}

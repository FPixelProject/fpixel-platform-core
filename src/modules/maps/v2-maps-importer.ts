import crypto from "node:crypto";
import type { DatabasePool } from "../../db/mariadb.js";
import type { MinigameMapStatus } from "./maps.routes.js";

const V2_MAP_NAMESPACE_HEX = "6ba7b8109dad11d180b400c04fd430c8"; // DNS namespace UUID

const SYSTEM_CREATOR_NAMES = new Set([
  "fpixel",
  "fpixel2",
  "fpixel3",
  "system",
  "server",
  "console",
  "default",
  "builtin",
  "generated",
  "unknown",
]);

const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

export interface V2CustomMapEntry {
  id: string;
  name: string;
  gameType: string;
  creatorUuid?: string | null;
  creatorName?: string | null;
  teamCount?: number | null;
  status?: string | null;
  worldName?: string | null;
  createdAt?: number | string | null;
  updatedAt?: number | string | null;
  teamSpawns?: unknown[] | null;
  teamBeds?: unknown[] | null;
  teamGenerators?: unknown[] | null;
  midChests?: unknown[] | null;
  islandChests?: unknown[] | null;
  midGenerators?: unknown[] | null;
  parkourCheckpoints?: unknown[] | null;
  spectatorSpawn?: string | null;
  waitingLobby?: string | null;
}

export interface AccountLookupRow {
  fpixel_uuid: string;
  username: string;
}

export interface LinkedClientLookupRow {
  fpixel_uuid: string;
  client_type: string;
  legacy_uuid: string;
  external_username?: string | null;
}

export interface ImportedMapResult {
  legacyId: string;
  mapId: string;
  name: string;
  gamemode: string;
  ownerFpixelUuid: string;
  ownerUsername: string;
  status: MinigameMapStatus;
  worldName: string;
}

export interface SkippedMapResult {
  legacyId: string;
  name: string;
  creatorName: string | null;
  worldName: string | null;
  reason: string;
}

export interface V2MapImportSummary {
  dryRun: boolean;
  total: number;
  imported: ImportedMapResult[];
  skipped: SkippedMapResult[];
}

export function deterministicMapUuid(legacyId: string): string {
  const namespaceBytes = Buffer.from(V2_MAP_NAMESPACE_HEX, "hex");
  const nameBytes = Buffer.from(`fpixel-v2-map:${legacyId.trim().toLowerCase()}`, "utf8");
  const hash = crypto.createHash("sha1").update(namespaceBytes).update(nameBytes).digest();

  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50; // UUID version 5
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant

  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function floodgateUuidToXuid(uuid: string): string | null {
  const match = uuid.trim().toLowerCase().match(/^00000000-0000-0000-([0-9a-f]{4})-([0-9a-f]{12})$/);
  if (!match) {
    return null;
  }
  const hex = `${match[1]}${match[2]}`;
  try {
    return BigInt(`0x${hex}`).toString(10);
  } catch {
    return null;
  }
}

export function isSystemGeneratedMap(entry: V2CustomMapEntry): string | null {
  const rawCreatorName = entry.creatorName?.trim() ?? "";
  if (!rawCreatorName) {
    return "MISSING_CREATOR_NAME";
  }
  const normalizedCreator = rawCreatorName.replace(/^\.+/, "").toLowerCase();
  if (!normalizedCreator || SYSTEM_CREATOR_NAMES.has(normalizedCreator)) {
    return "SYSTEM_GENERATED_CREATOR";
  }

  const rawCreatorUuid = entry.creatorUuid?.trim().toLowerCase() ?? "";
  if (!rawCreatorUuid || rawCreatorUuid === ZERO_UUID) {
    return "SYSTEM_GENERATED_UUID";
  }

  const worldName = entry.worldName?.trim() ?? "";
  if (!worldName.startsWith("map_build_")) {
    return "NON_BUILD_WORLD";
  }

  return null;
}

export function normalizeGamemode(raw: string): string {
  const normalized = raw.trim().toUpperCase();
  switch (normalized) {
    case "SKYWARS":
      return "Skywars";
    case "MURDER_MYSTERY":
    case "MURDERMYSTERY":
      return "MurderMystery";
    case "TNTRUN":
    case "TNT_RUN":
      return "TNTRun";
    case "BEDWARS":
    case "BED_WARS":
      return "Bedwars";
    case "SUMO":
      return "Sumo";
    case "PROPHUNT":
    case "PROP_HUNT":
      return "PropHunt";
    default:
      return raw.trim().slice(0, 32) || "Custom";
  }
}

export function normalizeStatus(raw?: string | null): MinigameMapStatus {
  const normalized = (raw ?? "").trim().toUpperCase();
  if (normalized === "APPROVED") {
    return "approved";
  }
  if (normalized === "PENDING_REVIEW" || normalized === "IN_REVIEW") {
    return "in_review";
  }
  if (normalized === "REJECTED") {
    return "rejected";
  }
  return "draft";
}

export function extractMarkerCounts(entry: V2CustomMapEntry): Record<string, number> {
  const counts: Record<string, number> = {};
  const listFields: Array<[string, unknown[] | null | undefined]> = [
    ["team_spawns", entry.teamSpawns],
    ["team_beds", entry.teamBeds],
    ["team_generators", entry.teamGenerators],
    ["mid_chests", entry.midChests],
    ["island_chests", entry.islandChests],
    ["mid_generators", entry.midGenerators],
    ["parkour_checkpoints", entry.parkourCheckpoints],
  ];

  for (const [key, list] of listFields) {
    if (Array.isArray(list) && list.length > 0) {
      counts[key] = list.length;
    }
  }
  if (typeof entry.spectatorSpawn === "string" && entry.spectatorSpawn.trim()) {
    counts.spectator_spawn = 1;
  }
  if (typeof entry.waitingLobby === "string" && entry.waitingLobby.trim()) {
    counts.waiting_lobby = 1;
  }
  return counts;
}

export function resolveOwnerAccount(
  entry: V2CustomMapEntry,
  accounts: AccountLookupRow[],
  linkedClients: LinkedClientLookupRow[],
): AccountLookupRow | null {
  const accountsByUuid = new Map<string, AccountLookupRow>();
  const accountsByLowerName = new Map<string, AccountLookupRow>();
  for (const acc of accounts) {
    accountsByUuid.set(acc.fpixel_uuid.toLowerCase(), acc);
    accountsByLowerName.set(acc.username.replace(/^\.+/, "").toLowerCase(), acc);
  }

  const creatorUuid = entry.creatorUuid?.trim().toLowerCase() ?? "";

  // 1. Direct match on fpixel_accounts.fpixel_uuid
  if (creatorUuid) {
    const direct = accountsByUuid.get(creatorUuid);
    if (direct) {
      return direct;
    }

    // 2. Exact match on linked_clients.legacy_uuid
    const linkedExact = linkedClients.find(
      (lc) => lc.legacy_uuid.trim().toLowerCase() === creatorUuid,
    );
    if (linkedExact) {
      const account = accountsByUuid.get(linkedExact.fpixel_uuid.toLowerCase());
      if (account) {
        return account;
      }
    }

    // 3. Floodgate UUID -> XUID match on linked_clients.legacy_uuid
    const xuid = floodgateUuidToXuid(creatorUuid);
    if (xuid) {
      const linkedXuid = linkedClients.find(
        (lc) => lc.legacy_uuid.trim() === xuid,
      );
      if (linkedXuid) {
        const account = accountsByUuid.get(linkedXuid.fpixel_uuid.toLowerCase());
        if (account) {
          return account;
        }
      }
    }
  }

  // 4. Case-insensitive username fallback (stripping leading Bedrock dot prefix)
  const cleanName = (entry.creatorName ?? "").trim().replace(/^\.+/, "").toLowerCase();
  if (cleanName) {
    const byName = accountsByLowerName.get(cleanName);
    if (byName) {
      return byName;
    }
    const linkedByName = linkedClients.find(
      (lc) => (lc.external_username ?? "").trim().replace(/^\.+/, "").toLowerCase() === cleanName,
    );
    if (linkedByName) {
      const account = accountsByUuid.get(linkedByName.fpixel_uuid.toLowerCase());
      if (account) {
        return account;
      }
    }
  }

  return null;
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

function toValidDate(raw: number | string | null | undefined, fallback: Date): Date {
  if (raw === null || raw === undefined) {
    return fallback;
  }
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? fallback : d;
}

export async function importV2CustomMaps(
  db: DatabasePool,
  input: Record<string, V2CustomMapEntry> | V2CustomMapEntry[],
  options: { dryRun?: boolean } = {},
): Promise<V2MapImportSummary> {
  const dryRun = Boolean(options.dryRun);
  const entries = Array.isArray(input) ? input : Object.values(input);

  const accountsResult = await db.query<AccountLookupRow>(
    "SELECT fpixel_uuid, username FROM fpixel_accounts",
  );
  const linkedResult = await db.query<LinkedClientLookupRow>(
    "SELECT fpixel_uuid, client_type, legacy_uuid, external_username FROM linked_clients",
  );

  const accounts = extractRows<AccountLookupRow>(accountsResult);
  const linkedClients = extractRows<LinkedClientLookupRow>(linkedResult);

  const imported: ImportedMapResult[] = [];
  const skipped: SkippedMapResult[] = [];

  for (const entry of entries) {
    const legacyId = (entry.id ?? "").trim();
    const name = (entry.name ?? "").trim();
    const worldName = entry.worldName?.trim() ?? null;
    const creatorName = entry.creatorName?.trim() ?? null;

    if (!legacyId || !name) {
      skipped.push({
        legacyId: legacyId || "(missing)",
        name: name || "(missing)",
        creatorName,
        worldName,
        reason: "INVALID_ENTRY",
      });
      continue;
    }

    const systemReason = isSystemGeneratedMap(entry);
    if (systemReason) {
      skipped.push({ legacyId, name, creatorName, worldName, reason: systemReason });
      continue;
    }

    const owner = resolveOwnerAccount(entry, accounts, linkedClients);
    if (!owner) {
      skipped.push({ legacyId, name, creatorName, worldName, reason: "OWNER_NOT_FOUND" });
      continue;
    }

    const mapId = deterministicMapUuid(legacyId);
    const gamemode = normalizeGamemode(entry.gameType ?? "Custom");
    const status = normalizeStatus(entry.status);
    const maxPlayers = Math.min(64, Math.max(2, Number(entry.teamCount) || 8));
    const markersJson = JSON.stringify(extractMarkerCounts(entry));
    const now = new Date();
    const createdAt = toValidDate(entry.createdAt, now);
    const updatedAt = toValidDate(entry.updatedAt, createdAt);

    if (!dryRun) {
      await db.execute(
        `INSERT INTO minigame_maps
           (map_id, owner_fpixel_uuid, name, gamemode, min_players, max_players, status, markers_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, 2, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           owner_fpixel_uuid = VALUES(owner_fpixel_uuid),
           name = VALUES(name),
           gamemode = VALUES(gamemode),
           max_players = VALUES(max_players),
           status = VALUES(status),
           markers_json = VALUES(markers_json),
           updated_at = VALUES(updated_at)`,
        [
          mapId,
          owner.fpixel_uuid,
          name.slice(0, 64),
          gamemode,
          maxPlayers,
          status,
          markersJson,
          createdAt,
          updatedAt,
        ],
      );
    }

    imported.push({
      legacyId,
      mapId,
      name: name.slice(0, 64),
      gamemode,
      ownerFpixelUuid: owner.fpixel_uuid,
      ownerUsername: owner.username,
      status,
      worldName: worldName!,
    });
  }

  return {
    dryRun,
    total: entries.length,
    imported,
    skipped,
  };
}

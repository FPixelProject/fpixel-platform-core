import type { ResultSetHeader } from "mysql2/promise";
import { DEFAULT_CORS_ORIGINS, type AppConfig } from "../config/env.js";
import type { DatabaseConnection, DatabasePool } from "../db/mariadb.js";
import type { RedisClient } from "../db/redis.js";
import { buildApp } from "../app.js";

export interface StoredAccount {
  fpixel_uuid: string;
  username: string;
  email: string;
  password_hash: string;
  created_at: Date;
  updated_at: Date;
}

export interface StoredPreferences {
  fpixel_uuid: string;
  device_id: string;
  schema_version: string;
  preferences_json: string;
  updated_at: Date;
}

export interface StoredLinkedClient {
  id: string;
  fpixel_uuid: string;
  client_type: "java" | "bedrock";
  legacy_uuid: string;
  external_username: string | null;
  legacy_source: "fpixel_v2" | "manual_link";
  claimed_at: Date;
}

export interface StoredPlayerProfileV3 {
  fpixel_uuid: string;
  rank_id: string;
  rank_weight: number;
  coins: number;
  level: number;
  experience: number;
  stats_json: string;
  source_checksum: string;
}

export interface StoredPlayerInventoryV3 {
  fpixel_uuid: string;
  source_legacy_uuid: string;
  source_client_type: "java" | "bedrock";
  data_version: number;
  inventory_json: string;
  armor_json: string;
  offhand_json: string | null;
  ender_chest_json: string;
  xp_level: number;
  xp_progress: number;
  health: number;
  food_level: number;
  source_checksum: string;
}

export interface StoredVaultItem {
  id: string;
  fpixel_uuid: string;
  idempotency_key: string;
  source_client_type: "java" | "bedrock";
  source_legacy_uuid: string;
  container_type: "survival_inventory" | "ender_chest" | "player_world";
  data_version: number;
  items_json: string;
  claimed_at?: Date | null;
}

export interface StoredPlayerSkin {
  fpixel_uuid: string;
  skin_model: "classic" | "slim";
  skin_sha256: string;
  skin_png_base64: string;
  cape_sha256: string | null;
  cape_png_base64: string | null;
  updated_at: Date;
}

export interface StoredCloudWorld {
  world_id: string;
  owner_fpixel_uuid: string;
  name: string;
  description: string | null;
  template_id: string;
  world_kind?: "realm" | "singleplayer";
  world_seed?: string | null;
  state: "sleeping" | "starting" | "active" | "saving";
  max_players: number;
  idle_sleep_seconds: number;
  members_json: string;
  settings_json?: string | null;
  storage_size_bytes: number;
  connect_host?: string | null;
  connect_port?: number | null;
  container_id?: string | null;
  last_active_at: Date;
  created_at: Date;
}

export interface StoredMinigameMap {
  map_id: string;
  owner_fpixel_uuid: string;
  build_world_id: string | null;
  name: string;
  gamemode: string;
  min_players: number;
  max_players: number;
  status: "draft" | "in_review" | "approved" | "rejected";
  stage: "building" | "submitted" | "live";
  live_version: number;
  live_package_sha256: string | null;
  live_package_path: string | null;
  secondary_map_id: string | null;
  secondary_status: "in_review" | "rejected" | null;
  secondary_package_sha256: string | null;
  secondary_package_path: string | null;
  markers_json: string;
  created_at: Date;
  updated_at: Date;
}

export interface StoredFriendship {
  id: string;
  requester_fpixel_uuid: string;
  addressee_fpixel_uuid: string;
  status: "pending" | "accepted" | "declined";
  created_at: Date;
  updated_at: Date;
}

export interface StoredGuestInvite {
  invite_id: string;
  world_id: string;
  host_fpixel_uuid: string;
  guest_fpixel_uuid: string;
  tunnel_token: string;
  status: "pending" | "consumed" | "revoked";
  created_at: Date;
  expires_at: Date;
  consumed_at: Date | null;
}

export class InMemoryDatabase implements DatabasePool {
  public accounts: StoredAccount[] = [];
  public preferences: StoredPreferences[] = [];
  public linkedClients: StoredLinkedClient[] = [];
  public cloudWorlds: StoredCloudWorld[] = [];
  public guestInvites: StoredGuestInvite[] = [];
  public minigameMaps: StoredMinigameMap[] = [];
  public friendships: StoredFriendship[] = [];
  public skins = new Map<string, StoredPlayerSkin>();
  public profilesV3 = new Map<string, StoredPlayerProfileV3>();
  public inventoriesV3 = new Map<string, StoredPlayerInventoryV3>();
  public vaultItems: StoredVaultItem[] = [];
  public appliedMigrations = new Map<string, string>();
  public executedStatements: string[] = [];

  async query<T = unknown>(sql: string, params: unknown[] = []): Promise<[T[], unknown]> {
    const normalized = sql.replace(/\s+/g, " ").trim();

    if (normalized.startsWith("SELECT version, checksum FROM schema_migrations")) {
      const rows = Array.from(this.appliedMigrations.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([version, checksum]) => ({ version, checksum }));
      return [rows as unknown as T[], []];
    }

    if (normalized.startsWith("SELECT fpixel_uuid FROM fpixel_accounts WHERE LOWER(username)")) {
      const [u, e] = params as [string, string];
      const hit = this.accounts.filter(
        (a) =>
          a.username.toLowerCase() === u.toLowerCase() ||
          a.email.toLowerCase() === e.toLowerCase(),
      );
      return [hit.slice(0, 1).map((a) => ({ fpixel_uuid: a.fpixel_uuid })) as unknown as T[], []];
    }

    if (
      normalized.startsWith(
        "SELECT fpixel_uuid, username, email, password_hash, created_at, updated_at FROM fpixel_accounts",
      ) ||
      normalized.startsWith(
        "SELECT fpixel_uuid, username, email, password_hash, created_at FROM fpixel_accounts",
      )
    ) {
      const [p1, p2] = params as [string, string];
      const hit = this.accounts.filter(
        (a) =>
          a.email.toLowerCase() === p1.toLowerCase() ||
          a.username.toLowerCase() === p2.toLowerCase(),
      );
      return [hit.slice(0, 1) as unknown as T[], []];
    }

    if (
      normalized.startsWith(
        "SELECT fpixel_uuid, username FROM fpixel_accounts WHERE fpixel_uuid = ? OR LOWER(username) = LOWER(?)",
      )
    ) {
      const [id, name] = params as [string, string];
      const hit = this.accounts.filter(
        (a) => a.fpixel_uuid === id || a.username.toLowerCase() === name.toLowerCase(),
      );
      return [
        hit.slice(0, 1).map((a) => ({ fpixel_uuid: a.fpixel_uuid, username: a.username })) as unknown as T[],
        [],
      ];
    }

    if (
      normalized.startsWith(
        "SELECT fpixel_uuid, username FROM fpixel_accounts WHERE fpixel_uuid = ?",
      )
    ) {
      const [uuid] = params as [string];
      const hit = this.accounts.filter((a) => a.fpixel_uuid === uuid);
      return [
        hit.slice(0, 1).map((a) => ({ fpixel_uuid: a.fpixel_uuid, username: a.username })) as unknown as T[],
        [],
      ];
    }

    if (
      normalized.startsWith(
        "SELECT fpixel_uuid, device_id, schema_version, preferences_json, updated_at FROM user_preferences WHERE fpixel_uuid = ? AND device_id = ?",
      )
    ) {
      const [uuid, deviceId] = params as [string, string];
      const hit = this.preferences.filter(
        (p) => p.fpixel_uuid === uuid && p.device_id === deviceId,
      );
      return [hit.slice(0, 1) as unknown as T[], []];
    }

    if (
      normalized.startsWith(
        "SELECT fpixel_uuid, device_id, schema_version, preferences_json, updated_at FROM user_preferences WHERE fpixel_uuid = ? ORDER BY updated_at DESC",
      )
    ) {
      const [uuid] = params as [string];
      const hit = this.preferences
        .filter((p) => p.fpixel_uuid === uuid)
        .sort((a, b) => b.updated_at.getTime() - a.updated_at.getTime());
      return [hit.slice(0, 1) as unknown as T[], []];
    }

    if (
      normalized.startsWith(
        "SELECT id, fpixel_uuid, client_type, legacy_uuid, external_username, legacy_source, claimed_at FROM linked_clients WHERE client_type = ? AND legacy_uuid = ?",
      )
    ) {
      const [clientType, legacyUuid] = params as [string, string];
      const hit = this.linkedClients.filter(
        (lc) => lc.client_type === clientType && lc.legacy_uuid === legacyUuid,
      );
      return [hit.slice(0, 1) as unknown as T[], []];
    }

    if (
      normalized.startsWith(
        "SELECT id, fpixel_uuid, client_type, legacy_uuid, external_username FROM linked_clients ORDER BY claimed_at ASC, id ASC",
      )
    ) {
      const sorted = [...this.linkedClients].sort(
        (a, b) => a.claimed_at.getTime() - b.claimed_at.getTime() || a.id.localeCompare(b.id),
      );
      return [sorted as unknown as T[], []];
    }

    if (normalized.startsWith("SELECT source_checksum FROM player_profiles_v3 WHERE fpixel_uuid = ?")) {
      const [uuid] = params as [string];
      const hit = this.profilesV3.get(uuid);
      return [(hit ? [{ source_checksum: hit.source_checksum }] : []) as unknown as T[], []];
    }

    if (normalized.startsWith("SELECT source_checksum FROM player_inventories_v3 WHERE fpixel_uuid = ?")) {
      const [uuid] = params as [string];
      const hit = this.inventoriesV3.get(uuid);
      return [(hit ? [{ source_checksum: hit.source_checksum }] : []) as unknown as T[], []];
    }

    if (
      normalized.startsWith(
        "SELECT fpixel_uuid, username FROM fpixel_accounts WHERE LOWER(username) IN",
      )
    ) {
      const lowered = new Set((params as string[]).map((p) => p.toLowerCase()));
      const hits = this.accounts
        .filter((a) => lowered.has(a.username.toLowerCase()))
        .map((a) => ({ fpixel_uuid: a.fpixel_uuid, username: a.username }));
      return [hits as unknown as T[], []];
    }

    if (normalized.includes("FROM player_skins WHERE fpixel_uuid = ?")) {
      const [uuid] = params as [string];
      const hit = this.skins.get(uuid);
      return [(hit ? [hit] : []) as unknown as T[], []];
    }

    if (normalized.startsWith("SELECT skin_png_base64 FROM player_skins WHERE skin_sha256 = ?")) {
      const [sha] = params as [string];
      const hit = Array.from(this.skins.values()).find((s) => s.skin_sha256 === sha);
      return [(hit ? [{ skin_png_base64: hit.skin_png_base64 }] : []) as unknown as T[], []];
    }

    if (normalized.startsWith("SELECT cape_png_base64 FROM player_skins WHERE cape_sha256 = ?")) {
      const [sha] = params as [string];
      const hit = Array.from(this.skins.values()).find((s) => s.cape_sha256 === sha);
      return [(hit ? [{ cape_png_base64: hit.cape_png_base64 }] : []) as unknown as T[], []];
    }

    if (
      normalized.includes(
        "FROM fpixel_accounts a LEFT JOIN player_profiles_v3 p ON p.fpixel_uuid = a.fpixel_uuid WHERE a.fpixel_uuid IN",
      )
    ) {
      const uuidSet = new Set(params as string[]);
      const rows = this.accounts
        .filter((a) => uuidSet.has(a.fpixel_uuid))
        .map((a) => {
          const profile = this.profilesV3.get(a.fpixel_uuid);
          return {
            fpixel_uuid: a.fpixel_uuid,
            username: a.username,
            email: a.email,
            rank_id: profile?.rank_id ?? null,
            rank_weight: profile?.rank_weight ?? null,
          };
        });
      return [rows as unknown as T[], []];
    }

    if (normalized.includes("FROM fpixel_accounts a LEFT JOIN player_profiles_v3 p")) {
      const [uuid] = params as [string];
      const account = this.accounts.find((a) => a.fpixel_uuid === uuid);
      if (!account) {
        return [[] as unknown as T[], []];
      }
      const profile = this.profilesV3.get(uuid);
      return [
        [
          {
            fpixel_uuid: account.fpixel_uuid,
            username: account.username,
            email: account.email,
            created_at: account.created_at,
            rank_id: profile?.rank_id ?? null,
            rank_weight: profile?.rank_weight ?? null,
            coins: profile?.coins ?? null,
            level: profile?.level ?? null,
            experience: profile?.experience ?? null,
            stats_json: profile?.stats_json ?? null,
          },
        ] as unknown as T[],
        [],
      ];
    }

    if (normalized.includes("FROM migration_vault_items WHERE fpixel_uuid = ?")) {
      const [uuid] = params as [string];
      const items = this.vaultItems.filter((v) => v.fpixel_uuid === uuid);
      const unclaimed = items.filter((v) => !v.claimed_at).length;
      return [[{ total: items.length, unclaimed }] as unknown as T[], []];
    }

    if (normalized.includes("FROM friendships WHERE id = ?")) {
      const [id] = params as [string];
      const hit = this.friendships.filter((f) => f.id === id);
      return [hit.slice(0, 1) as unknown as T[], []];
    }

    if (
      normalized.includes(
        "FROM friendships WHERE (requester_fpixel_uuid = ? OR addressee_fpixel_uuid = ?) AND status IN ('pending', 'accepted')",
      )
    ) {
      const [me] = params as [string, string];
      const hit = this.friendships
        .filter(
          (f) =>
            (f.requester_fpixel_uuid === me || f.addressee_fpixel_uuid === me) &&
            (f.status === "pending" || f.status === "accepted"),
        )
        .sort((a, b) => b.updated_at.getTime() - a.updated_at.getTime());
      return [hit as unknown as T[], []];
    }

    if (
      normalized.includes(
        "FROM friendships WHERE (requester_fpixel_uuid = ? AND addressee_fpixel_uuid = ?) OR (requester_fpixel_uuid = ? AND addressee_fpixel_uuid = ?)",
      )
    ) {
      const [a, b] = params as [string, string, string, string];
      const hit = this.friendships.filter(
        (f) =>
          (f.requester_fpixel_uuid === a && f.addressee_fpixel_uuid === b) ||
          (f.requester_fpixel_uuid === b && f.addressee_fpixel_uuid === a),
      );
      return [hit.slice(0, 1) as unknown as T[], []];
    }

    if (normalized.includes("FROM minigame_maps WHERE map_id = ?")) {
      const [mapId] = params as [string];
      const hit = this.minigameMaps.filter((m) => m.map_id === mapId);
      return [hit.slice(0, 1) as unknown as T[], []];
    }

    if (normalized.includes("FROM minigame_maps WHERE owner_fpixel_uuid = ? AND gamemode = ?")) {
      const [ownerUuid, gamemode] = params as [string, string];
      const hit = this.minigameMaps
        .filter((m) => m.owner_fpixel_uuid === ownerUuid && m.gamemode === gamemode)
        .sort((a, b) => b.updated_at.getTime() - a.updated_at.getTime());
      return [hit as unknown as T[], []];
    }

    if (normalized.includes("FROM minigame_maps WHERE owner_fpixel_uuid = ?")) {
      const [ownerUuid] = params as [string];
      const hit = this.minigameMaps
        .filter((m) => m.owner_fpixel_uuid === ownerUuid)
        .sort((a, b) => b.updated_at.getTime() - a.updated_at.getTime());
      return [hit as unknown as T[], []];
    }

    if (normalized.includes("FROM fpixel_accounts WHERE fpixel_uuid IN")) {
      const uuidSet = new Set(params as string[]);
      const rows = this.accounts
        .filter((a) => uuidSet.has(a.fpixel_uuid))
        .map((a) => ({ fpixel_uuid: a.fpixel_uuid, username: a.username }));
      return [rows as unknown as T[], []];
    }

    if (normalized.includes("FROM world_guest_invites WHERE invite_id = ?")) {
      const [inviteId] = params as [string];
      const hit = this.guestInvites.filter((i) => i.invite_id === inviteId);
      return [hit.slice(0, 1) as unknown as T[], []];
    }

    if (normalized.includes("FROM world_guest_invites WHERE (guest_fpixel_uuid = ? OR host_fpixel_uuid = ?)")) {
      const [myUuid] = params as [string, string];
      const nowMs = Date.now();
      const hit = this.guestInvites
        .filter(
          (i) =>
            (i.guest_fpixel_uuid === myUuid || i.host_fpixel_uuid === myUuid) &&
            i.status === "pending" &&
            i.expires_at.getTime() > nowMs,
        )
        .sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
      return [hit as unknown as T[], []];
    }

    if (normalized.includes("FROM cloud_worlds WHERE world_id = ?")) {
      const [worldId] = params as [string];
      const hit = this.cloudWorlds.filter((w) => w.world_id === worldId);
      return [hit.slice(0, 1) as unknown as T[], []];
    }

    if (normalized.includes("FROM cloud_worlds WHERE owner_fpixel_uuid = ?")) {
      const [ownerUuid, memberUuid] = params as [string, string];
      const hit = this.cloudWorlds
        .filter((w) => {
          if (w.owner_fpixel_uuid === ownerUuid) return true;
          try {
            const members = JSON.parse(w.members_json) as Array<{ fpixel_uuid?: string }>;
            return members.some((m) => m.fpixel_uuid === memberUuid);
          } catch {
            return false;
          }
        })
        .sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
      return [hit as unknown as T[], []];
    }

    return [[] as unknown as T[], []];
  }

  async execute(sql: string, params: unknown[] = []): Promise<[ResultSetHeader, unknown]> {
    const normalized = sql.replace(/\s+/g, " ").trim();
    this.executedStatements.push(normalized);

    if (normalized.startsWith("INSERT INTO schema_migrations")) {
      const [version, checksum] = params as [string, string];
      this.appliedMigrations.set(version, checksum);
    } else if (normalized.startsWith("INSERT INTO fpixel_accounts")) {
      const [fpixel_uuid, username, email, password_hash, created_at, updated_at] = params as [
        string,
        string,
        string,
        string,
        Date,
        Date,
      ];
      this.accounts.push({
        fpixel_uuid,
        username,
        email,
        password_hash,
        created_at,
        updated_at,
      });
    } else if (normalized.startsWith("INSERT INTO user_preferences")) {
      const [fpixel_uuid, device_id, schema_version, preferences_json, updated_at] = params as [
        string,
        string,
        string,
        string,
        Date,
      ];
      const idx = this.preferences.findIndex(
        (p) => p.fpixel_uuid === fpixel_uuid && p.device_id === device_id,
      );
      const record: StoredPreferences = {
        fpixel_uuid,
        device_id,
        schema_version,
        preferences_json,
        updated_at,
      };
      if (idx >= 0) {
        this.preferences[idx] = record;
      } else {
        this.preferences.push(record);
      }
    } else if (normalized.startsWith("INSERT INTO linked_clients")) {
      const [
        id,
        fpixel_uuid,
        client_type,
        legacy_uuid,
        external_username,
        legacy_source,
        claimed_at,
      ] = params as [
        string,
        string,
        "java" | "bedrock",
        string,
        string | null,
        "fpixel_v2" | "manual_link",
        Date,
      ];
      const dup = this.linkedClients.find(
        (lc) => lc.client_type === client_type && lc.legacy_uuid === legacy_uuid,
      );
      if (dup) {
        const err = new Error("Duplicate entry") as Error & { code: string };
        err.code = "ER_DUP_ENTRY";
        throw err;
      }
      this.linkedClients.push({
        id,
        fpixel_uuid,
        client_type,
        legacy_uuid,
        external_username,
        legacy_source,
        claimed_at,
      });
    } else if (normalized.startsWith("INSERT INTO player_profiles_v3")) {
      const [
        fpixel_uuid,
        rank_id,
        rank_weight,
        coins,
        level,
        experience,
        stats_json,
        source_checksum,
      ] = params as [string, string, number, number, number, number, string, string];
      this.profilesV3.set(fpixel_uuid, {
        fpixel_uuid,
        rank_id,
        rank_weight,
        coins,
        level,
        experience,
        stats_json,
        source_checksum,
      });
    } else if (normalized.startsWith("INSERT INTO player_inventories_v3")) {
      const [
        fpixel_uuid,
        source_legacy_uuid,
        source_client_type,
        data_version,
        inventory_json,
        armor_json,
        offhand_json,
        ender_chest_json,
        xp_level,
        xp_progress,
        health,
        food_level,
        source_checksum,
      ] = params as [
        string,
        string,
        "java" | "bedrock",
        number,
        string,
        string,
        string | null,
        string,
        number,
        number,
        number,
        number,
        string,
      ];
      this.inventoriesV3.set(fpixel_uuid, {
        fpixel_uuid,
        source_legacy_uuid,
        source_client_type,
        data_version,
        inventory_json,
        armor_json,
        offhand_json,
        ender_chest_json,
        xp_level,
        xp_progress,
        health,
        food_level,
        source_checksum,
      });
    } else if (normalized.startsWith("INSERT IGNORE INTO migration_vault_items")) {
      const [
        id,
        fpixel_uuid,
        idempotency_key,
        source_client_type,
        source_legacy_uuid,
        container_type,
        data_version,
        items_json,
      ] = params as [
        string,
        string,
        string,
        "java" | "bedrock",
        string,
        "survival_inventory" | "ender_chest" | "player_world",
        number,
        string,
      ];
      if (this.vaultItems.some((v) => v.idempotency_key === idempotency_key)) {
        return [{ affectedRows: 0 } as ResultSetHeader, []];
      }
      this.vaultItems.push({
        id,
        fpixel_uuid,
        idempotency_key,
        source_client_type,
        source_legacy_uuid,
        container_type,
        data_version,
        items_json,
      });
    } else if (normalized.startsWith("INSERT INTO player_skins")) {
      const [
        fpixel_uuid,
        skin_model,
        skin_sha256,
        skin_png_base64,
        cape_sha256,
        cape_png_base64,
        updated_at,
      ] = params as [
        string,
        "classic" | "slim",
        string,
        string,
        string | null,
        string | null,
        Date,
      ];
      this.skins.set(fpixel_uuid, {
        fpixel_uuid,
        skin_model,
        skin_sha256,
        skin_png_base64,
        cape_sha256,
        cape_png_base64,
        updated_at,
      });
    } else if (normalized.startsWith("INSERT INTO friendships")) {
      const [id, requester_fpixel_uuid, addressee_fpixel_uuid, created_at, updated_at] = params as [
        string,
        string,
        string,
        Date,
        Date,
      ];
      this.friendships.push({
        id,
        requester_fpixel_uuid,
        addressee_fpixel_uuid,
        status: "pending",
        created_at,
        updated_at,
      });
    } else if (normalized.startsWith("UPDATE friendships SET status = 'accepted'")) {
      const [id] = params as [string];
      const row = this.friendships.find((f) => f.id === id);
      if (row) {
        row.status = "accepted";
        row.updated_at = new Date();
      }
    } else if (normalized.startsWith("UPDATE friendships SET status = 'declined'")) {
      const [id] = params as [string];
      const row = this.friendships.find((f) => f.id === id);
      if (row) {
        row.status = "declined";
        row.updated_at = new Date();
      }
    } else if (
      normalized.startsWith(
        "UPDATE friendships SET requester_fpixel_uuid = ?, addressee_fpixel_uuid = ?, status = 'pending'",
      )
    ) {
      const [requester, addressee, id] = params as [string, string, string];
      const row = this.friendships.find((f) => f.id === id);
      if (row) {
        row.requester_fpixel_uuid = requester;
        row.addressee_fpixel_uuid = addressee;
        row.status = "pending";
        row.updated_at = new Date();
      }
    } else if (normalized.startsWith("DELETE FROM friendships WHERE status = 'accepted'")) {
      const [a, b] = params as [string, string, string, string];
      const before = this.friendships.length;
      this.friendships = this.friendships.filter(
        (f) =>
          !(
            f.status === "accepted" &&
            ((f.requester_fpixel_uuid === a && f.addressee_fpixel_uuid === b) ||
              (f.requester_fpixel_uuid === b && f.addressee_fpixel_uuid === a))
          ),
      );
      return [{ affectedRows: before - this.friendships.length } as ResultSetHeader, []];
    } else if (normalized.startsWith("INSERT INTO minigame_maps")) {
      const [
        map_id,
        owner_fpixel_uuid,
        build_world_id,
        name,
        gamemode,
        min_players,
        max_players,
        markers_json,
        created_at,
        updated_at,
      ] = params as [string, string, string | null, string, string, number, number, string, Date, Date];
      this.minigameMaps.push({
        map_id,
        owner_fpixel_uuid,
        build_world_id: build_world_id ?? null,
        name,
        gamemode,
        min_players,
        max_players,
        status: "draft",
        stage: "building",
        live_version: 0,
        live_package_sha256: null,
        live_package_path: null,
        secondary_map_id: null,
        secondary_status: null,
        secondary_package_sha256: null,
        secondary_package_path: null,
        markers_json,
        created_at,
        updated_at,
      });
    } else if (normalized.startsWith("UPDATE minigame_maps SET build_world_id = ?")) {
      const [buildWorldId, mapId] = params as [string, string];
      const map = this.minigameMaps.find((m) => m.map_id === mapId);
      if (map) {
        map.build_world_id = buildWorldId;
        map.updated_at = new Date();
      }
    } else if (normalized.startsWith("UPDATE minigame_maps SET secondary_map_id = ?, secondary_status = 'in_review'")) {
      const [secondaryMapId, sha, pkgPath, mapId] = params as [string, string | null, string | null, string];
      const map = this.minigameMaps.find((m) => m.map_id === mapId);
      if (map) {
        map.secondary_map_id = secondaryMapId;
        map.secondary_status = "in_review";
        map.secondary_package_sha256 = sha;
        map.secondary_package_path = pkgPath;
        map.updated_at = new Date();
      }
    } else if (normalized.startsWith("UPDATE minigame_maps SET status = 'in_review'")) {
      const [sha, pkgPath, mapId] = params as [string | null, string | null, string];
      const map = this.minigameMaps.find((m) => m.map_id === mapId);
      if (map) {
        map.status = "in_review";
        map.stage = "submitted";
        map.secondary_map_id = null;
        map.secondary_status = null;
        map.secondary_package_sha256 = sha;
        map.secondary_package_path = pkgPath;
        map.updated_at = new Date();
      }
    } else if (normalized.startsWith("UPDATE minigame_maps SET status = 'approved', stage = 'live'")) {
      const [liveVersion, liveSha, livePath, mapId] = params as [number, string | null, string | null, string];
      const map = this.minigameMaps.find((m) => m.map_id === mapId);
      if (map) {
        map.status = "approved";
        map.stage = "live";
        map.live_version = liveVersion;
        map.live_package_sha256 = liveSha;
        map.live_package_path = livePath;
        map.secondary_map_id = null;
        map.secondary_status = null;
        map.secondary_package_sha256 = null;
        map.secondary_package_path = null;
        map.updated_at = new Date();
      }
    } else if (normalized.startsWith("UPDATE minigame_maps SET secondary_map_id = NULL, secondary_status = 'rejected'")) {
      const [mapId] = params as [string];
      const map = this.minigameMaps.find((m) => m.map_id === mapId);
      if (map) {
        map.secondary_map_id = null;
        map.secondary_status = "rejected";
        map.secondary_package_sha256 = null;
        map.secondary_package_path = null;
        map.updated_at = new Date();
      }
    } else if (normalized.startsWith("UPDATE minigame_maps SET status = 'rejected', stage = 'building'")) {
      const [mapId] = params as [string];
      const map = this.minigameMaps.find((m) => m.map_id === mapId);
      if (map) {
        map.status = "rejected";
        map.stage = "building";
        map.secondary_map_id = null;
        map.secondary_status = null;
        map.secondary_package_sha256 = null;
        map.secondary_package_path = null;
        map.updated_at = new Date();
      }
    } else if (normalized.startsWith("INSERT INTO cloud_worlds")) {
      const [
        world_id,
        owner_fpixel_uuid,
        name,
        description,
        template_id,
        world_kind,
        world_seed,
        max_players,
        settings_json,
        last_active_at,
        created_at,
      ] = params as [
        string,
        string,
        string,
        string | null,
        string,
        "realm" | "singleplayer",
        string | null,
        number,
        string | null,
        Date,
        Date,
      ];
      this.cloudWorlds.push({
        world_id,
        owner_fpixel_uuid,
        name,
        description,
        template_id,
        world_kind,
        world_seed,
        state: "sleeping",
        max_players,
        idle_sleep_seconds: 300,
        members_json: "[]",
        settings_json,
        storage_size_bytes: 0,
        last_active_at,
        created_at,
      });
    } else if (normalized.startsWith("INSERT INTO world_guest_invites")) {
      const [
        invite_id,
        world_id,
        host_fpixel_uuid,
        guest_fpixel_uuid,
        tunnel_token,
        created_at,
        expires_at,
      ] = params as [string, string, string, string, string, Date, Date];
      this.guestInvites.push({
        invite_id,
        world_id,
        host_fpixel_uuid,
        guest_fpixel_uuid,
        tunnel_token,
        status: "pending",
        created_at,
        expires_at,
        consumed_at: null,
      });
    } else if (normalized.startsWith("UPDATE world_guest_invites SET status = 'consumed'")) {
      const [inviteId] = params as [string];
      const inv = this.guestInvites.find((i) => i.invite_id === inviteId && i.status === "pending");
      if (!inv) {
        return [{ affectedRows: 0 } as ResultSetHeader, []];
      }
      inv.status = "consumed";
      inv.consumed_at = new Date();
    } else if (normalized.startsWith("UPDATE world_guest_invites SET status = 'revoked'")) {
      const [inviteId] = params as [string];
      const inv = this.guestInvites.find((i) => i.invite_id === inviteId);
      if (inv) {
        inv.status = "revoked";
      }
    } else if (normalized.startsWith("UPDATE cloud_worlds SET state = 'active', connect_host = ?")) {
      const [host, port, containerId, worldId] = params as [
        string | null,
        number | null,
        string | null,
        string,
      ];
      const world = this.cloudWorlds.find((w) => w.world_id === worldId);
      if (world) {
        world.state = "active";
        world.connect_host = host;
        world.connect_port = port;
        world.container_id = containerId;
        world.last_active_at = new Date();
      }
    } else if (normalized.startsWith("UPDATE cloud_worlds SET state = 'sleeping', connect_host = NULL")) {
      const [worldId] = params as [string];
      const world = this.cloudWorlds.find((w) => w.world_id === worldId);
      if (world) {
        world.state = "sleeping";
        world.connect_host = null;
        world.connect_port = null;
        world.container_id = null;
        world.last_active_at = new Date();
      }
    } else if (normalized.startsWith("UPDATE cloud_worlds SET state = '")) {
      const stateMatch = normalized.match(/SET state = '([a-z]+)'/);
      const [worldId] = params as [string];
      const world = this.cloudWorlds.find((w) => w.world_id === worldId);
      if (world && stateMatch) {
        world.state = stateMatch[1] as StoredCloudWorld["state"];
        world.last_active_at = new Date();
      }
    } else if (normalized.startsWith("UPDATE cloud_worlds SET ")) {
      const setMatch = normalized.match(/^UPDATE cloud_worlds SET (.+) WHERE world_id = \?$/);
      const worldId = params[params.length - 1] as string;
      const world = this.cloudWorlds.find((w) => w.world_id === worldId);
      if (world && setMatch) {
        const assignments = setMatch[1].split(",").map((s) => s.trim());
        assignments.forEach((assign, idx) => {
          const col = assign.split("=")[0].trim();
          const val = params[idx];
          if (col === "name" && typeof val === "string") world.name = val;
          else if (col === "description") world.description = (val as string | null) ?? null;
          else if (col === "max_players") world.max_players = Number(val);
          else if (col === "idle_sleep_seconds") world.idle_sleep_seconds = Number(val);
          else if (col === "settings_json") world.settings_json = (val as string | null) ?? null;
        });
      }
    }

    return [{ affectedRows: 1 } as ResultSetHeader, []];
  }

  async getConnection(): Promise<DatabaseConnection> {
    return {
      query: (sql, params) => this.query(sql, params),
      execute: (sql, params) => this.execute(sql, params),
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      release: () => {},
    };
  }

  async ping(): Promise<void> {}
  async end(): Promise<void> {}
}

export class InMemoryRedis implements RedisClient {
  private store = new Map<string, { value: string; expiresAt?: number }>();

  private getEntry(key: string) {
    const entry = this.store.get(key);
    if (!entry) {
      return undefined;
    }
    if (entry.expiresAt !== undefined && Date.now() >= entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry;
  }

  async get(key: string): Promise<string | null> {
    return this.getEntry(key)?.value ?? null;
  }

  async getdel(key: string): Promise<string | null> {
    const entry = this.getEntry(key);
    if (!entry) {
      return null;
    }
    this.store.delete(key);
    return entry.value;
  }

  async set(
    key: string,
    value: string,
    expiryMode?: "EX",
    ttlSeconds?: number,
  ): Promise<unknown> {
    const expiresAt =
      expiryMode === "EX" && ttlSeconds !== undefined
        ? Date.now() + ttlSeconds * 1000
        : undefined;
    this.store.set(key, { value, expiresAt });
    return "OK";
  }

  async del(...keys: string[]): Promise<number> {
    let count = 0;
    for (const k of keys) {
      if (this.store.delete(k)) {
        count += 1;
      }
    }
    return count;
  }

  async incr(key: string): Promise<number> {
    const current = this.getEntry(key);
    const next = (current ? Number.parseInt(current.value, 10) : 0) + 1;
    this.store.set(key, { value: String(next), expiresAt: current?.expiresAt });
    return next;
  }

  async expire(key: string, seconds: number): Promise<number> {
    const current = this.getEntry(key);
    if (!current) {
      return 0;
    }
    current.expiresAt = Date.now() + seconds * 1000;
    return 1;
  }

  async ttl(key: string): Promise<number> {
    const current = this.getEntry(key);
    if (!current) {
      return -2;
    }
    if (current.expiresAt === undefined) {
      return -1;
    }
    return Math.max(1, Math.ceil((current.expiresAt - Date.now()) / 1000));
  }

  async ping(): Promise<string> {
    return "PONG";
  }

  async quit(): Promise<unknown> {
    return "OK";
  }
}

export function createTestConfig(overrides?: Partial<AppConfig>): AppConfig {
  return {
    nodeEnv: "test",
    host: "127.0.0.1",
    port: 0,
    logLevel: "silent",
    cors: {
      origins: [...DEFAULT_CORS_ORIGINS],
    },
    mariadb: {
      host: "127.0.0.1",
      port: 3306,
      database: "fpixel_core_test",
      user: "fpixel",
      password: "secret",
      connectionLimit: 2,
    },
    redis: {
      host: "127.0.0.1",
      port: 6379,
    },
    jwt: {
      secret: "test_secret_for_fpixel_platform_core_32bytes!",
      issuer: "fpixel-platform-core-test",
      accessTtlSeconds: 900,
      refreshTtlSeconds: 3600,
    },
    rateLimit: {
      loginMaxAttempts: 3,
      loginWindowSeconds: 60,
    },
    yggdrasil: {
      serverName: "FPixel v3 Test",
      homepage: "https://fpixel.net",
      skinDomains: ["textures.fpixel.net"],
      textureBaseUrl: "https://textures.fpixel.net",
      tokenTtlSeconds: 3600,
      joinTtlSeconds: 30,
    },
    internalV2: {
      apiKey: "test-internal-v2-api-key-32-chars!",
    },
    velocityProxy: {
      controlUrl: "",
      publicAddress: "",
      internalApiKey: "test-internal-v2-api-key-32-chars!",
    },
    serverEngineUrl: "",
    playerMaps: {
      repoDir: "",
      cloudWorldsDir: "",
      autoPush: false,
    },
    ...overrides,
  };
}

export function createTestApp(configOverrides?: Partial<AppConfig>) {
  const db = new InMemoryDatabase();
  const redis = new InMemoryRedis();
  const config = createTestConfig(configOverrides);
  const app = buildApp({ config, db, redis, logger: false });
  return { app, db, redis, config };
}

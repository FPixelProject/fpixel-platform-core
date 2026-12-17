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

export class InMemoryDatabase implements DatabasePool {
  public accounts: StoredAccount[] = [];
  public preferences: StoredPreferences[] = [];
  public linkedClients: StoredLinkedClient[] = [];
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

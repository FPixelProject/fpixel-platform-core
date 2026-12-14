import type { ResultSetHeader } from "mysql2/promise";
import type { AppConfig } from "../config/env.js";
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

export class InMemoryDatabase implements DatabasePool {
  public accounts: StoredAccount[] = [];
  public preferences: StoredPreferences[] = [];
  public linkedClients: StoredLinkedClient[] = [];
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

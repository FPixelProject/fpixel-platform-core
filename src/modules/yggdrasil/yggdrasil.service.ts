import crypto from "node:crypto";
import type { AppConfig } from "../../config/env.js";
import type { ContractValidators } from "../../contracts/loader.js";
import type {
  YggdrasilProfile,
  YggdrasilProperty,
  YggdrasilTexturesPayload,
} from "../../contracts/types.js";
import type { DatabasePool } from "../../db/mariadb.js";
import type { RedisClient } from "../../db/redis.js";
import { verifyPassword } from "../../security/password.js";
import type { JwtService } from "../../security/jwt.js";
import type { RedisRateLimiter } from "../../security/rate-limit.js";
import type { YggdrasilKeyPair } from "../../security/yggdrasil-keys.js";
import type { AccountRow } from "../auth/auth.service.js";
import type { SkinsService } from "../skins/skins.service.js";

export class YggdrasilError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly error: string,
    public readonly errorMessage: string,
    public readonly causeText?: string,
  ) {
    super(errorMessage);
  }
}

interface StoredYggdrasilSession {
  accessToken: string;
  clientToken: string;
  fpixel_uuid: string;
  username: string;
}

interface StoredJoinRecord {
  fpixel_uuid: string;
  username: string;
  serverId: string;
  ip?: string;
}

const YGG_TOKEN_PREFIX = "ygg:token:";
const YGG_JOIN_PREFIX = "ygg:join:";

export function toCompactUuid(uuid: string): string {
  return uuid.replace(/-/g, "").toLowerCase();
}

export function toDashedUuid(input: string): string | null {
  const clean = input.replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(clean)) {
    return null;
  }
  return `${clean.slice(0, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}-${clean.slice(16, 20)}-${clean.slice(20, 32)}`;
}

export class YggdrasilService {
  constructor(
    private readonly db: DatabasePool,
    private readonly redis: RedisClient,
    private readonly keys: YggdrasilKeyPair,
    private readonly config: AppConfig["yggdrasil"],
    private readonly rateLimiter: RedisRateLimiter,
    private readonly validators: ContractValidators,
    private readonly skinsService?: SkinsService,
    private readonly jwtService?: JwtService,
  ) {}

  getMetadata() {
    return {
      meta: {
        serverName: this.config.serverName,
        implementationName: "fpixel-platform-core",
        implementationVersion: "0.1.0",
        links: {
          homepage: this.config.homepage,
        },
        "feature.non_email_login": true,
      },
      skinDomains: this.config.skinDomains,
      signaturePublickey: this.keys.publicKeyPem,
    };
  }

  async authenticate(input: {
    username?: string;
    password?: string;
    clientToken?: string;
    requestUser?: boolean;
    clientIp: string;
  }) {
    const identifier = input.username?.trim() ?? "";
    const password = input.password ?? "";
    if (!identifier || !password) {
      throw new YggdrasilError(
        403,
        "ForbiddenOperationException",
        "Invalid credentials. Invalid username or password.",
      );
    }

    const decision = await this.rateLimiter.consume([
      `rl:ygg:ip:${input.clientIp}`,
      `rl:ygg:id:${identifier.toLowerCase()}`,
    ]);
    if (!decision.allowed) {
      throw new YggdrasilError(
        429,
        "ForbiddenOperationException",
        "Too many authentication attempts. Please try again later.",
      );
    }

    const [rows] = await this.db.query<AccountRow>(
      `SELECT fpixel_uuid, username, email, password_hash, created_at
       FROM fpixel_accounts
       WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)
       LIMIT 1`,
      [identifier, identifier],
    );
    const account = rows[0];
    if (!account || !(await verifyPassword(account.password_hash, password))) {
      throw new YggdrasilError(
        403,
        "ForbiddenOperationException",
        "Invalid credentials. Invalid username or password.",
      );
    }

    await this.rateLimiter.reset([`rl:ygg:id:${identifier.toLowerCase()}`]);

    const accessToken = crypto.randomBytes(32).toString("hex");
    const clientToken = input.clientToken?.trim() || crypto.randomBytes(16).toString("hex");

    const session: StoredYggdrasilSession = {
      accessToken,
      clientToken,
      fpixel_uuid: account.fpixel_uuid,
      username: account.username,
    };
    await this.redis.set(
      `${YGG_TOKEN_PREFIX}${accessToken}`,
      JSON.stringify(session),
      "EX",
      this.config.tokenTtlSeconds,
    );

    const profile = {
      id: toCompactUuid(account.fpixel_uuid),
      name: account.username,
    };

    return {
      accessToken,
      clientToken,
      availableProfiles: [profile],
      selectedProfile: profile,
      ...(input.requestUser
        ? {
            user: {
              id: profile.id,
              properties: [],
            },
          }
        : {}),
    };
  }

  async refresh(input: {
    accessToken?: string;
    clientToken?: string;
    requestUser?: boolean;
  }) {
    const existing = await this.loadValidToken(input.accessToken, input.clientToken);
    if (!existing) {
      throw new YggdrasilError(403, "ForbiddenOperationException", "Invalid token.");
    }

    await this.redis.del(`${YGG_TOKEN_PREFIX}${existing.accessToken}`);

    const nextAccessToken = crypto.randomBytes(32).toString("hex");
    const nextSession: StoredYggdrasilSession = {
      ...existing,
      accessToken: nextAccessToken,
    };
    await this.redis.set(
      `${YGG_TOKEN_PREFIX}${nextAccessToken}`,
      JSON.stringify(nextSession),
      "EX",
      this.config.tokenTtlSeconds,
    );

    const profile = {
      id: toCompactUuid(existing.fpixel_uuid),
      name: existing.username,
    };

    return {
      accessToken: nextAccessToken,
      clientToken: existing.clientToken,
      selectedProfile: profile,
      ...(input.requestUser
        ? {
            user: {
              id: profile.id,
              properties: [],
            },
          }
        : {}),
    };
  }

  async validate(input: { accessToken?: string; clientToken?: string }): Promise<boolean> {
    const existing = await this.loadValidToken(input.accessToken, input.clientToken);
    return existing !== null;
  }

  async invalidate(input: { accessToken?: string; clientToken?: string }): Promise<void> {
    if (!input.accessToken) {
      return;
    }
    const existing = await this.loadValidToken(input.accessToken, input.clientToken);
    if (existing) {
      await this.redis.del(`${YGG_TOKEN_PREFIX}${existing.accessToken}`);
    }
  }

  async joinServer(input: {
    accessToken?: string;
    selectedProfile?: string;
    serverId?: string;
    clientIp?: string;
  }): Promise<void> {
    const accessToken = input.accessToken?.trim();
    const selectedProfile = input.selectedProfile?.trim();
    const serverId = input.serverId?.trim();

    if (!accessToken || !selectedProfile || !serverId) {
      throw new YggdrasilError(403, "ForbiddenOperationException", "Invalid session join payload.");
    }

    let session = await this.loadValidToken(accessToken);
    if (!session && this.jwtService) {
      const claims = await this.jwtService.verifyAccessToken(accessToken);
      if (claims?.sub) {
        const [rows] = await this.db.query<Pick<AccountRow, "fpixel_uuid" | "username">>(
          "SELECT fpixel_uuid, username FROM fpixel_accounts WHERE fpixel_uuid = ? LIMIT 1",
          [claims.sub],
        );
        const account = rows[0];
        if (account) {
          session = {
            accessToken,
            clientToken: "fpixel-jwt",
            fpixel_uuid: account.fpixel_uuid,
            username: account.username,
          };
        }
      }
    }
    if (!session) {
      throw new YggdrasilError(403, "ForbiddenOperationException", "Invalid token.");
    }

    if (toCompactUuid(session.fpixel_uuid) !== toCompactUuid(selectedProfile)) {
      throw new YggdrasilError(
        403,
        "ForbiddenOperationException",
        "selectedProfile does not match accessToken.",
      );
    }

    const joinRecord: StoredJoinRecord = {
      fpixel_uuid: session.fpixel_uuid,
      username: session.username,
      serverId,
      ip: input.clientIp,
    };

    await this.redis.set(
      `${YGG_JOIN_PREFIX}${session.username.toLowerCase()}:${serverId}`,
      JSON.stringify(joinRecord),
      "EX",
      this.config.joinTtlSeconds,
    );
  }

  async hasJoined(input: {
    username?: string;
    serverId?: string;
    ip?: string;
  }): Promise<YggdrasilProfile | null> {
    const username = input.username?.trim();
    const serverId = input.serverId?.trim();
    if (!username || !serverId) {
      return null;
    }

    const key = `${YGG_JOIN_PREFIX}${username.toLowerCase()}:${serverId}`;
    const raw = this.redis.getdel
      ? await this.redis.getdel(key)
      : await this.consumeJoinFallback(key);
    if (!raw) {
      return null;
    }

    const record = JSON.parse(raw) as StoredJoinRecord;
    if (input.ip && record.ip && input.ip !== record.ip) {
      return null;
    }

    return this.getProfileByUuid(record.fpixel_uuid, true);
  }

  async getProfileByUuid(uuidInput: string, signed: boolean): Promise<YggdrasilProfile | null> {
    const dashed = toDashedUuid(uuidInput);
    if (!dashed) {
      return null;
    }

    const [rows] = await this.db.query<Pick<AccountRow, "fpixel_uuid" | "username">>(
      "SELECT fpixel_uuid, username FROM fpixel_accounts WHERE fpixel_uuid = ? LIMIT 1",
      [dashed],
    );
    const account = rows[0];
    if (!account) {
      return null;
    }

    const compactId = toCompactUuid(account.fpixel_uuid);
    const customSkin = this.skinsService
      ? await this.skinsService.getSkinByUuid(account.fpixel_uuid)
      : null;

    const textures: YggdrasilTexturesPayload["textures"] = customSkin
      ? {
          SKIN: {
            url: this.skinsService!.buildSkinUrl(customSkin.skin_sha256),
            metadata: {
              model: customSkin.skin_model === "slim" ? "slim" : "default",
            },
          },
          ...(customSkin.cape_sha256
            ? {
                CAPE: {
                  url: this.skinsService!.buildCapeUrl(customSkin.cape_sha256),
                },
              }
            : {}),
        }
      : {
          SKIN: {
            url: `${this.config.textureBaseUrl}/skins/${compactId}.png`,
            metadata: { model: "default" },
          },
        };

    const texturesPayload: YggdrasilTexturesPayload = {
      timestamp: Date.now(),
      profileId: compactId,
      profileName: account.username,
      textures,
    };

    const encodedTextures = Buffer.from(JSON.stringify(texturesPayload), "utf8").toString("base64");
    const texturesProp: YggdrasilProperty = {
      name: "textures",
      value: encodedTextures,
      ...(signed ? { signature: this.keys.sign(encodedTextures) } : {}),
    };

    const profile: YggdrasilProfile = {
      id: compactId,
      name: account.username,
      properties: [texturesProp],
      profileActions: [],
    };

    if (!this.validators.validateYggdrasilProfile(profile)) {
      throw new Error("Generated YggdrasilProfile failed contract validation");
    }

    return profile;
  }

  async lookupProfilesByUsernames(
    names: string[],
  ): Promise<Array<{ id: string; name: string }>> {
    const clean = Array.from(
      new Set(
        names
          .map((n) => n.trim())
          .filter((n) => n.length > 0 && n.length <= 24),
      ),
    ).slice(0, 100);

    if (clean.length === 0) {
      return [];
    }

    const placeholders = clean.map(() => "LOWER(?)").join(", ");
    const [rows] = await this.db.query<Pick<AccountRow, "fpixel_uuid" | "username">>(
      `SELECT fpixel_uuid, username FROM fpixel_accounts WHERE LOWER(username) IN (${placeholders})`,
      clean,
    );

    return rows.map((row) => ({
      id: toCompactUuid(row.fpixel_uuid),
      name: row.username,
    }));
  }

  private async loadValidToken(
    accessToken?: string,
    clientToken?: string,
  ): Promise<StoredYggdrasilSession | null> {
    if (!accessToken || accessToken.trim() === "") {
      return null;
    }
    const raw = await this.redis.get(`${YGG_TOKEN_PREFIX}${accessToken.trim()}`);
    if (!raw) {
      return null;
    }
    const session = JSON.parse(raw) as StoredYggdrasilSession;
    if (clientToken !== undefined && clientToken !== "" && session.clientToken !== clientToken) {
      return null;
    }
    return session;
  }

  private async consumeJoinFallback(key: string): Promise<string | null> {
    const raw = await this.redis.get(key);
    if (!raw) {
      return null;
    }
    const deleted = await this.redis.del(key);
    return deleted > 0 ? raw : null;
  }
}

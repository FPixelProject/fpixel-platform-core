import crypto from "node:crypto";
import type { ContractValidators } from "../../contracts/loader.js";
import type { FPixelAccount, PlatformOS, SessionToken } from "../../contracts/types.js";
import type { DatabasePool } from "../../db/mariadb.js";
import type { JwtService } from "../../security/jwt.js";
import { hashPassword, verifyPassword } from "../../security/password.js";
import type { RedisRateLimiter } from "../../security/rate-limit.js";

export interface AccountRow {
  fpixel_uuid: string;
  username: string;
  email: string;
  password_hash: string;
  created_at: Date | string;
  updated_at?: Date | string;
}

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
    public readonly headers?: Record<string, string>,
  ) {
    super(message);
  }
}

const VALID_OS = new Set<PlatformOS>(["windows", "macos", "linux"]);
const USERNAME_RE = /^[a-zA-Z0-9_]{3,24}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function normalizeOs(os?: string): PlatformOS {
  if (!os) {
    return "linux";
  }
  if (!VALID_OS.has(os as PlatformOS)) {
    throw new HttpError(400, "INVALID_OS", "os must be one of: windows, macos, linux");
  }
  return os as PlatformOS;
}

function normalizeDeviceId(deviceId?: string): string {
  const trimmed = deviceId?.trim();
  if (!trimmed) {
    return "unknown-device";
  }
  if (trimmed.length > 128) {
    throw new HttpError(400, "INVALID_DEVICE_ID", "device_id must be at most 128 characters");
  }
  return trimmed;
}

function rowToAccount(row: AccountRow): FPixelAccount {
  const account: FPixelAccount = {
    fpixel_uuid: row.fpixel_uuid,
    username: row.username,
    email: row.email,
    created_at: toIso(row.created_at),
  };
  if (row.updated_at) {
    account.updated_at = toIso(row.updated_at);
  }
  return account;
}

export class AuthService {
  constructor(
    private readonly db: DatabasePool,
    private readonly jwtService: JwtService,
    private readonly rateLimiter: RedisRateLimiter,
    private readonly validators: ContractValidators,
  ) {}

  async register(input: {
    username?: string;
    email?: string;
    password?: string;
    device_id?: string;
    os?: string;
  }): Promise<{ account: FPixelAccount; session: SessionToken; refresh_token: string }> {
    const username = input.username?.trim() ?? "";
    const email = input.email?.trim().toLowerCase() ?? "";
    const password = input.password ?? "";
    const os = normalizeOs(input.os);
    const deviceId = normalizeDeviceId(input.device_id);

    if (!USERNAME_RE.test(username)) {
      throw new HttpError(
        400,
        "INVALID_USERNAME",
        "username must be 3-24 characters of [a-zA-Z0-9_]",
      );
    }
    if (!EMAIL_RE.test(email) || email.length > 254) {
      throw new HttpError(400, "INVALID_EMAIL", "email must be a valid email address");
    }
    if (password.length < 8 || password.length > 128) {
      throw new HttpError(
        400,
        "INVALID_PASSWORD",
        "password must be between 8 and 128 characters",
      );
    }

    const [existing] = await this.db.query<{ fpixel_uuid: string }>(
      "SELECT fpixel_uuid FROM fpixel_accounts WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?) LIMIT 1",
      [username, email],
    );
    if (existing.length > 0) {
      throw new HttpError(409, "ACCOUNT_EXISTS", "Username or email is already registered");
    }

    const fpixelUuid = crypto.randomUUID();
    const now = new Date();
    const passwordHash = await hashPassword(password);

    try {
      await this.db.execute(
        `INSERT INTO fpixel_accounts (fpixel_uuid, username, email, password_hash, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [fpixelUuid, username, email, passwordHash, now, now],
      );
    } catch (err) {
      const mysqlErr = err as { code?: string };
      if (mysqlErr?.code === "ER_DUP_ENTRY") {
        throw new HttpError(409, "ACCOUNT_EXISTS", "Username or email is already registered");
      }
      throw err;
    }

    const account: FPixelAccount = {
      fpixel_uuid: fpixelUuid,
      username,
      email,
      created_at: now.toISOString(),
      updated_at: now.toISOString(),
    };
    if (!this.validators.validateFPixelAccount(account)) {
      throw new Error("Generated account failed contract validation");
    }

    const { session, refresh_token } = await this.jwtService.issueTokenPair({
      fpixel_uuid: account.fpixel_uuid,
      username: account.username,
      device_id: deviceId,
      os,
    });

    return { account, session, refresh_token };
  }

  async login(input: {
    identifier?: string;
    email?: string;
    username?: string;
    password?: string;
    device_id?: string;
    os?: string;
    clientIp: string;
  }): Promise<{ account: FPixelAccount; session: SessionToken; refresh_token: string }> {
    const identifier = (input.identifier ?? input.email ?? input.username ?? "").trim();
    const password = input.password ?? "";
    const os = normalizeOs(input.os);
    const deviceId = normalizeDeviceId(input.device_id);

    if (!identifier || !password) {
      throw new HttpError(400, "INVALID_REQUEST", "identifier/email/username and password are required");
    }

    const idKey = `rl:login:id:${identifier.toLowerCase()}`;
    const ipKey = `rl:login:ip:${input.clientIp}`;
    const decision = await this.rateLimiter.consume([ipKey, idKey]);
    if (!decision.allowed) {
      throw new HttpError(
        429,
        "RATE_LIMITED",
        "Too many login attempts. Please try again later.",
        { retry_after_seconds: decision.retryAfterSeconds },
        { "Retry-After": String(decision.retryAfterSeconds) },
      );
    }

    const [rows] = await this.db.query<AccountRow>(
      `SELECT fpixel_uuid, username, email, password_hash, created_at, updated_at
       FROM fpixel_accounts
       WHERE LOWER(email) = LOWER(?) OR LOWER(username) = LOWER(?)
       LIMIT 1`,
      [identifier, identifier],
    );

    const row = rows[0];
    if (!row) {
      throw new HttpError(401, "INVALID_CREDENTIALS", "Invalid credentials");
    }

    const valid = await verifyPassword(row.password_hash, password);
    if (!valid) {
      throw new HttpError(401, "INVALID_CREDENTIALS", "Invalid credentials");
    }

    await this.rateLimiter.reset([idKey]);

    const account = rowToAccount(row);
    const { session, refresh_token } = await this.jwtService.issueTokenPair({
      fpixel_uuid: account.fpixel_uuid,
      username: account.username,
      device_id: deviceId,
      os,
    });

    return { account, session, refresh_token };
  }

  async refresh(input: {
    refresh_token?: string;
    device_id?: string;
    os?: string;
  }): Promise<{ session: SessionToken; refresh_token: string }> {
    const refreshToken = input.refresh_token?.trim();
    if (!refreshToken) {
      throw new HttpError(400, "INVALID_REQUEST", "refresh_token is required");
    }

    const os = input.os ? normalizeOs(input.os) : undefined;
    const deviceId = input.device_id ? normalizeDeviceId(input.device_id) : undefined;

    const rotated = await this.jwtService.rotateRefreshToken(refreshToken, {
      device_id: deviceId,
      os,
    });
    if (!rotated) {
      throw new HttpError(401, "INVALID_REFRESH_TOKEN", "Refresh token is invalid, expired, or revoked");
    }

    return rotated;
  }
}

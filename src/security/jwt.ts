import crypto from "node:crypto";
import { jwtVerify, SignJWT, type JWTPayload } from "jose";
import type { AppConfig } from "../config/env.js";
import type { PlatformOS, SessionToken } from "../contracts/types.js";
import type { RedisClient } from "../db/redis.js";

export interface AccessTokenClaims extends JWTPayload {
  typ: "access";
  jti: string;
  sub: string;
  username: string;
  device_id: string;
  os: PlatformOS;
  scopes: string[];
}

export interface RefreshTokenClaims extends JWTPayload {
  typ: "refresh";
  jti: string;
  sub: string;
  username: string;
  device_id: string;
  os: PlatformOS;
  scopes: string[];
}

export interface IssuedTokenPair {
  session: SessionToken;
  refresh_token: string;
}

const REFRESH_KEY_PREFIX = "auth:refresh:";

export class JwtService {
  private readonly secretKey: Uint8Array;

  constructor(
    private readonly jwtConfig: AppConfig["jwt"],
    private readonly redis: RedisClient,
  ) {
    this.secretKey = new TextEncoder().encode(jwtConfig.secret);
  }

  async issueTokenPair(params: {
    fpixel_uuid: string;
    username: string;
    device_id: string;
    os: PlatformOS;
    scopes?: string[];
  }): Promise<IssuedTokenPair> {
    const nowSec = Math.floor(Date.now() / 1000);
    const issuedAt = new Date(nowSec * 1000).toISOString();
    const expiresAt = new Date((nowSec + this.jwtConfig.accessTtlSeconds) * 1000).toISOString();

    const tokenId = crypto.randomUUID();
    const refreshTokenId = crypto.randomUUID();
    const scopes = params.scopes ?? ["account:read", "preferences:write", "yggdrasil:session"];

    const accessToken = await new SignJWT({
      typ: "access",
      username: params.username,
      device_id: params.device_id,
      os: params.os,
      scopes,
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer(this.jwtConfig.issuer)
      .setSubject(params.fpixel_uuid)
      .setJti(tokenId)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + this.jwtConfig.accessTtlSeconds)
      .sign(this.secretKey);

    const refreshToken = await new SignJWT({
      typ: "refresh",
      username: params.username,
      device_id: params.device_id,
      os: params.os,
      scopes,
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer(this.jwtConfig.issuer)
      .setSubject(params.fpixel_uuid)
      .setJti(refreshTokenId)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + this.jwtConfig.refreshTtlSeconds)
      .sign(this.secretKey);

    await this.redis.set(
      `${REFRESH_KEY_PREFIX}${refreshTokenId}`,
      JSON.stringify({
        fpixel_uuid: params.fpixel_uuid,
        device_id: params.device_id,
        os: params.os,
      }),
      "EX",
      this.jwtConfig.refreshTtlSeconds,
    );

    const session: SessionToken = {
      token_id: tokenId,
      fpixel_uuid: params.fpixel_uuid,
      token_type: "Bearer",
      access_token: accessToken,
      scopes,
      device_id: params.device_id,
      os: params.os,
      issued_at: issuedAt,
      expires_at: expiresAt,
      refresh_token_id: refreshTokenId,
      revoked_at: null,
    };

    return { session, refresh_token: refreshToken };
  }

  async verifyAccessToken(token: string): Promise<AccessTokenClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.secretKey, {
        issuer: this.jwtConfig.issuer,
      });
      if (payload.typ !== "access" || typeof payload.sub !== "string" || typeof payload.jti !== "string") {
        return null;
      }
      return payload as AccessTokenClaims;
    } catch {
      return null;
    }
  }

  async rotateRefreshToken(
    refreshToken: string,
    overrides?: { device_id?: string; os?: PlatformOS },
  ): Promise<IssuedTokenPair | null> {
    try {
      const { payload } = await jwtVerify(refreshToken, this.secretKey, {
        issuer: this.jwtConfig.issuer,
      });
      if (payload.typ !== "refresh" || typeof payload.sub !== "string" || typeof payload.jti !== "string") {
        return null;
      }
      const claims = payload as RefreshTokenClaims;
      const redisKey = `${REFRESH_KEY_PREFIX}${claims.jti}`;

      const stored = this.redis.getdel
        ? await this.redis.getdel(redisKey)
        : await this.consumeKeyFallback(redisKey);
      if (!stored) {
        return null;
      }

      return this.issueTokenPair({
        fpixel_uuid: claims.sub,
        username: claims.username,
        device_id: overrides?.device_id ?? claims.device_id,
        os: overrides?.os ?? claims.os,
        scopes: Array.isArray(claims.scopes) ? claims.scopes : undefined,
      });
    } catch {
      return null;
    }
  }

  private async consumeKeyFallback(key: string): Promise<string | null> {
    const val = await this.redis.get(key);
    if (!val) {
      return null;
    }
    const deleted = await this.redis.del(key);
    return deleted > 0 ? val : null;
  }
}

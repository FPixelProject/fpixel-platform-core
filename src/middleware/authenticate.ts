import type { FastifyReply, FastifyRequest } from "fastify";
import type { PlatformOS } from "../contracts/types.js";
import type { JwtService } from "../security/jwt.js";

export interface AuthenticatedUser {
  fpixel_uuid: string;
  username: string;
  device_id: string;
  os: PlatformOS;
  scopes: string[];
  token_id: string;
}

declare module "fastify" {
  interface FastifyRequest {
    authUser?: AuthenticatedUser;
  }
}

export function createAuthenticateGuard(jwtService: JwtService) {
  return async function authenticate(request: FastifyRequest, reply: FastifyReply) {
    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return reply.status(401).send({
        error: "UNAUTHORIZED",
        message: "Missing or malformed Authorization Bearer token",
      });
    }

    const token = authHeader.slice("Bearer ".length).trim();
    const claims = await jwtService.verifyAccessToken(token);
    if (!claims) {
      return reply.status(401).send({
        error: "UNAUTHORIZED",
        message: "Invalid or expired access token",
      });
    }

    request.authUser = {
      fpixel_uuid: claims.sub,
      username: claims.username,
      device_id: claims.device_id,
      os: claims.os,
      scopes: claims.scopes ?? [],
      token_id: claims.jti,
    };
  };
}

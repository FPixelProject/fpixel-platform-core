import crypto from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";

function sha256(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

export function createInternalApiKeyGuard(expectedApiKey?: string) {
  const configured = expectedApiKey?.trim();
  const expectedDigest = configured ? sha256(configured) : null;

  return async function internalApiKeyGuard(request: FastifyRequest, reply: FastifyReply) {
    if (!expectedDigest) {
      return reply.status(503).send({
        error: "INTERNAL_V2_DISABLED",
        message: "INTERNAL_V2_API_KEY is not configured on this instance",
      });
    }

    const headerKey = request.headers["x-internal-api-key"];
    let provided = typeof headerKey === "string" ? headerKey.trim() : "";

    if (!provided && typeof request.headers.authorization === "string") {
      const auth = request.headers.authorization.trim();
      if (auth.startsWith("ApiKey ")) {
        provided = auth.slice("ApiKey ".length).trim();
      }
    }

    if (!provided || !crypto.timingSafeEqual(sha256(provided), expectedDigest)) {
      return reply.status(401).send({
        error: "INVALID_INTERNAL_API_KEY",
        message: "Missing or invalid internal API key",
      });
    }
  };
}

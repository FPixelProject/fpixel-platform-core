import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { HttpError } from "../modules/auth/auth.service.js";
import { type ClaimLegacyClientInput, V2ClaimService } from "./claim.service.js";

function sendHttpError(reply: FastifyReply, err: HttpError) {
  return reply.status(err.statusCode).send({
    error: err.code,
    message: err.message,
    ...(err.details ? { details: err.details } : {}),
  });
}

export function registerV2MigrationRoutes(
  app: FastifyInstance,
  claimService: V2ClaimService,
  internalApiKeyGuard: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
): void {
  app.post(
    "/internal/v2/claim",
    { preHandler: internalApiKeyGuard },
    async (request, reply) => {
      try {
        const body = (request.body ?? {}) as ClaimLegacyClientInput;
        const linked = await claimService.claimLegacyClient(body);
        return reply.status(201).send(linked);
      } catch (err) {
        if (err instanceof HttpError) {
          return sendHttpError(reply, err);
        }
        throw err;
      }
    },
  );

  app.post(
    "/internal/v2/claim/bulk",
    { preHandler: internalApiKeyGuard },
    async (request, reply) => {
      try {
        const body = (request.body ?? {}) as { claims?: unknown };
        const summary = await claimService.claimBulk(body.claims);
        return reply.status(200).send(summary);
      } catch (err) {
        if (err instanceof HttpError) {
          return sendHttpError(reply, err);
        }
        throw err;
      }
    },
  );
}

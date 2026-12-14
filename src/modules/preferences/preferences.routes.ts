import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { HttpError } from "../auth/auth.service.js";
import { PreferencesService } from "./preferences.service.js";

export function registerPreferencesRoutes(
  app: FastifyInstance,
  preferencesService: PreferencesService,
  authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
): void {
  app.get(
    "/me/preferences",
    { preHandler: authenticate },
    async (request, reply) => {
      const authUser = request.authUser!;
      const query = (request.query ?? {}) as Record<string, unknown>;
      const deviceId = typeof query.device_id === "string" ? query.device_id : undefined;

      const prefs = await preferencesService.getPreferences(authUser.fpixel_uuid, deviceId);
      if (!prefs) {
        return reply.status(404).send({
          error: "PREFERENCES_NOT_FOUND",
          message: "No stored preferences found for this account/device",
        });
      }
      return reply.status(200).send(prefs);
    },
  );

  app.put(
    "/me/preferences",
    { preHandler: authenticate },
    async (request, reply) => {
      try {
        const authUser = request.authUser!;
        const saved = await preferencesService.putPreferences(authUser.fpixel_uuid, request.body);
        return reply.status(200).send(saved);
      } catch (err) {
        if (err instanceof HttpError) {
          return reply.status(err.statusCode).send({
            error: err.code,
            message: err.message,
            ...(err.details && typeof err.details === "object" && !Array.isArray(err.details)
              ? (err.details as Record<string, unknown>)
              : err.details
                ? { details: err.details }
                : {}),
          });
        }
        throw err;
      }
    },
  );
}

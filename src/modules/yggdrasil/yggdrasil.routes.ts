import type { FastifyInstance } from "fastify";
import { YggdrasilError, YggdrasilService } from "./yggdrasil.service.js";

export function registerYggdrasilRoutes(
  app: FastifyInstance,
  yggdrasilService: YggdrasilService,
): void {
  // authlib-injector discovery metadata
  app.get("/", async (_request, reply) => {
    reply.header("X-Authlib-Injector-API-Location", "/");
    return reply.status(200).send(yggdrasilService.getMetadata());
  });

  app.post("/authserver/authenticate", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await yggdrasilService.authenticate({
        username: typeof body.username === "string" ? body.username : undefined,
        password: typeof body.password === "string" ? body.password : undefined,
        clientToken: typeof body.clientToken === "string" ? body.clientToken : undefined,
        requestUser: body.requestUser === true,
        clientIp: request.ip || "127.0.0.1",
      });
      return reply.status(200).send(result);
    } catch (err) {
      if (err instanceof YggdrasilError) {
        return reply.status(err.statusCode).send({
          error: err.error,
          errorMessage: err.errorMessage,
          ...(err.causeText ? { cause: err.causeText } : {}),
        });
      }
      throw err;
    }
  });

  app.post("/authserver/refresh", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await yggdrasilService.refresh({
        accessToken: typeof body.accessToken === "string" ? body.accessToken : undefined,
        clientToken: typeof body.clientToken === "string" ? body.clientToken : undefined,
        requestUser: body.requestUser === true,
      });
      return reply.status(200).send(result);
    } catch (err) {
      if (err instanceof YggdrasilError) {
        return reply.status(err.statusCode).send({
          error: err.error,
          errorMessage: err.errorMessage,
        });
      }
      throw err;
    }
  });

  app.post("/authserver/validate", async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const valid = await yggdrasilService.validate({
      accessToken: typeof body.accessToken === "string" ? body.accessToken : undefined,
      clientToken: typeof body.clientToken === "string" ? body.clientToken : undefined,
    });
    if (!valid) {
      return reply.status(403).send({
        error: "ForbiddenOperationException",
        errorMessage: "Invalid token.",
      });
    }
    return reply.status(204).send();
  });

  app.post("/authserver/invalidate", async (request, reply) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    await yggdrasilService.invalidate({
      accessToken: typeof body.accessToken === "string" ? body.accessToken : undefined,
      clientToken: typeof body.clientToken === "string" ? body.clientToken : undefined,
    });
    return reply.status(204).send();
  });

  app.post("/sessionserver/session/minecraft/join", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      await yggdrasilService.joinServer({
        accessToken: typeof body.accessToken === "string" ? body.accessToken : undefined,
        selectedProfile: typeof body.selectedProfile === "string" ? body.selectedProfile : undefined,
        serverId: typeof body.serverId === "string" ? body.serverId : undefined,
      });
      return reply.status(204).send();
    } catch (err) {
      if (err instanceof YggdrasilError) {
        return reply.status(err.statusCode).send({
          error: err.error,
          errorMessage: err.errorMessage,
        });
      }
      throw err;
    }
  });

  app.get("/sessionserver/session/minecraft/hasJoined", async (request, reply) => {
    const query = (request.query ?? {}) as Record<string, unknown>;
    const profile = await yggdrasilService.hasJoined({
      username: typeof query.username === "string" ? query.username : undefined,
      serverId: typeof query.serverId === "string" ? query.serverId : undefined,
      ip: typeof query.ip === "string" ? query.ip : undefined,
    });
    if (!profile) {
      return reply.status(204).send();
    }
    return reply.status(200).send(profile);
  });

  app.get("/sessionserver/session/minecraft/profile/:uuid", async (request, reply) => {
    const params = request.params as { uuid: string };
    const query = (request.query ?? {}) as Record<string, unknown>;
    // Yggdrasil spec: signature is included only when unsigned=false
    const signed = query.unsigned === "false";
    const profile = await yggdrasilService.getProfileByUuid(params.uuid, signed);
    if (!profile) {
      return reply.status(204).send();
    }
    return reply.status(200).send(profile);
  });

  app.post("/api/profiles/minecraft", async (request, reply) => {
    if (!Array.isArray(request.body)) {
      return reply.status(400).send({
        error: "IllegalArgumentException",
        errorMessage: "Body must be an array of usernames",
      });
    }
    const names = request.body.filter((n): n is string => typeof n === "string");
    if (names.length > 100) {
      return reply.status(400).send({
        error: "IllegalArgumentException",
        errorMessage: "Cannot query more than 100 profiles at once",
      });
    }
    const profiles = await yggdrasilService.lookupProfilesByUsernames(names);
    return reply.status(200).send(profiles);
  });
}

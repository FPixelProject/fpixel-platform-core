import type { FastifyInstance } from "fastify";
import { AuthService, HttpError } from "./auth.service.js";

export function registerAuthRoutes(app: FastifyInstance, authService: AuthService): void {
  app.post("/auth/register", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await authService.register({
        username: typeof body.username === "string" ? body.username : undefined,
        email: typeof body.email === "string" ? body.email : undefined,
        password: typeof body.password === "string" ? body.password : undefined,
        device_id: typeof body.device_id === "string" ? body.device_id : undefined,
        os: typeof body.os === "string" ? body.os : undefined,
      });
      return reply.status(201).send(result);
    } catch (err) {
      if (err instanceof HttpError) {
        if (err.headers) {
          reply.headers(err.headers);
        }
        return reply.status(err.statusCode).send({
          error: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        });
      }
      throw err;
    }
  });

  app.post("/auth/login", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await authService.login({
        identifier: typeof body.identifier === "string" ? body.identifier : undefined,
        email: typeof body.email === "string" ? body.email : undefined,
        username: typeof body.username === "string" ? body.username : undefined,
        password: typeof body.password === "string" ? body.password : undefined,
        device_id: typeof body.device_id === "string" ? body.device_id : undefined,
        os: typeof body.os === "string" ? body.os : undefined,
        clientIp: request.ip || "127.0.0.1",
      });
      return reply.status(200).send(result);
    } catch (err) {
      if (err instanceof HttpError) {
        if (err.headers) {
          reply.headers(err.headers);
        }
        return reply.status(err.statusCode).send({
          error: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        });
      }
      throw err;
    }
  });

  app.post("/auth/refresh", async (request, reply) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const result = await authService.refresh({
        refresh_token: typeof body.refresh_token === "string" ? body.refresh_token : undefined,
        device_id: typeof body.device_id === "string" ? body.device_id : undefined,
        os: typeof body.os === "string" ? body.os : undefined,
      });
      return reply.status(200).send(result);
    } catch (err) {
      if (err instanceof HttpError) {
        return reply.status(err.statusCode).send({
          error: err.code,
          message: err.message,
        });
      }
      throw err;
    }
  });
}

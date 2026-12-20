import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { HttpError } from "../auth/auth.service.js";
import { SkinsService } from "./skins.service.js";

const PNG_HASH_FILE_RE = /^([0-9a-f]{64})\.png$/;

export function registerSkinRoutes(
  app: FastifyInstance,
  skinsService: SkinsService,
  authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>,
): void {
  app.get(
    "/me/skin",
    { preHandler: authenticate },
    async (request, reply) => {
      const authUser = request.authUser!;
      const row = await skinsService.getSkinByUuid(authUser.fpixel_uuid);
      if (!row) {
        return reply.status(200).send({
          skin_model: "classic",
          skin_url: null,
          cape_url: null,
          updated_at: null,
        });
      }
      const updatedAt =
        row.updated_at instanceof Date
          ? row.updated_at.toISOString()
          : new Date(row.updated_at).toISOString();
      return reply.status(200).send({
        skin_model: row.skin_model,
        skin_url: skinsService.buildSkinUrl(row.skin_sha256),
        cape_url: row.cape_sha256 ? skinsService.buildCapeUrl(row.cape_sha256) : null,
        updated_at: updatedAt,
      });
    },
  );

  app.put(
    "/me/skin",
    { preHandler: authenticate },
    async (request, reply) => {
      try {
        const authUser = request.authUser!;
        const body = (request.body ?? {}) as Record<string, unknown>;
        const result = await skinsService.uploadSkin(authUser.fpixel_uuid, {
          skin_png_base64: body.skin_png_base64,
          skin_model: body.skin_model,
          cape_png_base64: body.cape_png_base64,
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
    },
  );

  app.get("/textures/skin/:filename", async (request, reply) => {
    const params = request.params as { filename: string };
    const match = PNG_HASH_FILE_RE.exec(params.filename);
    if (!match) {
      return reply.status(404).send({ error: "TEXTURE_NOT_FOUND" });
    }
    const sha256 = match[1];
    const png = await skinsService.getSkinPngByHash(sha256);
    if (!png) {
      return reply.status(404).send({ error: "TEXTURE_NOT_FOUND" });
    }
    reply.header("Content-Type", "image/png");
    reply.header("Cache-Control", "public, max-age=31536000, immutable");
    reply.header("ETag", `"${sha256}"`);
    return reply.status(200).send(png);
  });

  app.get("/textures/cape/:filename", async (request, reply) => {
    const params = request.params as { filename: string };
    const match = PNG_HASH_FILE_RE.exec(params.filename);
    if (!match) {
      return reply.status(404).send({ error: "TEXTURE_NOT_FOUND" });
    }
    const sha256 = match[1];
    const png = await skinsService.getCapePngByHash(sha256);
    if (!png) {
      return reply.status(404).send({ error: "TEXTURE_NOT_FOUND" });
    }
    reply.header("Content-Type", "image/png");
    reply.header("Cache-Control", "public, max-age=31536000, immutable");
    reply.header("ETag", `"${sha256}"`);
    return reply.status(200).send(png);
  });
}

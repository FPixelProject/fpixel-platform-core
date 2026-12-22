import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import type { AppConfig } from "./config/env.js";
import { createContractValidators, type ContractValidators } from "./contracts/loader.js";
import type { DatabasePool } from "./db/mariadb.js";
import type { RedisClient } from "./db/redis.js";
import { createAuthenticateGuard } from "./middleware/authenticate.js";
import { registerAuthRoutes } from "./modules/auth/auth.routes.js";
import { AuthService } from "./modules/auth/auth.service.js";
import { registerFriendsRoutes } from "./modules/friends/friends.routes.js";
import { registerPartyRoutes } from "./modules/party/party.routes.js";
import { PresenceStore, registerPresenceRoutes } from "./modules/presence/presence.service.js";
import { GitMapPackagePublisher } from "./modules/maps/map-publisher.js";
import { registerMapsRoutes } from "./modules/maps/maps.routes.js";
import { registerPreferencesRoutes } from "./modules/preferences/preferences.routes.js";
import { registerProfileRoutes } from "./modules/profile/profile.routes.js";
import { registerCloudWorldsRoutes } from "./modules/worlds/cloud-worlds.routes.js";
import { PreferencesService } from "./modules/preferences/preferences.service.js";
import { registerSkinRoutes } from "./modules/skins/skins.routes.js";
import { SkinsService } from "./modules/skins/skins.service.js";
import { registerYggdrasilRoutes } from "./modules/yggdrasil/yggdrasil.routes.js";
import { YggdrasilService } from "./modules/yggdrasil/yggdrasil.service.js";
import { JwtService } from "./security/jwt.js";
import { RedisRateLimiter } from "./security/rate-limit.js";
import { createYggdrasilKeyPair, type YggdrasilKeyPair } from "./security/yggdrasil-keys.js";
import { createInternalApiKeyGuard } from "./v2-migration/api-key.guard.js";
import { registerV2MigrationRoutes } from "./v2-migration/claim.routes.js";
import { V2ClaimService } from "./v2-migration/claim.service.js";

export interface AppDependencies {
  config: AppConfig;
  db: DatabasePool;
  redis: RedisClient;
  validators?: ContractValidators;
  yggdrasilKeys?: YggdrasilKeyPair;
  logger?: boolean;
}

export function buildApp(deps: AppDependencies): FastifyInstance {
  const app = Fastify({
    logger: deps.logger ?? deps.config.nodeEnv !== "test",
    trustProxy: true,
  });

  app.register(cors, {
    origin: deps.config.cors.origins,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  });

  const validators = deps.validators ?? createContractValidators(deps.config.contractsDir);
  const yggdrasilKeys =
    deps.yggdrasilKeys ?? createYggdrasilKeyPair(deps.config.yggdrasil.privateKeyPem);

  if (yggdrasilKeys.ephemeral && deps.config.nodeEnv !== "test") {
    app.log.warn(
      "YGGDRASIL_PRIVATE_KEY_PEM not set; generated an ephemeral RSA-2048 keypair (configure a persistent key in production)",
    );
  }

  const jwtService = new JwtService(deps.config.jwt, deps.redis);
  const rateLimiter = new RedisRateLimiter(
    deps.redis,
    deps.config.rateLimit.loginMaxAttempts,
    deps.config.rateLimit.loginWindowSeconds,
  );
  const authenticate = createAuthenticateGuard(jwtService);

  const authService = new AuthService(deps.db, jwtService, rateLimiter, validators);
  const skinsService = new SkinsService(deps.db, deps.config.yggdrasil);
  const yggdrasilService = new YggdrasilService(
    deps.db,
    deps.redis,
    yggdrasilKeys,
    deps.config.yggdrasil,
    rateLimiter,
    validators,
    skinsService,
    jwtService,
  );
  const preferencesService = new PreferencesService(deps.db, validators);
  const v2ClaimService = new V2ClaimService(deps.db, validators);
  const internalApiKeyGuard = createInternalApiKeyGuard(deps.config.internalV2.apiKey);

  app.get("/health", async (_request, reply) => {
    try {
      await deps.db.ping();
      const pong = await deps.redis.ping();
      if (pong !== "PONG") {
        throw new Error(`Unexpected Redis PING response: ${pong}`);
      }
      return reply.status(200).send({
        status: "ok",
        service: "fpixel-platform-core",
        contracts_version: "0.1.0",
      });
    } catch (err) {
      app.log.error({ err }, "Healthcheck failed");
      return reply.status(503).send({
        status: "degraded",
        error: "DEPENDENCY_UNAVAILABLE",
      });
    }
  });

  registerAuthRoutes(app, authService);
  registerYggdrasilRoutes(app, yggdrasilService);
  registerPreferencesRoutes(app, preferencesService, authenticate);
  registerProfileRoutes(app, deps.db, authenticate);
  registerCloudWorldsRoutes(
    app,
    deps.db,
    deps.redis,
    authenticate,
    deps.config.serverEngineUrl,
    deps.config.velocityProxy,
  );
  const presenceStore = new PresenceStore(deps.redis);
  registerPresenceRoutes(app, presenceStore, authenticate);
  registerFriendsRoutes(app, deps.db, authenticate, presenceStore);
  registerPartyRoutes(app, deps.db, deps.redis, authenticate, presenceStore);
  const mapPublisher = deps.config.playerMaps.repoDir
    ? new GitMapPackagePublisher({
        repoDir: deps.config.playerMaps.repoDir,
        cloudWorldsDir: deps.config.playerMaps.cloudWorldsDir,
        autoPush: deps.config.playerMaps.autoPush,
      })
    : undefined;
  registerMapsRoutes(app, deps.db, authenticate, internalApiKeyGuard, mapPublisher);
  registerSkinRoutes(app, skinsService, authenticate);
  registerV2MigrationRoutes(app, v2ClaimService, internalApiKeyGuard);

  return app;
}

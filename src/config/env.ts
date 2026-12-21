import "dotenv/config";

export const DEFAULT_CORS_ORIGINS = [
  "http://localhost:1420",
  "http://127.0.0.1:1420",
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost",
] as const;

export interface AppConfig {
  nodeEnv: string;
  host: string;
  port: number;
  logLevel: string;
  contractsDir?: string;
  cors: {
    origins: string[];
  };
  mariadb: {
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
    connectionLimit: number;
  };
  redis: {
    host: string;
    port: number;
    password?: string;
  };
  jwt: {
    secret: string;
    issuer: string;
    accessTtlSeconds: number;
    refreshTtlSeconds: number;
  };
  rateLimit: {
    loginMaxAttempts: number;
    loginWindowSeconds: number;
  };
  yggdrasil: {
    serverName: string;
    homepage: string;
    skinDomains: string[];
    textureBaseUrl: string;
    tokenTtlSeconds: number;
    joinTtlSeconds: number;
    privateKeyPem?: string;
  };
  internalV2: {
    apiKey?: string;
  };
  velocityProxy: {
    controlUrl: string;
    publicAddress: string;
    internalApiKey?: string;
  };
  serverEngineUrl: string;
  playerMaps: {
    repoDir: string;
    cloudWorldsDir: string;
    autoPush: boolean;
  };
}

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Environment variable ${name} must be a positive integer`);
  }
  return parsed;
}

function strEnv(name: string, fallback: string): string {
  const raw = process.env[name];
  return raw !== undefined && raw.trim() !== "" ? raw.trim() : fallback;
}

export function loadConfig(): AppConfig {
  const jwtSecret = strEnv(
    "JWT_SECRET",
    "dev_only_insecure_secret_change_me_at_least_32_bytes",
  );
  if (jwtSecret.length < 32) {
    throw new Error("JWT_SECRET must be at least 32 characters long");
  }

  const rawPrivateKey = process.env.YGGDRASIL_PRIVATE_KEY_PEM?.trim();
  const corsOriginsRaw = process.env.CORS_ORIGINS?.trim();
  const corsOrigins = corsOriginsRaw
    ? corsOriginsRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [...DEFAULT_CORS_ORIGINS];

  return {
    nodeEnv: strEnv("NODE_ENV", "development"),
    host: strEnv("HOST", "0.0.0.0"),
    port: intEnv("PORT", 3000),
    logLevel: strEnv("LOG_LEVEL", "info"),
    contractsDir: process.env.CONTRACTS_DIR?.trim() || undefined,
    cors: {
      origins: corsOrigins,
    },
    mariadb: {
      host: strEnv("MARIADB_HOST", "127.0.0.1"),
      port: intEnv("MARIADB_PORT", 3306),
      database: strEnv("MARIADB_DATABASE", "fpixel_core"),
      user: strEnv("MARIADB_USER", "fpixel"),
      password: process.env.MARIADB_PASSWORD ?? "",
      connectionLimit: intEnv("MARIADB_POOL_LIMIT", 10),
    },
    redis: {
      host: strEnv("REDIS_HOST", "127.0.0.1"),
      port: intEnv("REDIS_PORT", 6379),
      password: process.env.REDIS_PASSWORD?.trim() || undefined,
    },
    jwt: {
      secret: jwtSecret,
      issuer: strEnv("JWT_ISSUER", "fpixel-platform-core"),
      accessTtlSeconds: intEnv("JWT_ACCESS_TTL_SECONDS", 900),
      refreshTtlSeconds: intEnv("JWT_REFRESH_TTL_SECONDS", 2_592_000),
    },
    rateLimit: {
      loginMaxAttempts: intEnv("LOGIN_RATE_LIMIT_MAX", 10),
      loginWindowSeconds: intEnv("LOGIN_RATE_LIMIT_WINDOW_SECONDS", 900),
    },
    yggdrasil: {
      serverName: strEnv("YGGDRASIL_SERVER_NAME", "FPixel v3"),
      homepage: strEnv("YGGDRASIL_HOMEPAGE", "https://fpixel.net"),
      skinDomains: strEnv("YGGDRASIL_SKIN_DOMAINS", "textures.fpixel.net,localhost")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      textureBaseUrl: strEnv("YGGDRASIL_TEXTURE_BASE_URL", "https://textures.fpixel.net").replace(
        /\/+$/,
        "",
      ),
      tokenTtlSeconds: intEnv("YGGDRASIL_TOKEN_TTL_SECONDS", 604_800),
      joinTtlSeconds: intEnv("YGGDRASIL_JOIN_TTL_SECONDS", 30),
      privateKeyPem: rawPrivateKey ? rawPrivateKey.replace(/\\n/g, "\n") : undefined,
    },
    internalV2: {
      apiKey: process.env.INTERNAL_V2_API_KEY?.trim() || undefined,
    },
    velocityProxy: {
      controlUrl: (process.env.VELOCITY_PROXY_CONTROL_URL?.trim() || "").replace(/\/+$/, ""),
      publicAddress: process.env.VELOCITY_PUBLIC_ADDRESS?.trim() || "",
      internalApiKey: process.env.INTERNAL_V2_API_KEY?.trim() || undefined,
    },
    serverEngineUrl: strEnv("SERVER_ENGINE_URL", "http://fpixel-local-server-engine:3001").replace(
      /\/+$/,
      "",
    ),
    playerMaps: {
      repoDir: process.env.PLAYER_MAPS_REPO_DIR?.trim() || "",
      cloudWorldsDir: process.env.CLOUD_WORLDS_STORAGE_DIR?.trim() || "",
      autoPush: !["0", "false", "no", "off"].includes(
        (process.env.PLAYER_MAPS_AUTO_PUSH ?? "true").trim().toLowerCase(),
      ),
    },
  };
}

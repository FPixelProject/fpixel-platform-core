import { Redis } from "ioredis";
import type { AppConfig } from "../config/env.js";

export interface RedisClient {
  get(key: string): Promise<string | null>;
  getdel?(key: string): Promise<string | null>;
  set(key: string, value: string, expiryMode?: "EX", ttlSeconds?: number): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  ttl(key: string): Promise<number>;
  ping(): Promise<string>;
  quit(): Promise<unknown>;
}

export function createRedisClient(config: AppConfig["redis"]): RedisClient {
  const client = new Redis({
    host: config.host,
    port: config.port,
    password: config.password,
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
  });

  return {
    get: (key) => client.get(key),
    getdel: (key) => client.getdel(key),
    set: (key, value, expiryMode, ttlSeconds) =>
      expiryMode === "EX" && ttlSeconds !== undefined
        ? client.set(key, value, "EX", ttlSeconds)
        : client.set(key, value),
    del: (...keys) => client.del(...keys),
    incr: (key) => client.incr(key),
    expire: (key, seconds) => client.expire(key, seconds),
    ttl: (key) => client.ttl(key),
    ping: () => client.ping(),
    quit: () => client.quit(),
  };
}

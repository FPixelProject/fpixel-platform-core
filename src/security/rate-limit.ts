import type { RedisClient } from "../db/redis.js";

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export class RedisRateLimiter {
  constructor(
    private readonly redis: RedisClient,
    private readonly maxAttempts: number,
    private readonly windowSeconds: number,
  ) {}

  async consume(keys: string[]): Promise<RateLimitDecision> {
    let worstRemaining = this.maxAttempts;
    let worstRetryAfter = 0;
    let blocked = false;

    for (const key of keys) {
      const count = await this.redis.incr(key);
      if (count === 1) {
        await this.redis.expire(key, this.windowSeconds);
      }
      const ttl = await this.redis.ttl(key);
      const retryAfter = ttl > 0 ? ttl : this.windowSeconds;

      if (count > this.maxAttempts) {
        blocked = true;
        worstRemaining = 0;
        worstRetryAfter = Math.max(worstRetryAfter, retryAfter);
      } else {
        worstRemaining = Math.min(worstRemaining, Math.max(0, this.maxAttempts - count));
      }
    }

    return {
      allowed: !blocked,
      remaining: worstRemaining,
      retryAfterSeconds: blocked ? worstRetryAfter : 0,
    };
  }

  async reset(keys: string[]): Promise<void> {
    if (keys.length > 0) {
      await this.redis.del(...keys);
    }
  }
}

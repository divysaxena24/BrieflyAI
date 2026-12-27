/**
 * Server-only Upstash Redis client (singleton).
 *
 * Uses `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` from the
 * server environment. Never exposes credentials to the client or logs them.
 */

import { Redis } from "@upstash/redis";

const globalForRedis = globalThis as unknown as {
  _upstashRedis?: Redis;
  _upstashRedisSignature?: string;
};

/** Whether both required Upstash REST environment variables are present. */
export function isRedisConfigured(): boolean {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  return Boolean(url && token);
}

/**
 * Returns the lazily created singleton Upstash Redis client, or `null` when
 * Upstash credentials are not configured.
 */
export function getRedisClient(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (!url || !token) {
    return null;
  }

  const signature = `${url}:${token.length}`;
  if (globalForRedis._upstashRedis && globalForRedis._upstashRedisSignature !== signature) {
    globalForRedis._upstashRedis = undefined;
  }

  if (!globalForRedis._upstashRedis) {
    globalForRedis._upstashRedis = new Redis({ url, token });
    globalForRedis._upstashRedisSignature = signature;
  }

  return globalForRedis._upstashRedis;
}


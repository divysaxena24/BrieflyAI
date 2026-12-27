/**
 * Distributed Redis-based rate limiting using Upstash Redis + `@upstash/ratelimit`.
 *
 * - Uses atomic sliding-window counters per `(operation, identifier)`.
 * - Authenticated users are identified by their Clerk `userId` (`user:<id>`).
 * - Unauthenticated requests fall back to client IP (`ip:<address>`).
 * - Explicit failure policy:
 *   - `ai` and `rag` are **fail-closed** when Redis is configured and errors
 *     (or when Redis is missing in production), protecting expensive Groq calls.
 *   - Integration & general APIs are **fail-open** to preserve availability.
 */

import { Ratelimit } from "@upstash/ratelimit";
import { NextResponse } from "next/server";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { getRedisClient, isRedisConfigured } from "@/lib/redis";

export type RateLimitOperation =
  | "ai"
  | "rag"
  | "gmail"
  | "calendar"
  | "drive"
  | "github"
  | "general";

export interface RateLimitPolicy {
  readonly limit: number;
  readonly window: `${number} ${"s" | "m" | "h" | "d"}`;
  readonly windowSeconds: number;
  readonly failClosed: boolean;
  readonly label: string;
}

export const RATE_LIMIT_POLICIES: Record<RateLimitOperation, RateLimitPolicy> = {
  ai: {
    limit: 30,
    window: "1 m",
    windowSeconds: 60,
    failClosed: true,
    label: "AI Chat",
  },
  rag: {
    limit: 30,
    window: "1 m",
    windowSeconds: 60,
    failClosed: true,
    label: "RAG retrieval",
  },
  gmail: {
    limit: 20,
    window: "1 m",
    windowSeconds: 60,
    failClosed: false,
    label: "Gmail operations",
  },
  calendar: {
    limit: 20,
    window: "1 m",
    windowSeconds: 60,
    failClosed: false,
    label: "Calendar operations",
  },
  drive: {
    limit: 20,
    window: "1 m",
    windowSeconds: 60,
    failClosed: false,
    label: "Drive operations",
  },
  github: {
    limit: 20,
    window: "1 m",
    windowSeconds: 60,
    failClosed: false,
    label: "GitHub operations",
  },
  general: {
    limit: 60,
    window: "1 m",
    windowSeconds: 60,
    failClosed: false,
    label: "API requests",
  },
};

export interface RateLimitResult {
  allowed: boolean;
  operation: RateLimitOperation;
  limit: number;
  remaining: number;
  /** Unix epoch timestamp in milliseconds when the window resets. */
  reset: number;
  /** Seconds until the client should retry (0 when allowed). */
  retryAfterSeconds: number;
  /** True when the check bypassed Redis due to outage/missing config. */
  degraded: boolean;
}

/** HTTP 429 error carrying structured retry metadata and headers. */
export class RateLimitError extends AppError {
  public readonly retryAfterSeconds: number;
  public readonly limit: number;
  public readonly remaining: number;
  public readonly reset: number;
  public readonly operation: RateLimitOperation;

  constructor(result: RateLimitResult) {
    const label = RATE_LIMIT_POLICIES[result.operation].label;
    super(
      `Too many ${label.toLowerCase()}. Please retry in ${result.retryAfterSeconds}s.`,
      429,
      "rate_limited",
      {
        operation: result.operation,
        limit: result.limit,
        remaining: result.remaining,
        reset: result.reset,
        retryAfterSeconds: result.retryAfterSeconds,
      },
    );
    this.operation = result.operation;
    this.limit = result.limit;
    this.remaining = result.remaining;
    this.reset = result.reset;
    this.retryAfterSeconds = result.retryAfterSeconds;
  }

  toHeaders(): Record<string, string> {
    return buildRateLimitHeaders(this);
  }
}

export function buildRateLimitHeaders(
  result: Pick<RateLimitResult, "limit" | "remaining" | "reset" | "retryAfterSeconds">,
): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(result.limit),
    "X-RateLimit-Remaining": String(Math.max(0, result.remaining)),
    "X-RateLimit-Reset": String(Math.ceil(result.reset / 1000)),
  };
  if (result.retryAfterSeconds > 0) {
    headers["Retry-After"] = String(result.retryAfterSeconds);
  }
  return headers;
}

export function applyRateLimitHeaders<T extends NextResponse>(
  response: T,
  result: RateLimitResult,
): T {
  const headers = buildRateLimitHeaders(result);
  for (const [key, value] of Object.entries(headers)) {
    response.headers.set(key, value);
  }
  return response;
}

const globalForLimiters = globalThis as unknown as {
  _upstashLimiters?: Map<string, Ratelimit>;
  _upstashLimitersRedis?: unknown;
};

function getLimiter(operation: RateLimitOperation): Ratelimit | null {
  const redis = getRedisClient();
  if (!redis) return null;

  if (!globalForLimiters._upstashLimiters || globalForLimiters._upstashLimitersRedis !== redis) {
    globalForLimiters._upstashLimiters = new Map<string, Ratelimit>();
    globalForLimiters._upstashLimitersRedis = redis;
  }

  const cached = globalForLimiters._upstashLimiters.get(operation);
  if (cached) return cached;

  const policy = RATE_LIMIT_POLICIES[operation];
  const limiter = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(policy.limit, policy.window),
    prefix: `briefly:rl:${operation}`,
    analytics: false,
  });
  globalForLimiters._upstashLimiters.set(operation, limiter);
  return limiter;
}

/** Extract best-effort client IP for unauthenticated rate limiting. */
export function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  return "unknown";
}

/** Build a stable per-user or per-IP identifier. */
export function getRateLimitIdentifier(request: Request, userId?: string | null): string {
  const cleanUserId = userId?.trim();
  if (cleanUserId) return `user:${cleanUserId}`;
  return `ip:${getClientIp(request)}`;
}

/**
 * Evaluate the rate limit for `(operation, identifier)` without throwing.
 * Handles missing Redis credentials and runtime Redis failures explicitly.
 */
export async function checkRateLimit(
  operation: RateLimitOperation,
  identifier: string,
): Promise<RateLimitResult> {
  const policy = RATE_LIMIT_POLICIES[operation];
  const configured = isRedisConfigured();
  const limiter = getLimiter(operation);

  if (!configured || !limiter) {
    if (policy.failClosed && process.env.NODE_ENV === "production") {
      logger.error("RateLimit: Redis unavailable in production for fail-closed operation", {
        operation,
      });
      throw new AppError(
        "Service temporarily unavailable. Please try again shortly.",
        503,
        "rate_limit_unavailable",
      );
    }
    logger.warn("RateLimit: Upstash Redis not configured; allowing request", { operation });
    return {
      allowed: true,
      operation,
      limit: policy.limit,
      remaining: policy.limit,
      reset: Date.now() + policy.windowSeconds * 1000,
      retryAfterSeconds: 0,
      degraded: true,
    };
  }

  try {
    const res = await limiter.limit(identifier);
    const retryAfterSeconds = res.success
      ? 0
      : Math.max(1, Math.ceil((res.reset - Date.now()) / 1000));

    return {
      allowed: res.success,
      operation,
      limit: res.limit,
      remaining: res.remaining,
      reset: res.reset,
      retryAfterSeconds,
      degraded: false,
    };
  } catch (err) {
    logger.error("RateLimit: Redis error during limit check", {
      operation,
      failClosed: policy.failClosed,
      error: err instanceof Error ? err.message : String(err),
    });

    if (policy.failClosed) {
      throw new AppError(
        "Rate limit service unavailable. Please try again shortly.",
        503,
        "rate_limit_unavailable",
      );
    }

    return {
      allowed: true,
      operation,
      limit: policy.limit,
      remaining: policy.limit,
      reset: Date.now() + policy.windowSeconds * 1000,
      retryAfterSeconds: 0,
      degraded: true,
    };
  }
}

/**
 * Enforce rate limit for a request + operation. Throws `RateLimitError` (429)
 * when exceeded, or `AppError` (503) when a fail-closed limiter hits a Redis outage.
 */
export async function enforceRateLimit(
  request: Request,
  operation: RateLimitOperation,
  userId?: string | null,
): Promise<RateLimitResult> {
  const identifier = getRateLimitIdentifier(request, userId);
  const result = await checkRateLimit(operation, identifier);
  if (!result.allowed) {
    throw new RateLimitError(result);
  }
  return result;
}


import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// In-memory sliding-window mock simulating atomic Upstash Redis counters
const counters = vi.hoisted(() => {
  const buckets = new Map<string, { count: number; reset: number }>();
  let failNext: Error | null = null;
  let nowOffsetMs = 0;

  return {
    buckets,
    setFail(err: Error | null) {
      failNext = err;
    },
    advanceMs(ms: number) {
      nowOffsetMs += ms;
    },
    reset() {
      buckets.clear();
      failNext = null;
      nowOffsetMs = 0;
    },
    limit(prefix: string, limit: number, identifier: string) {
      if (failNext) {
        const err = failNext;
        failNext = null;
        return Promise.reject(err);
      }
      const now = Date.now() + nowOffsetMs;
      const key = `${prefix}:${identifier}`;
      let entry = buckets.get(key);
      if (!entry || now >= entry.reset) {
        entry = { count: 0, reset: now + 60_000 };
        buckets.set(key, entry);
      }
      entry.count += 1;
      const allowed = entry.count <= limit;
      return Promise.resolve({
        success: allowed,
        limit,
        remaining: Math.max(0, limit - entry.count),
        reset: entry.reset,
        pending: Promise.resolve(),
      });
    },
  };
});

vi.mock("@/lib/redis", () => ({
  isRedisConfigured: () => Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN),
  getRedisClient: () =>
    process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN ? { mock: true } : null,
}));

vi.mock("@upstash/ratelimit", () => {
  class MockRatelimit {
    private prefix: string;
    private max: number;
    constructor(opts: { prefix: string; limiter: { max: number } }) {
      this.prefix = opts.prefix;
      this.max = opts.limiter.max;
    }
    static slidingWindow(max: number) {
      return { max };
    }
    limit(identifier: string) {
      return counters.limit(this.prefix, this.max, identifier);
    }
  }
  return { Ratelimit: MockRatelimit };
});

import {
  buildRateLimitHeaders,
  checkRateLimit,
  enforceRateLimit,
  getClientIp,
  getRateLimitIdentifier,
  RATE_LIMIT_POLICIES,
  RateLimitError,
} from "@/lib/rate-limit";

describe("Redis rate limiting", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      UPSTASH_REDIS_REST_URL: "https://example.upstash.io",
      UPSTASH_REDIS_REST_TOKEN: "test-token",
    };
    counters.reset();
    // Reset cached limiter instances between tests
    const g = globalThis as unknown as { _upstashLimiters?: Map<string, unknown> };
    g._upstashLimiters = undefined;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("matches the configured initial limits for all operations", () => {
    expect(RATE_LIMIT_POLICIES.ai.limit).toBe(30);
    expect(RATE_LIMIT_POLICIES.rag.limit).toBe(30);
    expect(RATE_LIMIT_POLICIES.gmail.limit).toBe(20);
    expect(RATE_LIMIT_POLICIES.calendar.limit).toBe(20);
    expect(RATE_LIMIT_POLICIES.drive.limit).toBe(20);
    expect(RATE_LIMIT_POLICIES.github.limit).toBe(20);
    expect(RATE_LIMIT_POLICIES.general.limit).toBe(60);
  });

  it("allows normal requests and blocks once limit is exceeded with 429 + Retry-After", async () => {
    const req = new Request("http://localhost:3000/api/gmail");
    for (let i = 0; i < 20; i++) {
      const res = await enforceRateLimit(req, "gmail", "user_1");
      expect(res.allowed).toBe(true);
    }

    await expect(enforceRateLimit(req, "gmail", "user_1")).rejects.toBeInstanceOf(RateLimitError);

    try {
      await enforceRateLimit(req, "gmail", "user_1");
    } catch (err) {
      expect(err).toBeInstanceOf(RateLimitError);
      const rlErr = err as RateLimitError;
      expect(rlErr.status).toBe(429);
      const headers = rlErr.toHeaders();
      expect(Number(headers["Retry-After"])).toBeGreaterThan(0);
      expect(headers["X-RateLimit-Limit"]).toBe("20");
      expect(headers["X-RateLimit-Remaining"]).toBe("0");
    }
  });

  it("isolates counters per user and per operation", async () => {
    const req = new Request("http://localhost:3000/api/gmail");
    for (let i = 0; i < 20; i++) {
      await enforceRateLimit(req, "gmail", "user_a");
    }
    // user_a is blocked on gmail
    await expect(enforceRateLimit(req, "gmail", "user_a")).rejects.toBeInstanceOf(RateLimitError);
    // user_b is unaffected on gmail
    expect((await enforceRateLimit(req, "gmail", "user_b")).allowed).toBe(true);
    // user_a is unaffected on calendar
    expect((await enforceRateLimit(req, "calendar", "user_a")).allowed).toBe(true);
  });

  it("handles concurrent requests atomically", async () => {
    const req = new Request("http://localhost:3000/api/ai");
    const attempts = await Promise.all(
      Array.from({ length: 35 }, () => checkRateLimit("ai", getRateLimitIdentifier(req, "user_conc"))),
    );
    const allowed = attempts.filter((r) => r.allowed).length;
    const blocked = attempts.filter((r) => !r.allowed).length;
    expect(allowed).toBe(30);
    expect(blocked).toBe(5);
  });

  it("resets counters after window expiration", async () => {
    for (let i = 0; i < 20; i++) {
      expect((await checkRateLimit("drive", "user:expire")).allowed).toBe(true);
    }
    expect((await checkRateLimit("drive", "user:expire")).allowed).toBe(false);

    counters.advanceMs(61_000);
    expect((await checkRateLimit("drive", "user:expire")).allowed).toBe(true);
  });

  it("fails closed (503) for AI and RAG when Redis fails", async () => {
    counters.setFail(new Error("Redis connection refused"));
    await expect(checkRateLimit("ai", "user:1")).rejects.toMatchObject({
      status: 503,
      code: "rate_limit_unavailable",
    });

    counters.setFail(new Error("Redis timeout"));
    await expect(checkRateLimit("rag", "user:1")).rejects.toMatchObject({
      status: 503,
      code: "rate_limit_unavailable",
    });
  });

  it("fails open for integration and general APIs when Redis fails", async () => {
    counters.setFail(new Error("Redis down"));
    const res = await checkRateLimit("gmail", "user:1");
    expect(res.allowed).toBe(true);
    expect(res.degraded).toBe(true);

    counters.setFail(new Error("Redis down"));
    const gen = await checkRateLimit("general", "ip:1.2.3.4");
    expect(gen.allowed).toBe(true);
    expect(gen.degraded).toBe(true);
  });

  it("extracts client IP for unauthenticated requests", () => {
    const req1 = new Request("http://localhost:3000/api/ai", {
      headers: { "x-forwarded-for": "203.0.113.10, 10.0.0.1" },
    });
    expect(getClientIp(req1)).toBe("203.0.113.10");
    expect(getRateLimitIdentifier(req1, null)).toBe("ip:203.0.113.10");
    expect(getRateLimitIdentifier(req1, "user_xyz")).toBe("user:user_xyz");

    const headers = buildRateLimitHeaders({
      limit: 30,
      remaining: 0,
      reset: Date.now() + 30_000,
      retryAfterSeconds: 30,
    });
    expect(headers["Retry-After"]).toBe("30");
  });
});


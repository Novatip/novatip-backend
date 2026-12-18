/**
 * __tests__/analytics/export-rate-limit-per-creator.test.ts
 *
 * Regression test for #385: GET /analytics/export is documented as a
 * per-user cap (config.ts's CSV_EXPORT_RATE_LIMIT comment), but had no
 * keyGenerator, so @fastify/rate-limit fell back to keying by request.ip.
 * Two creators behind the same IP shared one budget, and one creator
 * switching IPs got a budget per IP instead of one account-wide budget.
 */

import { jest } from "@jest/globals";
import Fastify, { type FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";
import { Readable } from "node:stream";
import { createRateLimitRedisMock } from "../helpers/rate-limit-redis.helper.js";

process.env["DATABASE_URL"] ??= "postgresql://localhost:5432/test";
process.env["JWT_SECRET"] ??= "test-secret-at-least-32-chars-long-123456";
process.env["TIP_SPLITTER_CONTRACT_ID"] ??= `C${"A".repeat(55)}`;

const GLOBAL_MAX = 100;

const rateLimitRedis = createRateLimitRedisMock();

jest.unstable_mockModule("../../db.js", () => ({
  db: {
    creator: {
      findUnique: jest.fn(async () => ({ slug: "alice" })),
    },
  },
  disconnectDb: async (): Promise<void> => undefined,
}));

jest.unstable_mockModule("../../redis.js", () => ({
  redis: rateLimitRedis.redis,
  cacheGet: async (): Promise<null> => null,
  cacheSet: async (): Promise<void> => undefined,
  cacheInvalidate: async (): Promise<void> => undefined,
}));

jest.unstable_mockModule("../../modules/analytics/analytics.service.js", () => ({
  getTotals: jest.fn(),
  getTimeSeries: jest.fn(),
  getTopSupporters: jest.fn(),
  getRecentTips: jest.fn(),
  getCollaboratorEarnings: jest.fn(),
  RECENT_TIPS_DEFAULT_LIMIT: 20,
  RECENT_TIPS_MAX_LIMIT: 100,
  tipHistoryCsvStream: jest.fn(() => Readable.from(["txHash,from,amount\n"])),
}));

const { config } = await import("../../config.js");
const { analyticsRoutes } =
  await import("../../modules/analytics/analytics.routes.js");

describe("CSV export rate limit is keyed per creator (#385)", () => {
  let app: FastifyInstance;
  const csvLimit = config.rateLimits.csvExport;

  beforeEach(async () => {
    jest.clearAllMocks();
    rateLimitRedis.clear();

    app = Fastify();
    app.decorateRequest("user", null);
    // Each injected request names which creator it is via a test-only
    // header, standing in for whatever the JWT would have carried.
    app.decorate("authenticate", async (request) => {
      request.user = {
        sub: (request.headers["x-test-sub"] as string) ?? "creator_1",
        wallet: "GWALLET",
        slug: "alice",
      };
    });
    await app.register(rateLimit, {
      max: GLOBAL_MAX,
      timeWindow: "1 minute",
      redis: rateLimitRedis.redis,
    });
    await app.register(analyticsRoutes, { prefix: "/analytics" });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  function exportAs(sub: string, remoteAddress = "203.0.113.1") {
    return app.inject({
      method: "GET",
      url: "/analytics/export",
      headers: { "x-test-sub": sub },
      remoteAddress,
    });
  }

  it("gives two creators behind the same IP their own budget", async () => {
    // Exhaust creator_1's budget, from one IP.
    for (let i = 0; i < csvLimit; i++) {
      expect((await exportAs("creator_1", "203.0.113.1")).statusCode).toBe(200);
    }
    expect((await exportAs("creator_1", "203.0.113.1")).statusCode).toBe(429);

    // creator_2, same IP, is untouched.
    expect((await exportAs("creator_2", "203.0.113.1")).statusCode).toBe(200);
  });

  it("keeps one creator to a single budget across different IPs", async () => {
    for (let i = 0; i < csvLimit; i++) {
      expect((await exportAs("creator_1", "203.0.113.1")).statusCode).toBe(200);
    }
    expect((await exportAs("creator_1", "203.0.113.1")).statusCode).toBe(429);

    // Same creator, a different IP: still the same, already-exhausted budget.
    expect((await exportAs("creator_1", "198.51.100.7")).statusCode).toBe(429);
  });
});

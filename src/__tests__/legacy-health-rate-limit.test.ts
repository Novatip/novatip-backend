/**
 * __tests__/legacy-health-rate-limit.test.ts
 *
 * Regression test for #383:
 * The legacy GET /health route in server.ts, kept for backward compatibility
 * alongside /health/live, must stay exempt from the global rate limiter too.
 * Built against the full server (not just the healthRoutes sub-plugin), since
 * the exemption lives on the route server.ts registers directly.
 */

import { jest } from "@jest/globals";
import { createRateLimitRedisMock } from "./helpers/rate-limit-redis.helper.js";

process.env["DATABASE_URL"] ??= "postgresql://user:pass@localhost:5432/test";
process.env["JWT_SECRET"] ??= "test-secret-at-least-32-chars-long-123456";
process.env["TIP_SPLITTER_CONTRACT_ID"] ??= `C${"A".repeat(55)}`;
process.env["RATE_LIMIT_MAX"] = "2";
process.env["RATE_LIMIT_WINDOW"] = "1 minute";

const rateLimitRedis = createRateLimitRedisMock();

jest.unstable_mockModule("../redis.js", () => ({
  redis: rateLimitRedis.redis,
  cacheGet: jest.fn(async () => null),
  cacheSet: jest.fn(async () => undefined),
  cacheInvalidate: jest.fn(async () => undefined),
  disconnectRedis: async (): Promise<void> => undefined,
}));

jest.unstable_mockModule("../db.js", () => ({
  db: {},
  disconnectDb: async (): Promise<void> => undefined,
}));

const { config } = await import("../config.js");
const { buildServer } = await import("../server.js");

describe("legacy GET /health rate limit exemption (#383)", () => {
  beforeEach(() => {
    rateLimitRedis.clear();
  });

  it("serves more than RATE_LIMIT_MAX requests to /health with 200s", async () => {
    const server = await buildServer();
    try {
      const requests = config.rateLimits.global.max + 3;
      for (let i = 0; i < requests; i++) {
        const response = await server.inject({ method: "GET", url: "/api/v1/health" });
        expect(response.statusCode).toBe(200);
      }
      expect(rateLimitRedis.calls).toHaveLength(0);
    } finally {
      await server.close();
    }
  });
});

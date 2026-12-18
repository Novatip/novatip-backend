/**
 * __tests__/global-rate-limit-error-envelope.test.ts
 *
 * Regression test for #382: a 429 from the global rate limiter registered in
 * server.ts must come back as the app's documented envelope
 * `{ error: { code: "RATE_LIMITED", message } }`, through the real
 * `setErrorHandler`, not @fastify/rate-limit's own default body. Built
 * against the full server, since the envelope depends on that handler.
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

const { buildServer } = await import("../server.js");

describe("global rate limiter error envelope (#382)", () => {
  it("responds to a 429 with { error: { code, message } }, not the plugin's default body", async () => {
    const server = await buildServer();
    try {
      // No route matches, but the global limiter's onRequest hook still
      // counts and rejects the request before routing fails.
      let last;
      for (let i = 0; i < 4; i++) {
        last = await server.inject({ method: "GET", url: "/api/v1/does-not-exist" });
      }

      expect(last!.statusCode).toBe(429);
      const body = last!.json();
      // Not @fastify/rate-limit's own default shape (a flat
      // { statusCode, error, message }, with no error.code to branch on).
      expect(body).toEqual({
        error: {
          code: "RATE_LIMITED",
          message: "Too many requests. Try again in a minute.",
        },
      });
    } finally {
      await server.close();
    }
  });
});

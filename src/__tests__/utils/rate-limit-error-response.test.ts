/**
 * __tests__/utils/rate-limit-error-response.test.ts
 *
 * Regression test for #382: every 429 (the global limiter in server.ts, and
 * the per-route overrides on GET /analytics/export and POST
 * /webhooks/:id/ping) must produce the app's documented error envelope
 * `{ error: { code, message } }`, not @fastify/rate-limit's own default body.
 *
 * `rateLimitErrorResponse` is the one function all three now build their
 * `errorResponseBuilder` from — this pins down the shape it hands back.
 */

import { rateLimitErrorResponse } from "../../utils/rate-limit.js";

describe("rateLimitErrorResponse", () => {
  it("builds an Error carrying the envelope's code, message and a 429 status", () => {
    const built = rateLimitErrorResponse("RATE_LIMITED", "Too many requests.");

    expect(built).toBeInstanceOf(Error);
    expect(built.message).toBe("Too many requests.");
    expect((built as unknown as { statusCode: number }).statusCode).toBe(429);
    expect((built as unknown as { code: string }).code).toBe("RATE_LIMITED");
  });

  it("carries a distinct code per caller, so each route's 429 stays distinguishable", () => {
    const codes = [
      rateLimitErrorResponse("RATE_LIMITED", "global"),
      rateLimitErrorResponse("CSV_EXPORT_RATE_LIMITED", "csv"),
      rateLimitErrorResponse("WEBHOOK_PING_RATE_LIMITED", "ping"),
    ].map((err) => (err as unknown as { code: string }).code);

    expect(new Set(codes).size).toBe(3);
  });
});

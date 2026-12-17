import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { redis } from "../redis.js";

export interface DedicatedRateLimitOptions {
  max: number;
  nameSpace: string;
  code: string;
  message: string;
  hook?: "onRequest" | "preHandler";
  allowList?: (request: FastifyRequest) => boolean | Promise<boolean>;
}

/**
 * A 429 that flows through the app's error handler, producing the documented
 * envelope `{ error: { code, message } }` instead of @fastify/rate-limit's
 * own default body. Passed as an `errorResponseBuilder` — @fastify/rate-limit
 * sends whatever it returns via `reply.send`, and an Error instance there is
 * what routes a response through `setErrorHandler`.
 */
export function rateLimitErrorResponse(code: string, message: string): Error {
  return Object.assign(new Error(message), { statusCode: 429, code });
}

export async function registerDedicatedRateLimit(
  app: FastifyInstance,
  options: DedicatedRateLimitOptions,
): Promise<void> {
  await app.register(rateLimit, {
    global: true,
    max: options.max,
    timeWindow: 60_000,
    hook: options.hook ?? "onRequest",
    ...(redis && { redis }),
    nameSpace: options.nameSpace,
    ...(options.allowList && { allowList: options.allowList }),
    errorResponseBuilder: (_request, _context) =>
      rateLimitErrorResponse(options.code, options.message),
  });
}

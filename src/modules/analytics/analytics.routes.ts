/**
 * analytics.routes.ts
 *
 * All analytics routes are auth-protected — only the creator can see
 * their own dashboard data.
 *
 * GET /api/v1/analytics/totals           — total tips + amount + unique supporters
 * GET /api/v1/analytics/timeseries       — daily breakdown (?days=30)
 * GET /api/v1/analytics/top-supporters   — ranked supporter list (?limit=10)
 * GET /api/v1/analytics/recent           — live feed of recent tips
 *                                          (?limit=20&cursor=<opaque>)
 * GET /api/v1/analytics/collaborators    — per-recipient earnings breakdown
 */

import type {
  FastifyPluginAsync,
  FastifyReply,
  FastifyRequest,
} from "fastify";
import { z } from "zod";
import { config } from "../../config.js";
import { db } from "../../db.js";
import { rateLimitErrorResponse } from "../../utils/rate-limit.js";
import {
  getTotals,
  getTimeSeries,
  getTopSupporters,
  getRecentTips,
  getCollaboratorEarnings,
  RECENT_TIPS_DEFAULT_LIMIT,
  RECENT_TIPS_MAX_LIMIT,
  tipHistoryCsvStream,
} from "./analytics.service.js";

/**
 * Query bounds for the dashboard routes. Exported so they can be unit tested
 * without standing up the server, the same as webhooks.routes.ts's
 * DeliveryQuery/WebhookQuery — they are the endpoints' contract.
 */
export const DaysQuery = z.coerce.number().int().min(1).max(365).default(30);
export const LimitQuery = z.coerce.number().int().min(1).max(100).default(10);

/**
 * The recent feed takes a cursor as well as a limit, so it validates the whole
 * query object rather than a single field.
 *
 * The cursor is opaque — a position in the result set, not a field a client
 * composes — so it is checked only for being a non-empty string here; decoding
 * is what rejects a value this server did not issue.
 */
export const RecentQuery = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(RECENT_TIPS_MAX_LIMIT)
    .default(RECENT_TIPS_DEFAULT_LIMIT),
  cursor: z.string().min(1).optional(),
});

export const analyticsRoutes: FastifyPluginAsync = async (app) => {
  // All analytics routes require a valid JWT
  app.addHook("onRequest", app.authenticate);

  // ── GET /totals ────────────────────────────────────────────────────────────
  app.get("/totals", async (request, reply) => {
    const { user } = request;
    const totals = await getTotals(user.sub);
    return reply.send(totals);
  });

  // ── GET /timeseries ────────────────────────────────────────────────────────
  app.get("/timeseries", async (request, reply) => {
    const { user } = request;
    const query = request.query as Record<string, string>;
    const parsed = DaysQuery.safeParse(query["days"]);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    const series = await getTimeSeries(user.sub, parsed.data);
    return reply.send({ series });
  });

  // ── GET /top-supporters ────────────────────────────────────────────────────
  app.get("/top-supporters", async (request, reply) => {
    const { user } = request;
    const query = request.query as Record<string, string>;
    const parsed = LimitQuery.safeParse(query["limit"]);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    const supporters = await getTopSupporters(user.sub, parsed.data);
    return reply.send({ supporters });
  });

  // ── GET /recent ────────────────────────────────────────────────────────────
  app.get("/recent", async (request, reply) => {
    const { user } = request;
    const parsed = RecentQuery.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }

    // A cursor this server did not issue throws a 400 out of the decoder; it
    // reaches the client through the global error handler.
    const page = await getRecentTips(
      user.sub,
      parsed.data.limit,
      parsed.data.cursor ?? null,
    );
    return reply.send(page);
  });

  // ── GET /export.csv — CSV download ────────────────────────────────────────
  const exportCsv: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown> =
    async (request, reply) => {
      const { user } = request;
      const creator = await db.creator.findUnique({
        where: { id: user.sub },
        select: { slug: true },
      });

      const slug = creator?.slug ?? "creator";
      const filename = `${slug}-tip-history.csv`;

      return reply
        .header("Content-Type", "text/csv; charset=utf-8")
        .header("Content-Disposition", `attachment; filename="${filename}"`)
        .header("Cache-Control", "no-store")
        .send(tipHistoryCsvStream(user.sub));
    };

  const exportRouteOptions = {
    // Tighter per-route limit than the global budget: each export streams the
    // creator's full tip history, while dashboard polling on /recent and the
    // summary endpoints stays on the global budget.
    config: {
      rateLimit: {
        max: config.rateLimits.csvExport,
        timeWindow: "1 minute",
        // Genuinely per-creator, not per-IP: the route's own onRequest
        // auth hook (registered above, so it runs first) has already
        // verified the JWT by the time this runs, so request.user.sub is
        // the authenticated creator, never a caller-controlled value.
        keyGenerator: (request: FastifyRequest) => request.user.sub,
        errorResponseBuilder: (_request: FastifyRequest, _context: unknown) =>
          rateLimitErrorResponse(
            "CSV_EXPORT_RATE_LIMITED",
            "Too many exports. Try again in a minute.",
          ),
      },
    },
  };

  // ── CSV export rate limiting with shared bucket ────────────────────────────
  // All six CSV export aliases must share one rate-limit counter, not create
  // six independent buckets (one per route). @fastify/rate-limit's per-route
  // config creates one counter per route, so we use a shared middleware instead.

  const csvExportRateLimitMiddleware = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => {
    const { redis } = await import("../../redis.js");
    const key = `csv-export-rl:${request.user.sub}`;
    const max = config.rateLimits.csvExport;
    const windowMs = 60 * 1000; // 1 minute

    // Using redis directly for shared rate limiting across all routes
    if (!redis || typeof redis.incr !== "function") {
      // Redis not available, skip rate limiting (shouldn't happen in production)
      return;
    }

    const current = await redis.get(key);
    const count = current ? parseInt(current, 10) : 0;

    if (count >= max) {
      return reply.status(429).send(
        rateLimitErrorResponse(
          "CSV_EXPORT_RATE_LIMITED",
          "Too many exports. Try again in a minute.",
        ),
      );
    }

    await redis.incr(key);
    await redis.expire(key, Math.ceil(windowMs / 1000));
  };

  const csvExportHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    // Apply shared rate limiting first
    await csvExportRateLimitMiddleware(request, reply);

    // If rate limited, the middleware will have sent a 429 response
    if (reply.sent) {
      return;
    }

    // Otherwise, proceed with the export
    return exportCsv(request, reply);
  };

  app.get("/export", csvExportHandler);
  for (const alias of [
    "/csv",
    "/recent.csv",
    "/export.csv",
    "/tips.csv",
    "/history.csv",
  ]) {
    app.get(alias, csvExportHandler);
  }

  // ── GET /collaborators ─────────────────────────────────────────────────────
  app.get("/collaborators", async (request, reply) => {
    const { user } = request;
    const breakdown = await getCollaboratorEarnings(user.sub);
    return reply.send(breakdown);
  });
};

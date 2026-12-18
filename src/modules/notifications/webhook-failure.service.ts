/**
 * notifications/webhook-failure.service.ts
 *
 * Tells a creator a registered webhook is failing, as a WEBHOOK_FAILED
 * Notification row.
 *
 * Before this, a dead receiver only showed up in the WebhookDelivery history
 * a creator had to think to go check — a webhook could be down for a week and
 * the creator would never hear about it. The enum value and the table already
 * existed for this; nothing wrote to them.
 *
 * One tip can reach several enabled webhooks, and an indexer that redelivers
 * (or a receiver that is down for days) can mean many failed tips against the
 * same broken endpoint. Without suppression that is one row per tip, which
 * drowns the one thing worth telling the creator — "this endpoint is down" —
 * in duplicates of itself. So at most one row is written per webhook per
 * SUPPRESS_WINDOW_MS, counted from the last one actually written rather than
 * from the first failure, which is what keeps a receiver that is down for a
 * week to a handful of rows instead of one per tip.
 */

import { db } from "../../db.js";
import { logger } from "../../utils/logger.js";

const failureLogger = logger.child({ component: "notifications:webhook-failure" });

/** At most one WEBHOOK_FAILED row per webhook within this span. */
const SUPPRESS_WINDOW_MS = 60 * 60 * 1000;

export interface WebhookFailure {
  webhookId: string;
  url: string;
  statusCode: number | null;
}

/**
 * The webhook ids already notified within the suppression window, for one
 * creator. A dispatch fans one tip out to every enabled webhook, so this is
 * meant to be loaded once per dispatch and passed to every
 * {@link notifyWebhookFailure} call in that fan-out, rather than each
 * failing webhook re-running an identical query.
 */
export async function loadRecentlyNotifiedWebhookIds(
  creatorId: string,
): Promise<Set<string>> {
  const cutoff = new Date(Date.now() - SUPPRESS_WINDOW_MS);

  // Scoped to the creator and the type, then matched against the specific
  // webhook in application code — simpler than a JSON-path query, and the
  // result set is bounded by the window regardless.
  const recent = await db.notification.findMany({
    where: {
      creatorId,
      type: "WEBHOOK_FAILED",
      createdAt: { gte: cutoff },
    },
    select: { payload: true },
  });

  return new Set(
    recent
      .map((row) => (row.payload as unknown as { webhookId?: string }).webhookId)
      .filter((id): id is string => typeof id === "string"),
  );
}

/**
 * Record a WEBHOOK_FAILED notification for `creatorId`, unless one already
 * exists for the same webhook within the suppression window.
 *
 * `recentlyNotified` is the set {@link loadRecentlyNotifiedWebhookIds}
 * returns; pass the one lookup shared across a dispatch's whole fan-out
 * instead of letting each call load its own. Omit it only outside that
 * fan-out (there is currently no such caller) — this function then loads it
 * itself, so suppression still holds.
 *
 * Called from the dispatch path on every failed delivery, so it never
 * throws: a notification failing to write must not stop the delivery loop,
 * and dispatch itself must not stop the indexer. Errors are logged and
 * swallowed here for the same reason sendTipNotification swallows its own.
 */
export async function notifyWebhookFailure(
  creatorId: string,
  failure: WebhookFailure,
  recentlyNotified?: Set<string>,
): Promise<void> {
  try {
    const seen = recentlyNotified ?? (await loadRecentlyNotifiedWebhookIds(creatorId));
    if (seen.has(failure.webhookId)) return;

    await db.notification.create({
      data: {
        creatorId,
        type: "WEBHOOK_FAILED",
        payload: {
          webhookId: failure.webhookId,
          url: failure.url,
          statusCode: failure.statusCode,
        },
      },
    });
    // Covers a second failure for the same webhook within this same
    // dispatch's fan-out (the contract's own concurrent-delivery loop never
    // repeats a webhook, but a caller passing a shared set should not have
    // to re-derive this).
    seen.add(failure.webhookId);
  } catch (err) {
    failureLogger.error(
      { err, webhookId: failure.webhookId },
      "failed to record webhook-failure notification",
    );
  }
}

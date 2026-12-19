/**
 * indexer/persist.ts
 *
 * Persists a decoded TipEvent to PostgreSQL and updates the indexer cursor.
 * Called by the indexer loop after each confirmed event batch.
 */

import type { TipEvent } from "@novatip/sdk";
import { db } from "../db.js";
import { config } from "../config.js";
import { logger } from "../utils/logger.js";
import {
  createBatchPruner,
  cutoffFor,
  FIRST_RUN_DELAY_MS,
  MAX_BATCHES_PER_RUN,
  type BatchPruner,
} from "../utils/batch-pruner.js";

const persistLogger = logger.child({ component: "indexer:persist" });

/**
 * The IndexerCursor table holds exactly one row by design to track the
 * indexer's progress across restarts.
 */
export const INDEXER_CURSOR_ID = 1;

/**
 * Persist a single TipEvent.
 * Uses upsert on txHash so re-runs are idempotent.
 * Returns true when the tip was newly created, false when it already existed.
 *
 * @param event     - Decoded TipEvent from the SDK event parser
 * @param txHash    - Soroban transaction hash (used as idempotency key)
 */
export async function persistTip(
  event: TipEvent,
  txHash: string,
): Promise<boolean> {
  const creator = await db.creator.findUnique({
    where: { jarId: event.jarId },
  });

  const { count } = await db.tip.createMany({
    data: [
      {
        txHash,
        ledger: event.ledger,
        ledgerAt: new Date(event.timestamp),
        fromAddress: event.from,
        amount: event.amount.toString(),
        message: event.message,
        jarId: event.jarId,
        creatorId: creator?.id ?? null,
      },
    ],
    skipDuplicates: true,
  });

  if (!creator) {
    persistLogger.info(
      { jarId: event.jarId },
      "Tip received for unclaimed jar; stored without owner (tip will be attached when jar is claimed)",
    );
  }

  return count > 0;
}

/**
 * Update the indexer cursor to the last processed ledger.
 * Uses upsert on the single-row IndexerCursor table (id = 1).
 */
export async function updateCursor(ledger: number): Promise<void> {
  await db.indexerCursor.upsert({
    where: { id: INDEXER_CURSOR_ID },
    update: { lastLedger: ledger },
    create: { id: INDEXER_CURSOR_ID, lastLedger: ledger },
  });
}

/**
 * Read the last processed ledger from the cursor table.
 * Returns 0 if the cursor has never been set.
 */
export async function readCursor(): Promise<number> {
  const cursor = await db.indexerCursor.findUnique({
    where: { id: INDEXER_CURSOR_ID },
  });
  return cursor?.lastLedger ?? 0;
}

// ── Unowned tip retention ─────────────────────────────────────────────────────

export interface UnownedTipPruneResult {
  deleted: number;
  /** True when the batch ceiling was hit with rows still outstanding. */
  truncated: boolean;
}

/**
 * Prune unowned tips older than the configured number of days in bounded
 * batches, consistent with the webhook and placeholder-creator pruners so a
 * large backlog does not hold row locks across the whole cutoff range in a
 * single transaction. Tips with no creatorId may belong to another
 * application, so they are not kept indefinitely.
 */
async function pruneUnownedTipsInBatches(
  olderThanDays: number,
  batchSize: number,
  maxBatches: number,
): Promise<UnownedTipPruneResult> {
  if (olderThanDays <= 0) return { deleted: 0, truncated: false };

  const cutoff = cutoffFor(olderThanDays);
  let deleted = 0;

  for (let batchesUsed = 0; batchesUsed < maxBatches; batchesUsed += 1) {
    const rows = await db.tip.findMany({
      where: {
        creatorId: null,
        ledgerAt: { lt: cutoff },
      },
      select: { id: true },
      take: batchSize,
    });

    if (rows.length === 0) return { deleted, truncated: false };

    const { count } = await db.tip.deleteMany({
      where: { id: { in: rows.map((row) => row.id) } },
    });
    deleted += count;

    // A short page means the predicate is exhausted.
    if (rows.length < batchSize) return { deleted, truncated: false };
  }

  return { deleted, truncated: true };
}

/**
 * Run one unowned-tip prune pass and report the number of rows deleted.
 * Kept returning a plain count so existing callers and tests that treat the
 * pruner as "delete what is due" keep their contract.
 */
export async function pruneUnownedTips(
  olderThanDays: number,
  batchSize: number = config.indexer.unownedTipPruneBatchSize,
  maxBatches: number = MAX_BATCHES_PER_RUN,
): Promise<number> {
  const result = await pruneUnownedTipsInBatches(
    olderThanDays,
    batchSize,
    maxBatches,
  );
  return result.deleted;
}

// ── Unowned tip pruner scheduler ──────────────────────────────────────────────

export interface UnownedTipPrunerOptions {
  firstRunDelayMs?: number;
  intervalMs?: number;
  batchSize?: number;
  maxBatches?: number;
}

/**
 * The running pruner, so a second start while one is already scheduled joins
 * it instead of scheduling a competing timer, and stop has something to await.
 */
let unownedTipPruner: BatchPruner | null = null;

/**
 * Start the periodic unowned tip prune. Safe to call once at server startup.
 *
 * Scheduling — self-reschedule on completion with an unref'd timer, plus the
 * shared batch ceiling and first-run delay — comes from utils/batch-pruner.ts,
 * the same loop the webhook-delivery and placeholder-creator pruners use.
 * Batch size and interval come from UNOWNED_TIP_PRUNE_BATCH_SIZE and
 * UNOWNED_TIP_PRUNE_INTERVAL_MINUTES unless the caller overrides them.
 */
export function startUnownedTipPruner(options?: UnownedTipPrunerOptions): void {
  if (unownedTipPruner !== null) return;

  const {
    unownedTipRetentionDays,
    unownedTipPruneBatchSize,
    unownedTipPruneIntervalMinutes,
  } = config.indexer;

  const batchSize = options?.batchSize ?? unownedTipPruneBatchSize;
  const maxBatches = options?.maxBatches ?? MAX_BATCHES_PER_RUN;

  unownedTipPruner = createBatchPruner({
    logger: persistLogger,
    name: "unowned tip",
    description: "unowned tips",
    retentionEnabled: () => unownedTipRetentionDays > 0,
    disabledMessage:
      "unowned tip retention disabled — unowned tips are kept indefinitely",
    getStartMetadata: () => ({
      unownedTipRetentionDays,
      unownedTipPruneBatchSize: batchSize,
      unownedTipPruneIntervalMinutes,
    }),
    firstRunDelayMs: options?.firstRunDelayMs ?? FIRST_RUN_DELAY_MS,
    getIntervalMs: () =>
      options?.intervalMs ?? unownedTipPruneIntervalMinutes * 60_000,
    runPrune: () =>
      pruneUnownedTipsInBatches(
        unownedTipRetentionDays,
        batchSize,
        maxBatches,
      ),
    getTotalDeleted: (result) => result.deleted,
    getLogDetails: (result) => ({
      deleted: result.deleted,
      truncated: result.truncated,
    }),
  });

  unownedTipPruner.start();
}

/** Stop the periodic unowned tip prune and wait for any in-flight run to finish. Called from the server's shutdown path. */
export function stopUnownedTipPruner(): Promise<void> {
  const pruner = unownedTipPruner;
  unownedTipPruner = null;
  return pruner ? pruner.stop() : Promise.resolve();
}

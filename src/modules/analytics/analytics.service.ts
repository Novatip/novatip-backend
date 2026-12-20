/**
 * analytics.service.ts
 *
 * Analytics queries for creator dashboards.
 * All queries are scoped to a single creator by their DB id.
 *
 * Results are cached in Redis to avoid hammering PostgreSQL on
 * every dashboard refresh.
 */

import { Readable } from "node:stream";
import { Prisma } from "@prisma/client";
import { db } from "../../db.js";
import { cacheGet, cacheSet } from "../../redis.js";
import { cursorFilter, decodeTipCursor, encodeTipCursor } from "./cursor.js";
import { getCreatorBySlug } from "../creator/creator.service.js";
import {
  bpsToPercent,
  parseSplits,
  parseStroops,
  unallocated,
  type CollaboratorEarnings,
  type Split,
} from "./collaborators.js";

const CACHE_TTL = 30; // seconds

export const TIME_SERIES_MIN_DAYS = 1;
export const TIME_SERIES_MAX_DAYS = 365;
export const TIME_SERIES_DEFAULT_DAYS = 30;

export const TOP_SUPPORTERS_MIN_LIMIT = 1;
export const TOP_SUPPORTERS_MAX_LIMIT = 100;
export const TOP_SUPPORTERS_DEFAULT_LIMIT = 10;

/**
 * Clamp a numeric input to an integer within [min, max].
 * Non-finite values (NaN, +/-Infinity), null/undefined, and non-numeric
 * strings fall back to `fallback`; finite floats are floored before clamping.
 */
function clampInt(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string" && value.trim() === "") return fallback;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(Math.max(Math.floor(num), min), max);
}

// ── Types ─────────────────────────────────────────────────────────────────────

export interface TipTotals {
  totalTips: number;
  totalAmountRaw: string; // sum as string (i128 precision)
  uniqueSupporters: number;
}

export interface TimeSeriesPoint {
  date: string; // YYYY-MM-DD
  tipCount: number;
  amountRaw: string;
}

export interface TopSupporter {
  fromAddress: string;
  tipCount: number;
  totalAmountRaw: string;
}

// ── Totals ────────────────────────────────────────────────────────────────────

interface TotalsRow {
  totalTips: bigint;
  totalAmountRaw: string | null;
  uniqueSupporters: bigint;
}

/**
 * Total tip count, total USDC received (stroops), and unique supporter count.
 *
 * amount is stored as a String to preserve i128 precision, so the sum is
 * computed by casting to numeric in SQL rather than in JS — this both
 * avoids loading every row and keeps full precision (Postgres numeric is
 * arbitrary-precision, unlike a JS number).
 */
export async function getTotals(creatorId: string): Promise<TipTotals> {
  const key = `analytics:totals:${creatorId}`;
  const cached = await cacheGet<TipTotals>(key);
  if (cached) return cached;

  const rows = await db.$queryRaw<TotalsRow[]>`
    SELECT
      COUNT(*)                                AS "totalTips",
      COALESCE(SUM(amount::numeric), 0)::text AS "totalAmountRaw",
      COUNT(DISTINCT "fromAddress")            AS "uniqueSupporters"
    FROM "Tip"
    WHERE "creatorId" = ${creatorId}
  `;
  const row = rows[0];

  const result: TipTotals = {
    totalTips: Number(row?.totalTips ?? 0n),
    totalAmountRaw: row?.totalAmountRaw ?? "0",
    uniqueSupporters: Number(row?.uniqueSupporters ?? 0n),
  };

  await cacheSet(key, result, CACHE_TTL);
  return result;
}

// ── Time series ───────────────────────────────────────────────────────────────

interface TimeSeriesRow {
  date: Date;
  tipCount: bigint;
  amountRaw: string;
}

/**
 * Midnight UTC for the given instant, as a Date.
 * "ledgerAt" is stored as TIMESTAMP(3) with no time zone, and Prisma reads/
 * writes those naive values as UTC — so anchoring the window to UTC days here
 * keeps this in lockstep with the date_trunc('day', "ledgerAt") grouping below.
 */
function utcMidnight(d: Date): Date {
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
  );
}

/**
 * Daily tip counts and amounts over the last N days.
 * Default window: 30 days.
 *
 * `days` is clamped to [TIME_SERIES_MIN_DAYS, TIME_SERIES_MAX_DAYS] here as
 * well as at the route, so a direct caller cannot trigger an unbounded
 * window or pass NaN into the date arithmetic and SQL query.
 *
 * Days are UTC calendar days (00:00–23:59:59 UTC), not the caller's local
 * days — see utcMidnight() above. The window always returns exactly `days`
 * points, oldest first, one per UTC day up to and including today; days with
 * no tips are filled in with tipCount: 0 and amountRaw: "0" rather than
 * omitted.
 */
export async function getTimeSeries(
  creatorId: string,
  days = TIME_SERIES_DEFAULT_DAYS,
): Promise<TimeSeriesPoint[]> {
  const windowDays = clampInt(
    days,
    TIME_SERIES_MIN_DAYS,
    TIME_SERIES_MAX_DAYS,
    TIME_SERIES_DEFAULT_DAYS,
  );
  const key = `analytics:timeseries:${creatorId}:${windowDays}`;
  const cached = await cacheGet<TimeSeriesPoint[]>(key);
  if (cached) return cached;

  const today = utcMidnight(new Date());
  const windowStart = new Date(today);
  windowStart.setUTCDate(windowStart.getUTCDate() - (windowDays - 1));

  const rows = await db.$queryRaw<TimeSeriesRow[]>`
    SELECT
      date_trunc('day', "ledgerAt") AS "date",
      COUNT(*)                      AS "tipCount",
      SUM(amount::numeric)::text    AS "amountRaw"
    FROM "Tip"
    WHERE "creatorId" = ${creatorId} AND "ledgerAt" >= ${windowStart}
    GROUP BY date_trunc('day', "ledgerAt")
    ORDER BY date_trunc('day', "ledgerAt") ASC
  `;

  const byDate = new Map<string, { tipCount: number; amountRaw: string }>();
  for (const row of rows) {
    byDate.set(row.date.toISOString().slice(0, 10), {
      tipCount: Number(row.tipCount),
      amountRaw: row.amountRaw,
    });
  }

  const result: TimeSeriesPoint[] = [];
  for (let i = 0; i < windowDays; i++) {
    const day = new Date(windowStart);
    day.setUTCDate(day.getUTCDate() + i);
    const date = day.toISOString().slice(0, 10);
    const point = byDate.get(date);

    result.push({
      date,
      tipCount: point?.tipCount ?? 0,
      amountRaw: point?.amountRaw ?? "0",
    });
  }

  await cacheSet(key, result, CACHE_TTL);
  return result;
}

// ── Top supporters ────────────────────────────────────────────────────────────

interface TopSupporterRow {
  fromAddress: string;
  tipCount: bigint;
  totalAmountRaw: string;
}

/**
 * Top N supporters ranked by total amount sent.
 * Default: top 10.
 *
 * `limit` is clamped to [TOP_SUPPORTERS_MIN_LIMIT, TOP_SUPPORTERS_MAX_LIMIT]
 * here as well as at the route, so a direct caller cannot ask for an
 * unbounded LIMIT or pass NaN into SQL.
 */
export async function getTopSupporters(
  creatorId: string,
  limit = TOP_SUPPORTERS_DEFAULT_LIMIT,
): Promise<TopSupporter[]> {
  const take = clampInt(
    limit,
    TOP_SUPPORTERS_MIN_LIMIT,
    TOP_SUPPORTERS_MAX_LIMIT,
    TOP_SUPPORTERS_DEFAULT_LIMIT,
  );
  const key = `analytics:top:${creatorId}:${take}`;
  const cached = await cacheGet<TopSupporter[]>(key);
  if (cached) return cached;

  const rows = await db.$queryRaw<TopSupporterRow[]>`
    SELECT
      "fromAddress",
      COUNT(*)                   AS "tipCount",
      SUM(amount::numeric)::text AS "totalAmountRaw"
    FROM "Tip"
    WHERE "creatorId" = ${creatorId}
    GROUP BY "fromAddress"
    ORDER BY SUM(amount::numeric) DESC, "fromAddress" ASC
    LIMIT ${take}
  `;

  const result: TopSupporter[] = rows.map((row) => ({
    fromAddress: row.fromAddress,
    tipCount: Number(row.tipCount),
    totalAmountRaw: row.totalAmountRaw,
  }));

  await cacheSet(key, result, CACHE_TTL);
  return result;
}

// ── Recent tips ───────────────────────────────────────────────────────────────

export interface RecentTip {
  id: string;
  txHash: string;
  fromAddress: string;
  amount: string; // stroops as string (i128 precision)
  message: string;
  messageHidden: boolean;
  /**
   * Ledger close time as an ISO 8601 string rather than a Date. Over the wire
   * these were always ISO strings — JSON has no date type — but the cached and
   * uncached paths disagreed on the in-process type, since a Date does not
   * survive a round trip through Redis. Normalising here makes the two paths
   * return the same thing.
   */
  ledgerAt: string;
}

export interface RecentTipsPage {
  tips: RecentTip[];
  /**
   * Opaque cursor for the following page, or null when this page is the end of
   * the feed. Clients echo it back as ?cursor= and do not parse it.
   */
  nextCursor: string | null;
}

/** Largest page the recent-tips feed will return, whatever the caller asks for. */
export const RECENT_TIPS_MAX_LIMIT = 100;

/** Page size used when the caller does not ask for one. */
export const RECENT_TIPS_DEFAULT_LIMIT = 20;

/**
 * One page of a creator's tips, newest first.
 *
 * Paging is by cursor, not offset. The feed grows at the head, so an offset
 * page would shift by one for every tip indexed mid-scroll: the client would
 * see a row twice and never see the row it displaced. The cursor names the row
 * the previous page ended on, so a new arrival at the head cannot move a
 * boundary that has already been handed out.
 *
 * A tip indexed between two requests is simply not in the pages already
 * served; it appears on a later page only if it sorts after the cursor
 * (possible for a tip sharing a ledger close time with the boundary row). It
 * is never a duplicate and never displaces an unseen row.
 *
 * `limit` is clamped to RECENT_TIPS_MAX_LIMIT here as well as at the route, so
 * a direct caller cannot ask for an unbounded page.
 */
export async function getRecentTips(
  creatorId: string,
  limit = RECENT_TIPS_DEFAULT_LIMIT,
  cursor?: string | null,
): Promise<RecentTipsPage> {
  const take = clampInt(
    limit,
    1,
    RECENT_TIPS_MAX_LIMIT,
    RECENT_TIPS_DEFAULT_LIMIT,
  );

  // Decoded before the cache read so a malformed cursor is a 400 either way.
  const after = cursor ? decodeTipCursor(cursor) : null;

  const key = `analytics:recent:${creatorId}:${take}:${cursor ?? "head"}`;
  const cached = await cacheGet<RecentTipsPage>(key);
  if (cached) return cached;

  // One extra row is fetched purely to learn whether another page exists; it
  // is dropped before the response so the page is never over `take`.
  const rows = await db.tip.findMany({
    where: { creatorId, ...(after ? cursorFilter(after, "id") : {}) },
    orderBy: [{ ledgerAt: "desc" }, { id: "desc" }],
    take: take + 1,
    select: {
      id: true,
      txHash: true,
      fromAddress: true,
      amount: true,
      message: true,
      messageHidden: true,
      ledgerAt: true,
    },
  });

  const result = toRecentTipsPage(rows, take);

  // Short TTL keeps the live feed responsive; the dashboard polls every 15 s.
  await cacheSet(key, result, CACHE_TTL);
  return result;
}

/**
 * Trim the lookahead row and derive the next cursor.
 *
 * Exported for tests: the page/cursor arithmetic is the part that is easy to
 * get off by one, and it needs no database to exercise.
 */
export function toRecentTipsPage(
  rows: Array<{
    id: string;
    txHash: string;
    fromAddress: string;
    amount: string;
    message: string;
    messageHidden: boolean;
    ledgerAt: Date;
  }>,
  take: number,
): RecentTipsPage {
  const hasMore = rows.length > take;
  const page = hasMore ? rows.slice(0, take) : rows;
  const last = page[page.length - 1];

  return {
    tips: page.map((row) => ({
      id: row.id,
      txHash: row.txHash,
      fromAddress: row.fromAddress,
      amount: row.amount,
      message: row.message,
      messageHidden: row.messageHidden,
      ledgerAt: row.ledgerAt.toISOString(),
    })),
    // A cursor is only issued when there is something after it, so a client
    // paging to the end gets null and stops rather than making one more
    // request that comes back empty.
    nextCursor:
      hasMore && last ? encodeTipCursor(last.ledgerAt, last.id) : null,
  };
}

// ── CSV export ───────────────────────────────────────────────────────────────

/** CSV quoting follows RFC 4180: strings containing commas, quotes, or line breaks are wrapped in double quotes and inner quotes doubled. */
function escapeCsvValue(value: string): string {
  let escaped = value;
  
  if (/^[=+\-@\t\r]/.test(value)) {
    escaped = "'" + value;
  }
  
  const needsQuotes = /[",\n\r]/.test(escaped);
  if (!needsQuotes) {
    return escaped;
  }
  return `"${escaped.replace(/"/g, '""')}"`;
}

/**
 * Stream a creator's tip history as CSV, batching rows to keep memory bounded.
 * The response body is the CSV data itself, not a JSON envelope.
 */
type TipHistoryCsvRow = {
  id: string;
  txHash: string;
  fromAddress: string;
  amount: string;
  message: string;
  ledgerAt: Date;
};

export async function* streamTipHistoryCsv(
  creatorId: string,
): AsyncGenerator<string> {
  // UTF-8 BOM so Excel on Windows detects the encoding of non-ASCII messages.
  yield "\uFEFFid,txHash,fromAddress,amount,message,ledgerAt\n";

  const rowsPerBatch = 500;
  let after: { ledgerAt: Date; id: string } | null = null;

  while (true) {
    const rows: TipHistoryCsvRow[] = await db.tip.findMany({
      where: {
        creatorId,
        ...(after
          ? cursorFilter({ ledgerAt: after.ledgerAt, key: after.id }, "id")
          : {}),
      },
      orderBy: [{ ledgerAt: "desc" }, { id: "desc" }],
      take: rowsPerBatch,
      select: {
        id: true,
        txHash: true,
        fromAddress: true,
        amount: true,
        message: true,
        ledgerAt: true,
      },
    });

    if (rows.length === 0) {
      return;
    }

    for (const row of rows) {
      yield [
        row.id,
        row.txHash,
        row.fromAddress,
        row.amount,
        row.message,
        row.ledgerAt.toISOString(),
      ]
        .map((value) => escapeCsvValue(value))
        .join(",") + "\n";
    }

    if (rows.length < rowsPerBatch) {
      return;
    }

    const lastRow = rows[rows.length - 1];
    if (!lastRow) {
      return;
    }

    after = {
      ledgerAt: lastRow.ledgerAt,
      id: lastRow.id,
    };
  }
}

export function tipHistoryCsvStream(creatorId: string): Readable {
  return Readable.from(streamTipHistoryCsv(creatorId));
}

// ── Public recent tips ────────────────────────────────────────────────────────

/**
 * A tip as the public tip page sees it.
 *
 * Deliberately narrower than RecentTip: the sender address, amount, message
 * and ledger time are all already public on chain, but the tip's row id and
 * the creator's id are internal to this database and are not. Omitting them is
 * the point of having a separate shape rather than reusing the dashboard one —
 * a widened select on the dashboard query must not quietly become public.
 */
export interface PublicTip {
  txHash: string;
  fromAddress: string;
  amount: string; // stroops as string (i128 precision)
  message: string;
  ledgerAt: string; // ISO 8601
}

export interface PublicTipsPage {
  tips: PublicTip[];
  nextCursor: string | null;
}

/**
 * Page size ceiling for the public feed. Lower than the dashboard's: this is
 * an unauthenticated route serving a supporter list on a public page, so the
 * most an anonymous caller can ask for in one request is kept small.
 */
export const PUBLIC_TIPS_MAX_LIMIT = 50;

/** Page size used when the caller does not ask for one. */
export const PUBLIC_TIPS_DEFAULT_LIMIT = 20;

/**
 * Cached longer than the dashboard feed. The tip page is the high-traffic,
 * unauthenticated surface, and a supporter list that is a few seconds behind
 * is indistinguishable to a visitor from one that is live.
 */
const PUBLIC_CACHE_TTL = 15; // seconds

/** How long a public feed response stays fresh, for the route's Cache-Control. */
export const PUBLIC_TIPS_CACHE_SECONDS = PUBLIC_CACHE_TTL;

/**
 * One page of a creator's tips for the public tip page, newest first.
 *
 * Resolved by public slug rather than creator id — the caller has no account
 * and no token, so there is no id to scope by. getCreatorBySlug is the same
 * cached, allowlisted read the public creator endpoint and the resolver use,
 * and it is what raises the 404 for an unknown slug.
 *
 * Ordering and cursor semantics match getRecentTips, except that the
 * tiebreaker after ledgerAt is the transaction hash rather than the row id:
 * both are unique, and the hash is already public on chain, so the cursor
 * carries nothing the response does not.
 */
export async function getPublicRecentTips(
  slug: string,
  limit = PUBLIC_TIPS_DEFAULT_LIMIT,
  cursor?: string | null,
): Promise<PublicTipsPage> {
  const take = clampInt(
    limit,
    1,
    PUBLIC_TIPS_MAX_LIMIT,
    PUBLIC_TIPS_DEFAULT_LIMIT,
  );
  const after = cursor ? decodeTipCursor(cursor) : null;

  const key = `analytics:public-recent:${slug}:${take}:${cursor ?? "head"}`;
  const cached = await cacheGet<PublicTipsPage>(key);
  if (cached) return cached;

  const creator = await getCreatorBySlug(slug);

  const rows = await db.tip.findMany({
    where: {
      creatorId: creator.id,
      ...(after ? cursorFilter(after, "txHash") : {}),
    },
    orderBy: [{ ledgerAt: "desc" }, { txHash: "desc" }],
    take: take + 1,
    // An allowlist, not a convenience: this is what keeps the row id and the
    // creator id out of an unauthenticated response and out of the cache.
    select: {
      txHash: true,
      fromAddress: true,
      amount: true,
      message: true,
      messageHidden: true,
      ledgerAt: true,
    },
  });

  const result = toPublicTipsPage(rows, take);

  await cacheSet(key, result, PUBLIC_CACHE_TTL);
  return result;
}

/**
 * Trim the lookahead row and derive the next cursor for the public feed.
 *
 * Exported for tests, like toRecentTipsPage — and so the shape of a public
 * response is asserted in one place rather than inferred from a select.
 */
export function toPublicTipsPage(
  rows: Array<{
    txHash: string;
    fromAddress: string;
    amount: string;
    message: string;
    messageHidden: boolean;
    ledgerAt: Date;
  }>,
  take: number,
): PublicTipsPage {
  const hasMore = rows.length > take;
  const page = hasMore ? rows.slice(0, take) : rows;
  const last = page[page.length - 1];

  return {
    tips: page.map((row) => ({
      txHash: row.txHash,
      fromAddress: row.fromAddress,
      amount: row.amount,
      message: row.messageHidden ? "" : row.message,
      ledgerAt: row.ledgerAt.toISOString(),
    })),
    nextCursor:
      hasMore && last ? encodeTipCursor(last.ledgerAt, last.txHash) : null,
  };
}

// ── Collaborator earnings ─────────────────────────────────────────────────────

export interface CollaboratorBreakdown {
  /** Number of indexed tips the breakdown is derived from. */
  tipCount: number;
  /** Total received by the jar across those tips, in stroops. */
  totalAmountRaw: string;
  /**
   * Stroops not accounted for by any recipient's share: the balance when the
   * splits do not sum to 10000 bps, plus per-tip truncation dust. Always
   * reported so the breakdown adds up to totalAmountRaw.
   */
  unallocatedRaw: string;
  collaborators: CollaboratorEarnings[];
  /** How the numbers were arrived at — see getCollaboratorEarnings. */
  basis: {
    mode: "current-splits";
    /** When the creator record (splits included) was last written. */
    splitsUpdatedAt: string;
    /** True when no splits are recorded and the jar owner takes everything. */
    impliedOwnerSplit: boolean;
    note: string;
  };
}

/**
 * Earnings per recipient across a creator's indexed tips.
 *
 * Each recipient's total is the sum over tips of floor(amount * bps / 10000),
 * computed in Postgres `numeric` and returned as text. Two details matter:
 *
 *   - It is summed per tip, not applied to the jar total. The contract splits
 *     each transfer and truncates each share to a whole stroop, so applying
 *     the percentage to the total instead would disagree with what the chain
 *     actually paid out, by up to one stroop per recipient per tip.
 *   - Nothing passes through a JS number. Stroops are i128; the sums arrive as
 *     text and are handled as BigInt from there.
 *
 * Tips indexed before a split change: only the creator's *current* splits are
 * stored, so they are what gets applied to every indexed tip, including tips
 * that settled on chain under an earlier split. Historical splits are not
 * recorded anywhere in this database, so a breakdown spanning a split change
 * is an approximation of what each recipient actually received. The response
 * says so in `basis`, and carries splitsUpdatedAt so a caller can see which
 * tips (those after it) are exact.
 */
export async function getCollaboratorEarnings(
  creatorId: string,
): Promise<CollaboratorBreakdown> {
  const key = `analytics:collaborators:${creatorId}`;
  const cached = await cacheGet<CollaboratorBreakdown>(key);
  if (cached) return cached;

  const creator = await db.creator.findUnique({
    where: { id: creatorId },
    select: { walletAddress: true, splits: true, splitsUpdatedAt: true },
  });

  if (!creator) {
    throw Object.assign(new Error("Creator not found."), { statusCode: 404 });
  }

  const stored = parseSplits(creator.splits);

  // No splits recorded means the jar is not shared: the contract pays the
  // whole transfer to the jar owner. Reporting that as a single 100% row is
  // more useful than an empty list, which reads as "nobody earned anything".
  const impliedOwnerSplit = stored.length === 0;
  const splits: Split[] = impliedOwnerSplit
    ? [{ to: creator.walletAddress, bps: 10_000 }]
    : stored;

  const row = await sumSharesPerSplit(creatorId, splits);

  const total = parseStroops(row.totalAmountRaw);
  const shares = splits.map((_, i) => parseStroops(row.shares[i]));

  const result: CollaboratorBreakdown = {
    tipCount: Number(row.tipCount),
    totalAmountRaw: total.toString(),
    unallocatedRaw: unallocated(total, shares).toString(),
    collaborators: splits.map((split, i) => ({
      to: split.to,
      bps: split.bps,
      sharePercent: bpsToPercent(split.bps),
      totalEarnedRaw: (shares[i] ?? 0n).toString(),
    })),
    basis: {
      mode: "current-splits",
      splitsUpdatedAt: creator.splitsUpdatedAt.toISOString(),
      impliedOwnerSplit,
      note:
        "The creator's current split percentages are applied to every indexed " +
        "tip, including tips that settled on chain under an earlier split. " +
        "Historical splits are not recorded, so a breakdown spanning a split " +
        "change approximates what each recipient actually received; tips after " +
        "splitsUpdatedAt are exact.",
    },
  };

  await cacheSet(key, result, CACHE_TTL);
  return result;
}

interface ShareSumRow {
  tipCount: bigint;
  totalAmountRaw: string | null;
  [column: string]: unknown;
}

/**
 * One aggregate query returning the tip count, the jar total, and one summed
 * share per split.
 *
 * The share columns are built dynamically because there is one per split. The
 * bps values are interpolated as query parameters, and the only raw fragment
 * is the column alias — `s0`, `s1`, … — which this function generates from a
 * loop index and never from user input.
 */
async function sumSharesPerSplit(
  creatorId: string,
  splits: Split[],
): Promise<{
  tipCount: bigint;
  totalAmountRaw: string | null;
  shares: string[];
}> {
  const shareColumns = splits.map(
    (split, i) => Prisma.sql`
      COALESCE(SUM(floor(amount::numeric * ${split.bps}::numeric / 10000)), 0)::text
        AS ${Prisma.raw(`"s${i}"`)}`,
  );

  const rows = await db.$queryRaw<ShareSumRow[]>(Prisma.sql`
    SELECT
      COUNT(*)                                AS "tipCount",
      COALESCE(SUM(amount::numeric), 0)::text AS "totalAmountRaw",
      ${Prisma.join(shareColumns, ",")}
    FROM "Tip"
    WHERE "creatorId" = ${creatorId}
  `);

  const row = rows[0];

  return {
    tipCount: row?.tipCount ?? 0n,
    totalAmountRaw: row?.totalAmountRaw ?? "0",
    shares: splits.map((_, i) => String(row?.[`s${i}`] ?? "0")),
  };
}

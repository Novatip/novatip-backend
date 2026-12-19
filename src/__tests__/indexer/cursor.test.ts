/**
 * __tests__/indexer/cursor.test.ts
 *
 * Covers the idle cursor policy. The regression under test: the cursor only
 * moved when a batch contained a tip, so a quiet stretch left it pinned to the
 * last ledger that had one and every restart re-scanned from there.
 */

import {
  IDLE_CHECK_INTERVAL_MS,
  isIdleCheckDue,
  isRetentionWindowError,
  isSaturatedLedger,
  planBatch,
  planIdleAdvance,
  planRetentionRecovery,
  type LedgerBound,
} from "../../indexer/cursor.js";

const POLL_INTERVAL_MS = 6_000;
/** Stellar closes a ledger roughly every 5s. */
const LEDGER_CLOSE_MS = 5_000;

interface CursorWrite {
  atMs: number;
  ledger: number;
}

interface ReplayResult {
  writes: CursorWrite[];
  startLedger: number;
  persistedCursor: number;
}

/**
 * Replay the poll loop through a stretch with no tip activity, recording every
 * cursor write. Mirrors startIndexer(): read head when the idle check is due,
 * fetch (empty), then advance.
 */
function replayIdlePolls(opts: {
  polls: number;
  startLedger: number;
  savedCursor: number;
  headAtStart: number;
}): ReplayResult {
  const writes: CursorWrite[] = [];
  let now = 0;
  let lastIdleCheckAt: number | null = null;
  let startLedger = opts.startLedger;
  let persistedCursor = opts.savedCursor;

  for (let i = 0; i < opts.polls; i++) {
    let observedHead: number | null = null;

    if (isIdleCheckDue(now, lastIdleCheckAt)) {
      lastIdleCheckAt = now;
      observedHead = opts.headAtStart + Math.floor(now / LEDGER_CLOSE_MS);
    }

    // Batch comes back empty — the quiet period this issue is about.
    const advance = planIdleAdvance(observedHead, startLedger, persistedCursor);

    if (advance) {
      writes.push({ atMs: now, ledger: advance.cursorLedger });
      startLedger = advance.nextStartLedger;
      persistedCursor = advance.cursorLedger;
    }

    now += POLL_INTERVAL_MS;
  }

  return { writes, startLedger, persistedCursor };
}

describe("isIdleCheckDue", () => {
  it("is due on the first poll", () => {
    expect(isIdleCheckDue(0, null)).toBe(true);
  });

  it("is not due again within the interval", () => {
    expect(isIdleCheckDue(1_000 + POLL_INTERVAL_MS, 1_000)).toBe(false);
  });

  it("is due once the interval has elapsed", () => {
    expect(isIdleCheckDue(1_000 + IDLE_CHECK_INTERVAL_MS, 1_000)).toBe(true);
  });

  it("accepts an interval override", () => {
    expect(isIdleCheckDue(500, 0, 1_000)).toBe(false);
    expect(isIdleCheckDue(1_000, 0, 1_000)).toBe(true);
  });
});

describe("planIdleAdvance", () => {
  it("advances past the observed head", () => {
    expect(planIdleAdvance(900, 700, 699)).toEqual({
      nextStartLedger: 901,
      cursorLedger: 900,
    });
  });

  it("does nothing when head was not read this poll", () => {
    expect(planIdleAdvance(null, 700, 699)).toBeNull();
  });

  it("never moves the cursor backwards", () => {
    // INDEXER_START_LEDGER set ahead of the chain.
    expect(planIdleAdvance(500, 900, 0)).toBeNull();
  });

  it("does not rewrite a cursor that is already at head", () => {
    expect(planIdleAdvance(900, 901, 900)).toBeNull();
  });

  it("keeps the cursor one behind the ledger the loop resumes from", () => {
    const advance = planIdleAdvance(900, 700, 0)!;

    expect(advance.cursorLedger).toBe(advance.nextStartLedger - 1);
  });

  it("advances from a fresh install with no saved cursor", () => {
    expect(planIdleAdvance(1_000, 1, 0)).toEqual({
      nextStartLedger: 1_001,
      cursorLedger: 1_000,
    });
  });
});

describe("an idle indexer", () => {
  const oneHourOfPolls = (60 * 60 * 1_000) / POLL_INTERVAL_MS;

  it("advances the cursor even though no tips arrive", () => {
    const { persistedCursor } = replayIdlePolls({
      polls: oneHourOfPolls,
      startLedger: 1_001,
      savedCursor: 1_000,
      headAtStart: 1_000,
    });

    // An hour of ledgers closed; the cursor tracked them rather than staying
    // pinned at 1000.
    expect(persistedCursor).toBeGreaterThan(
      1_000 + (60 * 60 * 1_000) / LEDGER_CLOSE_MS - 20,
    );
  });

  it("throttles writes to at most one per interval", () => {
    const { writes } = replayIdlePolls({
      polls: oneHourOfPolls,
      startLedger: 1_001,
      savedCursor: 1_000,
      headAtStart: 1_000,
    });

    // 600 polls in the hour — without throttling that is 600 writes.
    expect(writes.length).toBeLessThanOrEqual(
      3_600_000 / IDLE_CHECK_INTERVAL_MS + 1,
    );

    for (let i = 1; i < writes.length; i++) {
      expect(writes[i]!.atMs - writes[i - 1]!.atMs).toBeGreaterThanOrEqual(
        IDLE_CHECK_INTERVAL_MS,
      );
    }
  });

  it("resumes near chain head after a restart instead of re-scanning", () => {
    const headAtStart = 1_000;
    const idleDays = 7;
    const polls = (idleDays * 24 * 60 * 60 * 1_000) / POLL_INTERVAL_MS;

    const { persistedCursor } = replayIdlePolls({
      polls,
      startLedger: headAtStart + 1,
      savedCursor: headAtStart,
      headAtStart,
    });

    // Restart path in startIndexer(): savedCursor + 1.
    const resumeLedger = persistedCursor + 1;
    const headNow =
      headAtStart + (idleDays * 24 * 60 * 60 * 1_000) / LEDGER_CLOSE_MS;

    // Before the fix this was headAtStart + 1 — a week of ledgers to re-scan,
    // most of which have long since aged out of RPC event retention.
    expect(headNow - resumeLedger).toBeLessThan(
      IDLE_CHECK_INTERVAL_MS / LEDGER_CLOSE_MS + 1,
    );
  });

  it("does not write the cursor when the chain head has not moved", () => {
    // Head frozen: planIdleAdvance must stop rewriting the same value.
    let writes = 0;
    let persistedCursor = 1_000;
    let startLedger = 1_001;

    for (let i = 0; i < 10; i++) {
      const advance = planIdleAdvance(1_005, startLedger, persistedCursor);
      if (advance) {
        writes++;
        startLedger = advance.nextStartLedger;
        persistedCursor = advance.cursorLedger;
      }
    }

    expect(writes).toBe(1);
  });
});

interface TestEvent extends LedgerBound {
  id: string;
}

describe("planBatch", () => {
  it("returns no events to process and keeps startLedger on an empty batch", () => {
    expect(planBatch<TestEvent>([], 500, 10)).toEqual({
      toProcess: [],
      nextStartLedger: 500,
      cursorLedger: null,
    });
  });

  it("processes all events and advances past maxLedger on a short batch", () => {
    const events: TestEvent[] = [
      { id: "e2", ledger: 105 },
      { id: "e1", ledger: 101 },
      { id: "e3", ledger: 103 },
    ];

    const plan = planBatch(events, 100, 10);

    expect(plan).toEqual({
      toProcess: events,
      nextStartLedger: 106,
      cursorLedger: 105,
    });
  });

  it("holds back events on maxLedger and sets cursorLedger to maxLedger - 1 on a multi-ledger full batch", () => {
    const events: TestEvent[] = [
      { id: "e1", ledger: 200 },
      { id: "e2", ledger: 201 },
      { id: "e3", ledger: 202 },
      { id: "e4", ledger: 202 },
    ];

    const plan = planBatch(events, 200, 4);

    expect(plan).toEqual({
      toProcess: [
        { id: "e1", ledger: 200 },
        { id: "e2", ledger: 201 },
      ],
      nextStartLedger: 202,
      cursorLedger: 201,
    });
  });

  it("processes all events and advances past the ledger on a single-ledger saturated batch", () => {
    const events: TestEvent[] = [
      { id: "e1", ledger: 300 },
      { id: "e2", ledger: 300 },
      { id: "e3", ledger: 300 },
    ];

    const plan = planBatch(events, 300, 3);

    expect(plan).toEqual({
      toProcess: events,
      nextStartLedger: 301,
      cursorLedger: 300,
    });
  });
});

describe("isSaturatedLedger", () => {
  it("returns false for an empty batch", () => {
    expect(isSaturatedLedger<TestEvent>([], 5)).toBe(false);
  });

  it("returns false when the batch is below the limit even on a single ledger", () => {
    const events: TestEvent[] = [
      { id: "e1", ledger: 100 },
      { id: "e2", ledger: 100 },
    ];

    expect(isSaturatedLedger(events, 3)).toBe(false);
  });

  it("returns false when a full batch spans multiple ledgers", () => {
    const events: TestEvent[] = [
      { id: "e1", ledger: 100 },
      { id: "e2", ledger: 100 },
      { id: "e3", ledger: 101 },
    ];

    expect(isSaturatedLedger(events, 3)).toBe(false);
  });

  it("returns true when the batch is at the limit and confined to one ledger", () => {
    const events: TestEvent[] = [
      { id: "e1", ledger: 100 },
      { id: "e2", ledger: 100 },
      { id: "e3", ledger: 100 },
    ];

    expect(isSaturatedLedger(events, 3)).toBe(true);
  });

  it("returns true when the batch exceeds the limit and is confined to one ledger", () => {
    const events: TestEvent[] = [
      { id: "e1", ledger: 100 },
      { id: "e2", ledger: 100 },
      { id: "e3", ledger: 100 },
      { id: "e4", ledger: 100 },
    ];

    expect(isSaturatedLedger(events, 3)).toBe(true);
  });
});

describe("isRetentionWindowError", () => {
  // One matching message per regex pattern in RETENTION_WINDOW_ERROR_PATTERNS,
  // so a regression in any single pattern is caught on its own rather than
  // only through whichever message the end-to-end retention scenario in
  // indexer.test.ts happens to use.
  it("matches the 'within the ledger range' RPC message", () => {
    expect(
      isRetentionWindowError(
        new Error("startLedger must be within the ledger range: 4000-5000"),
      ),
    ).toBe(true);
  });

  it("matches an 'outside ... retention' RPC message", () => {
    expect(
      isRetentionWindowError(
        new Error("requested ledger is outside the retention boundary of this node"),
      ),
    ).toBe(true);
  });

  it("matches a 'retention ... window' RPC message", () => {
    expect(
      isRetentionWindowError(
        new Error("ledger falls beyond the retention window for events"),
      ),
    ).toBe(true);
  });

  it("matches a 'ledger ... too old' RPC message", () => {
    expect(
      isRetentionWindowError(new Error("ledger 4210 is too old to query")),
    ).toBe(true);
  });

  it("matches a 'ledger ... not available' RPC message", () => {
    expect(
      isRetentionWindowError(new Error("ledger 4210 is not available on this node")),
    ).toBe(true);
  });

  it("matches a 'startLedger ... out of range' RPC message", () => {
    expect(
      isRetentionWindowError(
        new Error("startLedger is out of range for the available event history"),
      ),
    ).toBe(true);
  });

  it("matches an 'oldest ... ledger' RPC message", () => {
    expect(
      isRetentionWindowError(
        new Error("requested start precedes the oldest ledger kept by this RPC"),
      ),
    ).toBe(true);
  });

  it("matches a plain string error, not just Error instances", () => {
    expect(isRetentionWindowError("startLedger too old for this node")).toBe(true);
  });

  it("returns false for a clearly unrelated error", () => {
    expect(
      isRetentionWindowError(new Error("ECONNREFUSED while dialing the RPC")),
    ).toBe(false);
    expect(isRetentionWindowError(new Error("database connection reset"))).toBe(
      false,
    );
  });
});

describe("planRetentionRecovery", () => {
  it("jumps the next fetch to the observed head and persists head - 1", () => {
    expect(planRetentionRecovery(5_000, 101)).toEqual({
      nextStartLedger: 5_000,
      cursorLedger: 4_999,
    });
  });

  it("returns null when the observed head equals the current start ledger", () => {
    expect(planRetentionRecovery(5_000, 5_000)).toBeNull();
  });

  it("returns null when the observed head is behind the current start ledger", () => {
    expect(planRetentionRecovery(4_999, 5_000)).toBeNull();
  });

  it("returns null for a non-finite observed head", () => {
    expect(planRetentionRecovery(Number.NaN, 101)).toBeNull();
    expect(planRetentionRecovery(Number.POSITIVE_INFINITY, 101)).toBeNull();
  });
});

/**
 * __tests__/webhooks/event-filter.test.ts
 *
 * Covers the webhook event-type filter (#401): a webhook registered before a
 * future second event type exists must keep receiving only what it always
 * did, with no silent opt-in.
 *
 * - createWebhook defaults a new webhook's `events` to ["tip.received"] when
 *   none is given, and stores an explicit list when one is.
 * - setWebhookEvents replaces the subscribed list, scoped to the owner.
 * - dispatchWebhooks only delivers to a webhook whose `events` includes the
 *   event being sent.
 *
 * config.ts validates required env vars at module load, so those are set
 * before the module graph is imported.
 */

import { jest } from "@jest/globals";

process.env["DATABASE_URL"] ??= "postgresql://user:pass@localhost:5432/test";
process.env["JWT_SECRET"] ??= "test-secret-not-used-for-signing";
process.env["TIP_SPLITTER_CONTRACT_ID"] ??= `C${"A".repeat(55)}`;

const { createFakeDb } = await import("./fake-db.helper.js");

type Fake = ReturnType<typeof createFakeDb>;

let fake: Fake;

jest.unstable_mockModule("../../db.js", () => ({
  db: new Proxy(
    {},
    {
      get: (_target, property: string) =>
        (fake.db as Record<string, unknown>)[property],
    },
  ),
  disconnectDb: async (): Promise<void> => undefined,
}));

const { createWebhook, setWebhookEvents, dispatchWebhooks } = await import(
  "../../modules/webhooks/webhooks.service.js"
);

const CREATOR = "creator_alice";
const OTHER_CREATOR = "creator_bob";

beforeEach(() => {
  fake = createFakeDb();
});

describe("createWebhook events default", () => {
  it("defaults to tip.received when no events are given", async () => {
    fake.seedCreator({ id: CREATOR, jarId: "@alice" });
    const webhook = await createWebhook(
      CREATOR,
      "https://hooks.example.com/novatip",
      "s".repeat(32),
    );

    expect(webhook.events).toEqual(["tip.received"]);
  });

  it("stores an explicit events list when one is given", async () => {
    fake.seedCreator({ id: CREATOR, jarId: "@alice" });
    const webhook = await createWebhook(
      CREATOR,
      "https://hooks.example.com/novatip",
      "s".repeat(32),
      ["tip.received"],
    );

    expect(webhook.events).toEqual(["tip.received"]);
  });
});

describe("setWebhookEvents", () => {
  it("replaces the subscribed events for a webhook the caller owns", async () => {
    const webhook = fake.seedWebhook({
      creatorId: CREATOR,
      events: ["tip.received"],
    });

    const updated = await setWebhookEvents(CREATOR, webhook.id, []);

    expect(updated).toMatchObject({ id: webhook.id });
    expect(fake.webhooks.get(webhook.id)?.events).toEqual([]);
  });

  it("returns null for a webhook belonging to another creator, and leaves it alone", async () => {
    const webhook = fake.seedWebhook({
      creatorId: OTHER_CREATOR,
      events: ["tip.received"],
    });

    await expect(
      setWebhookEvents(CREATOR, webhook.id, []),
    ).resolves.toBeNull();
    expect(fake.webhooks.get(webhook.id)?.events).toEqual(["tip.received"]);
  });
});

describe("dispatchWebhooks respects the event-type filter", () => {
  const mockFetch = jest.fn<typeof fetch>();
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => "ok",
    } as unknown as Response);
    globalThis.fetch = mockFetch as unknown as typeof fetch;
  });

  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  const tip = {
    jarId: "@alice",
    from: `G${"A".repeat(55)}`,
    amount: 25_000_000n,
    message: "nice work",
    ledger: 1_234,
    timestamp: "2026-01-01T00:00:00Z",
    txHash: "a".repeat(64),
  };

  it("delivers to a webhook subscribed to tip.received (the default)", async () => {
    fake.seedCreator({ id: CREATOR, jarId: "@alice" });
    fake.seedWebhook({
      creatorId: CREATOR,
      url: "https://hooks.example.com/live",
      events: ["tip.received"],
    });

    await dispatchWebhooks(tip);

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0]?.[0]).toBe("https://hooks.example.com/live");
  });

  it("delivers nothing to a webhook not subscribed to tip.received", async () => {
    fake.seedCreator({ id: CREATOR, jarId: "@alice" });
    fake.seedWebhook({ creatorId: CREATOR, events: [] });

    await dispatchWebhooks(tip);

    expect(mockFetch).not.toHaveBeenCalled();
    expect(fake.deliveries).toHaveLength(0);
  });

  it("skips only the unsubscribed one when a creator has both", async () => {
    fake.seedCreator({ id: CREATOR, jarId: "@alice" });
    fake.seedWebhook({
      creatorId: CREATOR,
      url: "https://hooks.example.com/subscribed",
      events: ["tip.received"],
    });
    fake.seedWebhook({
      creatorId: CREATOR,
      url: "https://hooks.example.com/unsubscribed",
      events: [],
    });

    await dispatchWebhooks(tip);

    expect(mockFetch.mock.calls.map((call) => call[0])).toEqual([
      "https://hooks.example.com/subscribed",
    ]);
  });

  it("stops deliveries once unsubscribed via setWebhookEvents, and resumes after resubscribing", async () => {
    fake.seedCreator({ id: CREATOR, jarId: "@alice" });
    const webhook = fake.seedWebhook({
      creatorId: CREATOR,
      url: "https://hooks.example.com/live",
      events: ["tip.received"],
    });

    await dispatchWebhooks(tip);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    await setWebhookEvents(CREATOR, webhook.id, []);
    await dispatchWebhooks(tip);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    await setWebhookEvents(CREATOR, webhook.id, ["tip.received"]);
    await dispatchWebhooks(tip);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});

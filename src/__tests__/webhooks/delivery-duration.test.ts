/**
 * __tests__/webhooks/delivery-duration.test.ts
 *
 * Regression test for #402: novatip_webhook_delivery_duration_seconds must
 * measure only the HTTP round-trip to the receiver, not the database write
 * that records the delivery attempt afterward. Injects an artificial delay
 * into the DB write and asserts it never reaches the recorded duration.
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

const recordWebhookDurationMock = jest.fn<(seconds: number) => void>();

jest.unstable_mockModule("../../modules/metrics/metrics.service.js", () => ({
  recordWebhookDecryptError: jest.fn(),
  recordWebhookDelivery: jest.fn(),
  recordWebhookDuration: recordWebhookDurationMock,
}));

const { dispatchWebhooks } = await import(
  "../../modules/webhooks/webhooks.service.js"
);

const CREATOR = "creator_alice";

/** Artificial delay injected into the DB write, in milliseconds. */
const DB_WRITE_DELAY_MS = 300;

beforeEach(() => {
  jest.clearAllMocks();
  fake = createFakeDb();

  // Inject an artificial delay into the database write that records the
  // delivery attempt, so an unfixed bug (duration measured after this write)
  // would show up as a duration close to or above DB_WRITE_DELAY_MS.
  const originalCreate = fake.db.webhookDelivery.create.bind(
    fake.db.webhookDelivery,
  );
  fake.db.webhookDelivery.create = (async (
    ...args: Parameters<typeof originalCreate>
  ) => {
    await new Promise((resolve) => setTimeout(resolve, DB_WRITE_DELAY_MS));
    return originalCreate(...args);
  }) as typeof originalCreate;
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

describe("webhook delivery duration", () => {
  it("excludes the database write from the recorded duration", async () => {
    fake.seedCreator({ id: CREATOR, jarId: "@alice" });
    fake.seedWebhook({ creatorId: CREATOR, url: "https://hooks.example.com/live" });

    const realFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => "ok",
    })) as unknown as typeof fetch;

    try {
      await dispatchWebhooks(tip);
    } finally {
      globalThis.fetch = realFetch;
    }

    expect(recordWebhookDurationMock).toHaveBeenCalledTimes(1);
    const recordedSeconds = recordWebhookDurationMock.mock.calls[0]?.[0];
    expect(recordedSeconds).toBeDefined();
    // The injected DB delay is 300ms; a duration that included it would be
    // at or above 0.3s. The HTTP round-trip itself is a resolved promise
    // with no real network latency, so well under half that is a duration
    // that could not possibly include the DB write.
    expect(recordedSeconds as number).toBeLessThan(DB_WRITE_DELAY_MS / 1000 / 2);
  });
});

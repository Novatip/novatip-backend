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

const {
  listWebhooks,
  rotateWebhookSecret,
  setWebhookEnabled,
  setWebhookEvents,
} = await import("../../modules/webhooks/webhooks.service.js");

const CREATOR = "creator_failure_streak";

beforeEach(() => {
  fake = createFakeDb();
});

describe("webhook failure streak in API responses", () => {
  it("reports a non-zero consecutiveFailures streak on list and update", async () => {
    const webhook = fake.seedWebhook({
      creatorId: CREATOR,
      consecutiveFailures: 3,
    });

    const listed = await listWebhooks(CREATOR);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: webhook.id,
      consecutiveFailures: 3,
    });

    const disabled = await setWebhookEnabled(CREATOR, webhook.id, false);
    expect(disabled).toMatchObject({
      id: webhook.id,
      enabled: false,
      consecutiveFailures: 3,
    });

    const eventsUpdated = await setWebhookEvents(CREATOR, webhook.id, [
      "tip.received",
    ]);
    expect(eventsUpdated).toMatchObject({
      id: webhook.id,
      consecutiveFailures: 3,
    });
  });

  it("reports the streak when rotating the signing secret without changing the secret response", async () => {
    const webhook = fake.seedWebhook({
      creatorId: CREATOR,
      secret: "original-secret-value-32-chars-x",
      consecutiveFailures: 4,
    });
    const newSecret = "rotated-secret-value-32-chars-xy";

    const rotated = await rotateWebhookSecret(CREATOR, webhook.id, newSecret);

    expect(rotated).toMatchObject({
      id: webhook.id,
      consecutiveFailures: 4,
    });
    expect(rotated?.secret).toBe(newSecret);
    expect(fake.webhooks.get(webhook.id)?.secret).not.toBe(newSecret);
  });
});

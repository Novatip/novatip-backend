import { jest } from "@jest/globals";
import type { TipEvent } from "@novatip/sdk";

process.env["DATABASE_URL"] ??= "postgresql://localhost:5432/test";
process.env["JWT_SECRET"] ??= "test-secret-at-least-32-chars-long-123456";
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

const { config } = await import("../../config.js");
const { dispatchWebhooks, sendTestPing, setWebhookEnabled } =
  await import("../../modules/webhooks/webhooks.service.js");

const CREATOR = "creator_auto_disable";
const tip: TipEvent = {
  jarId: "@auto-disable",
  from: `G${"A".repeat(55)}`,
  amount: 25_000_000n,
  message: "test tip",
  ledger: 1234,
  timestamp: "2026-01-01T00:00:00Z",
  txHash: "auto-disable-test",
};

const mockFetch = jest.fn<typeof fetch>();
const realFetch = globalThis.fetch;

beforeEach(() => {
  fake = createFakeDb();
  fake.seedCreator({ id: CREATOR, jarId: tip.jarId });
  mockFetch.mockReset();
  mockFetch.mockResolvedValue(new Response("failed", { status: 500 }));
  globalThis.fetch = mockFetch as unknown as typeof fetch;
  Reflect.set(config.webhooks, "autoDisableAfter", 2);
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

describe("automatic webhook deactivation", () => {
  it("keeps a webhook enabled below the threshold and increments its streak", async () => {
    const webhook = fake.seedWebhook({ creatorId: CREATOR });

    await dispatchWebhooks(tip);

    expect(fake.webhooks.get(webhook.id)).toMatchObject({
      enabled: true,
      consecutiveFailures: 1,
    });
    expect(
      fake.notifications.filter(
        (notification) =>
          (notification.payload as { autoDisabled?: boolean }).autoDisabled,
      ),
    ).toHaveLength(0);
  });

  it("disables at the threshold and notifies the creator with the reason", async () => {
    const webhook = fake.seedWebhook({ creatorId: CREATOR });

    await dispatchWebhooks(tip);
    await dispatchWebhooks({ ...tip, txHash: "auto-disable-second" });

    expect(fake.webhooks.get(webhook.id)).toMatchObject({
      enabled: false,
      consecutiveFailures: 2,
    });
    const notifications = fake.notifications.filter(
      (notification) =>
        (notification.payload as { autoDisabled?: boolean }).autoDisabled,
    );
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      creatorId: CREATOR,
      type: "WEBHOOK_FAILED",
      payload: {
        webhookId: webhook.id,
        autoDisabled: true,
        consecutiveFailures: 2,
        message:
          "This webhook was automatically disabled after 2 consecutive failed deliveries. Fix the endpoint, then re-enable it in webhook settings.",
      },
    });

    const callsAtDisable = mockFetch.mock.calls.length;
    await dispatchWebhooks({ ...tip, txHash: "auto-disable-after" });
    expect(mockFetch).toHaveBeenCalledTimes(callsAtDisable);
  });

  it("resets the streak after a successful automatic delivery", async () => {
    const webhook = fake.seedWebhook({ creatorId: CREATOR });
    await dispatchWebhooks(tip);
    mockFetch.mockResolvedValueOnce(new Response("ok", { status: 200 }));
    await dispatchWebhooks({ ...tip, txHash: "auto-disable-success" });

    expect(fake.webhooks.get(webhook.id)).toMatchObject({
      enabled: true,
      consecutiveFailures: 0,
    });

    await dispatchWebhooks({ ...tip, txHash: "auto-disable-after-success" });
    expect(fake.webhooks.get(webhook.id)).toMatchObject({
      enabled: true,
      consecutiveFailures: 1,
    });
  });

  it("resets the streak when an in-flight success follows automatic deactivation", async () => {
    Reflect.set(config.webhooks, "autoDisableAfter", 1);
    Reflect.set(config.webhooks, "deliveryConcurrency", 2);
    const webhook = fake.seedWebhook({ creatorId: CREATOR });
    let resolveSuccess!: (response: Response) => void;
    mockFetch
      .mockResolvedValueOnce(new Response("failed", { status: 500 }))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveSuccess = resolve;
          }),
      );

    const failingDispatch = dispatchWebhooks(tip);
    const successfulDispatch = dispatchWebhooks({
      ...tip,
      txHash: "auto-disable-in-flight-success",
    });

    await failingDispatch;
    expect(fake.webhooks.get(webhook.id)).toMatchObject({
      enabled: false,
      consecutiveFailures: 1,
    });

    resolveSuccess(new Response("ok", { status: 200 }));
    await successfulDispatch;

    expect(fake.webhooks.get(webhook.id)).toMatchObject({
      enabled: false,
      consecutiveFailures: 0,
    });
  });

  it("resets the streak when re-enabled through the management service", async () => {
    const webhook = fake.seedWebhook({ creatorId: CREATOR });
    await dispatchWebhooks(tip);
    await dispatchWebhooks({ ...tip, txHash: "auto-disable-failure-two" });
    expect(fake.webhooks.get(webhook.id)?.consecutiveFailures).toBe(2);

    await setWebhookEnabled(CREATOR, webhook.id, false);
    await setWebhookEnabled(CREATOR, webhook.id, true);

    expect(fake.webhooks.get(webhook.id)).toMatchObject({
      enabled: true,
      consecutiveFailures: 0,
    });
  });

  it("does not change the streak for test pings, including failed pings", async () => {
    const webhook = fake.seedWebhook({
      creatorId: CREATOR,
      consecutiveFailures: 1,
    });

    await expect(sendTestPing(CREATOR, webhook.id)).resolves.toMatchObject({
      success: false,
      statusCode: 500,
    });

    expect(fake.webhooks.get(webhook.id)?.consecutiveFailures).toBe(1);
    expect(fake.webhooks.get(webhook.id)?.enabled).toBe(true);
  });

  it("tracks failures without deactivating when the threshold is zero", async () => {
    Reflect.set(config.webhooks, "autoDisableAfter", 0);
    const webhook = fake.seedWebhook({ creatorId: CREATOR });

    await dispatchWebhooks(tip);
    await dispatchWebhooks({ ...tip, txHash: "auto-disable-zero-two" });
    await dispatchWebhooks({ ...tip, txHash: "auto-disable-zero-three" });

    expect(fake.webhooks.get(webhook.id)).toMatchObject({
      enabled: true,
      consecutiveFailures: 3,
    });
    expect(
      fake.notifications.filter(
        (notification) =>
          (notification.payload as { autoDisabled?: boolean }).autoDisabled,
      ),
    ).toHaveLength(0);
  });

  it("serializes concurrent failures and emits one deactivation notification", async () => {
    const webhook = fake.seedWebhook({ creatorId: CREATOR });

    await Promise.all([
      dispatchWebhooks(tip),
      dispatchWebhooks({ ...tip, txHash: "auto-disable-concurrent" }),
    ]);

    expect(fake.webhooks.get(webhook.id)).toMatchObject({
      enabled: false,
      consecutiveFailures: 2,
    });
    expect(
      fake.notifications.filter(
        (notification) =>
          (notification.payload as { autoDisabled?: boolean }).autoDisabled,
      ),
    ).toHaveLength(1);
  });
});

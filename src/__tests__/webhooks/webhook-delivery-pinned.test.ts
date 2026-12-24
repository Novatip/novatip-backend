import { jest } from "@jest/globals";
import type { TipEvent } from "@novatip/sdk";
import type { WebhookDestination } from "../../modules/webhooks/webhook-url.js";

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

jest.unstable_mockModule("../../modules/webhooks/webhook-url.js", () => ({
  assertWebhookDestinationAllowed: async (
    _rawUrl: string,
  ): Promise<WebhookDestination> => ({ address: "127.0.0.1", family: 4 }),
  assertWebhookUrlForRegistration: (): void => undefined,
}));

const { startLocalHttpsServer, trustWebhookTestCertificate } =
  await import("./webhook-server.helper.js");
type LocalHttpsServer = Awaited<ReturnType<typeof startLocalHttpsServer>>;

const { config } = await import("../../config.js");
const { dispatchWebhooks } =
  await import("../../modules/webhooks/webhooks.service.js");

const CREATOR = "creator_pinned_delivery";
const mockFetch = jest.fn<typeof fetch>();
const realFetch = globalThis.fetch;

let localServer: LocalHttpsServer;
let restoreTrust: () => void;
let handler: (
  req: import("node:http").IncomingMessage,
  res: import("node:http").ServerResponse,
) => void = (_req, res) => {
  res.writeHead(500);
  res.end();
};

const tip: TipEvent = {
  jarId: "@pinned-delivery",
  from: `G${"A".repeat(55)}`,
  amount: 25_000_000n,
  message: "Thanks",
  ledger: 1_234,
  timestamp: "2026-10-20T12:34:56.000Z",
  txHash: "b".repeat(64),
};

beforeAll(async () => {
  restoreTrust = trustWebhookTestCertificate();
  localServer = await startLocalHttpsServer((req, res) => handler(req, res));
});

afterAll(async () => {
  await localServer.close();
  restoreTrust();
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  fake = createFakeDb();
  fake.seedCreator({ id: CREATOR, jarId: tip.jarId });
  mockFetch.mockReset();
  mockFetch.mockRejectedValue(new Error("plain fetch fallback must not run"));
  globalThis.fetch = mockFetch as unknown as typeof fetch;
});

describe("pinned HTTPS webhook delivery", () => {
  it("truncates an oversized response body over the pinned HTTPS path", async () => {
    const webhook = fake.seedWebhook({
      creatorId: CREATOR,
      url: localServer.url,
      secret: "pinned-path-secret-32-characters",
    });
    const cap = config.webhooks.maxBodySize;
    const oversized = "x".repeat(cap * 4);
    handler = (_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(oversized);
    };

    await dispatchWebhooks(tip);

    expect(mockFetch).not.toHaveBeenCalled();
    expect(fake.deliveries).toHaveLength(1);
    expect(fake.deliveries[0]).toMatchObject({
      webhookId: webhook.id,
      statusCode: 200,
      success: true,
    });
    expect(fake.deliveries[0]?.response).toBe("x".repeat(cap));
    expect(Buffer.byteLength(fake.deliveries[0]?.response ?? "", "utf8")).toBe(
      cap,
    );
  });

  it("aborts a pinned HTTPS response mid-body and records the delivery as a failure", async () => {
    const webhook = fake.seedWebhook({
      creatorId: CREATOR,
      url: localServer.url,
      secret: "pinned-path-secret-32-characters",
    });
    const originalTimeout = config.webhooks.timeoutMs;
    Reflect.set(config.webhooks, "timeoutMs", 250);
    let serverClosed!: () => void;
    const closed = new Promise<void>((resolve) => {
      serverClosed = resolve;
    });
    let wroteBody = false;

    handler = (req, res) => {
      res.on("error", () => undefined);
      res.writeHead(200, { "content-type": "text/plain" });
      res.write("partial body that never ends");
      wroteBody = true;
      const markClosed = (): void => {
        if (!res.writableEnded) serverClosed();
      };
      res.on("close", markClosed);
      req.on("aborted", markClosed);
    };

    try {
      await dispatchWebhooks(tip);

      let closeTimer: ReturnType<typeof setTimeout> | undefined;
      const closedInTime = await Promise.race([
        closed.then(() => true),
        new Promise<boolean>((resolve) => {
          closeTimer = setTimeout(() => resolve(false), 1_000);
        }),
      ]);
      if (closeTimer !== undefined) clearTimeout(closeTimer);

      expect(wroteBody).toBe(true);
      expect(closedInTime).toBe(true);
      expect(mockFetch).not.toHaveBeenCalled();
      expect(fake.deliveries).toHaveLength(1);
      expect(fake.deliveries[0]).toMatchObject({
        webhookId: webhook.id,
        statusCode: 200,
        success: false,
      });
      expect(fake.deliveries[0]?.response).toMatch(/AbortError|aborted/i);
      expect(fake.webhooks.get(webhook.id)?.consecutiveFailures).toBe(1);
    } finally {
      Reflect.set(config.webhooks, "timeoutMs", originalTimeout);
    }
  });
});

import { afterAll, afterEach, describe, expect, it, jest } from "@jest/globals";
import { readFile } from "node:fs/promises";

const DATABASE_URL = process.env["DATABASE_URL"];
const describeIf = DATABASE_URL ? describe : describe.skip;

process.env["DATABASE_URL"] ??= "postgresql://localhost:5432/test";
process.env["MAX_WEBHOOKS_PER_CREATOR"] = "3";
process.env["WEBHOOK_ENCRYPTION_KEY"] ??= "a".repeat(64);
process.env["WEBHOOK_ALLOW_PRIVATE_HOSTS"] = "true";
process.env["JWT_SECRET"] ??= "integration-test-secret-not-used-long-enough";
process.env["TIP_SPLITTER_CONTRACT_ID"] ??= `C${"A".repeat(55)}`;

const { db: prisma, disconnectDb } = await import("../../db.js");
const { createWebhook, deleteWebhook, dispatchWebhooks } =
  await import("../../modules/webhooks/webhooks.service.js");

describeIf("Webhook Postgres integration", () => {
  const creatorIds: string[] = [];
  let creatorSequence = 0;

  async function createCreator() {
    const suffix = `${Date.now()}-${++creatorSequence}`;
    const creator = await prisma.creator.create({
      data: {
        walletAddress: `GTEST${suffix}`,
        slug: `webhook-test-${suffix}`,
        jarId: `@webhook-test-${suffix}`,
      },
    });
    creatorIds.push(creator.id);
    return creator;
  }

  afterAll(async () => {
    await disconnectDb();
  });

  afterEach(async () => {
    for (const creatorId of creatorIds.splice(0)) {
      const webhooks = await prisma.webhook.findMany({
        where: { creatorId },
        select: { id: true },
      });
      await prisma.webhookDelivery.deleteMany({
        where: { webhookId: { in: webhooks.map(({ id }) => id) } },
      });
      await prisma.webhook.deleteMany({ where: { creatorId } });
      await prisma.creator.deleteMany({ where: { id: creatorId } });
    }
  });

  it("keeps concurrent registrations at the per-creator cap", async () => {
    const creator = await createCreator();
    await createWebhook(
      creator.id,
      "https://hooks.example.com/one",
      "s".repeat(24),
    );
    await createWebhook(
      creator.id,
      "https://hooks.example.com/two",
      "s".repeat(24),
    );

    const attempts = await Promise.allSettled([
      createWebhook(
        creator.id,
        "https://hooks.example.com/three",
        "s".repeat(24),
      ),
      createWebhook(
        creator.id,
        "https://hooks.example.com/four",
        "s".repeat(24),
      ),
    ]);

    expect(
      attempts.filter(({ status }) => status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      await prisma.webhook.count({ where: { creatorId: creator.id } }),
    ).toBe(3);
  });

  it("allows only one concurrent registration of a normalized duplicate URL", async () => {
    const creator = await createCreator();
    const attempts = await Promise.allSettled([
      createWebhook(
        creator.id,
        "https://hooks.example.com/race/",
        "s".repeat(24),
      ),
      createWebhook(
        creator.id,
        "https://Hooks.Example.com/race",
        "s".repeat(24),
      ),
    ]);

    expect(
      attempts.filter(({ status }) => status === "fulfilled"),
    ).toHaveLength(1);
    expect(attempts.filter(({ status }) => status === "rejected")).toHaveLength(
      1,
    );
    expect(attempts.find(({ status }) => status === "rejected")).toMatchObject({
      reason: { statusCode: 409, code: "WEBHOOK_URL_EXISTS" },
    });
    expect(
      await prisma.webhook.count({ where: { creatorId: creator.id } }),
    ).toBe(1);
  });

  it("normalizes duplicate URLs and preserves delivery and notification history in the migration", async () => {
    const migration = await readFile(
      new URL(
        "../../../prisma/migrations/20261129000001_unique_webhook_url/migration.sql",
        import.meta.url,
      ),
      "utf8",
    );

    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`
        CREATE TEMP TABLE "Webhook" (
          "id" TEXT PRIMARY KEY,
          "creatorId" TEXT NOT NULL,
          "url" TEXT NOT NULL,
          "createdAt" TIMESTAMPTZ NOT NULL
        )
      `);
      await tx.$executeRawUnsafe(`
        CREATE INDEX "Webhook_creatorId_idx" ON "Webhook"("creatorId")
      `);
      await tx.$executeRawUnsafe(`
        CREATE TEMP TABLE "WebhookDelivery" (
          "id" TEXT PRIMARY KEY,
          "webhookId" TEXT NOT NULL
        )
      `);
      await tx.$executeRawUnsafe(`
        CREATE TEMP TABLE "Notification" (
          "id" TEXT PRIMARY KEY,
          "payload" JSONB NOT NULL
        )
      `);
      await tx.$executeRawUnsafe(`
        INSERT INTO "Webhook" ("id", "creatorId", "url", "createdAt") VALUES
          ('oldest', 'creator-a', 'https://Hooks.Example.com/a/', '2026-01-01'),
          ('duplicate', 'creator-a', 'https://hooks.example.com/a', '2026-01-02'),
          ('other-creator', 'creator-b', 'https://hooks.example.com/a/', '2026-01-03')
      `);
      await tx.$executeRawUnsafe(`
        INSERT INTO "WebhookDelivery" ("id", "webhookId") VALUES
          ('delivery-oldest', 'oldest'),
          ('delivery-duplicate', 'duplicate')
      `);
      await tx.$executeRawUnsafe(`
        INSERT INTO "Notification" ("id", "payload") VALUES
          ('notification-duplicate', '{"webhookId":"duplicate"}')
      `);

      for (const statement of migration.split(/;\s*/).filter(Boolean)) {
        await tx.$executeRawUnsafe(statement);
      }

      const remaining = await tx.$queryRawUnsafe<
        Array<{ id: string; creatorId: string; url: string }>
      >(`SELECT "id", "creatorId", "url" FROM "Webhook" ORDER BY "creatorId"`);
      expect(remaining).toEqual([
        {
          id: "oldest",
          creatorId: "creator-a",
          url: "https://hooks.example.com/a",
        },
        {
          id: "other-creator",
          creatorId: "creator-b",
          url: "https://hooks.example.com/a",
        },
      ]);

      const deliveries = await tx.$queryRawUnsafe<
        Array<{ id: string; webhookId: string }>
      >(`SELECT "id", "webhookId" FROM "WebhookDelivery" ORDER BY "id"`);
      expect(deliveries).toEqual([
        { id: "delivery-duplicate", webhookId: "oldest" },
        { id: "delivery-oldest", webhookId: "oldest" },
      ]);
      const notifications = await tx.$queryRawUnsafe<
        Array<{ payload: { webhookId: string } }>
      >(`SELECT "payload" FROM "Notification"`);
      expect(notifications[0]?.payload.webhookId).toBe("oldest");

      await tx.$executeRawUnsafe(
        `DROP TABLE "Notification", "WebhookDelivery", "Webhook"`,
      );
    });
  });

  it("deletes delivery history and its webhook in one operation", async () => {
    const creator = await createCreator();
    const webhook = await createWebhook(
      creator.id,
      "https://hooks.example.com/delete-test",
      "s".repeat(24),
    );
    const originalFetch = globalThis.fetch;
    const fetchMock = jest.fn<typeof fetch>().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => "ok",
    } as Response);

    try {
      globalThis.fetch = fetchMock;
      await dispatchWebhooks({
        jarId: creator.jarId,
        from: `G${"A".repeat(55)}`,
        amount: 1n,
        message: "integration test",
        ledger: 1,
        timestamp: new Date().toISOString(),
        txHash: `integration-${Date.now()}-${creator.id}`,
      });

      expect(
        await prisma.webhookDelivery.count({
          where: { webhookId: webhook.id },
        }),
      ).toBe(1);
      await expect(deleteWebhook(creator.id, webhook.id)).resolves.toBe(true);

      expect(
        await prisma.webhookDelivery.count({
          where: { webhookId: webhook.id },
        }),
      ).toBe(0);
      expect(await prisma.webhook.count({ where: { id: webhook.id } })).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

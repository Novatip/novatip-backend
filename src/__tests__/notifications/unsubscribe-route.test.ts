/**
 * __tests__/notifications/unsubscribe-route.test.ts
 *
 * Tests for GET/POST /api/v1/notifications/unsubscribe (#374), the
 * unauthenticated one-click opt-out linked from the List-Unsubscribe header.
 */

import { describe, it, expect, afterEach } from "@jest/globals";
import Fastify, { type FastifyInstance } from "fastify";
import { db } from "../../db.js";
import { unsubscribeRoutes } from "../../modules/notifications/unsubscribe.routes.js";
import { unsubscribeToken } from "../../modules/notifications/unsubscribe-token.js";

describe("GET/POST /notifications/unsubscribe", () => {
  let app: FastifyInstance;

  afterEach(async () => {
    await app.close();
  });

  async function buildApp(): Promise<FastifyInstance> {
    const instance = Fastify();
    await instance.register(unsubscribeRoutes, { prefix: "/notifications" });
    return instance;
  }

  it("turns off email notifications for a valid token, with no authentication", async () => {
    app = await buildApp();

    const creator = await db.creator.create({
      data: {
        walletAddress: "GUNSUBSCRIBE1",
        slug: "unsubtest1",
        jarId: "@unsubtest1",
        emailEnabled: true,
      },
    });
    const token = unsubscribeToken(creator.id);

    const response = await app.inject({
      method: "GET",
      url: `/notifications/unsubscribe?creator=${creator.id}&token=${token}`,
    });

    expect(response.statusCode).toBe(200);

    const updated = await db.creator.findUnique({ where: { id: creator.id } });
    expect(updated?.emailEnabled).toBe(false);
  });

  it("supports POST for one-click (List-Unsubscribe-Post) clients", async () => {
    app = await buildApp();

    const creator = await db.creator.create({
      data: {
        walletAddress: "GUNSUBSCRIBE2",
        slug: "unsubtest2",
        jarId: "@unsubtest2",
        emailEnabled: true,
      },
    });
    const token = unsubscribeToken(creator.id);

    const response = await app.inject({
      method: "POST",
      url: `/notifications/unsubscribe?creator=${creator.id}&token=${token}`,
    });

    expect(response.statusCode).toBe(200);

    const updated = await db.creator.findUnique({ where: { id: creator.id } });
    expect(updated?.emailEnabled).toBe(false);
  });

  it("rejects a forged or mismatched token without changing the preference", async () => {
    app = await buildApp();

    const creator = await db.creator.create({
      data: {
        walletAddress: "GUNSUBSCRIBE3",
        slug: "unsubtest3",
        jarId: "@unsubtest3",
        emailEnabled: true,
      },
    });

    const response = await app.inject({
      method: "GET",
      url: `/notifications/unsubscribe?creator=${creator.id}&token=not-the-right-token`,
    });

    expect(response.statusCode).toBe(403);

    const unchanged = await db.creator.findUnique({ where: { id: creator.id } });
    expect(unchanged?.emailEnabled).toBe(true);
  });

  it("rejects a token issued for a different creator", async () => {
    app = await buildApp();

    const creator = await db.creator.create({
      data: {
        walletAddress: "GUNSUBSCRIBE4",
        slug: "unsubtest4",
        jarId: "@unsubtest4",
        emailEnabled: true,
      },
    });
    const otherToken = unsubscribeToken("some-other-creator-id");

    const response = await app.inject({
      method: "GET",
      url: `/notifications/unsubscribe?creator=${creator.id}&token=${otherToken}`,
    });

    expect(response.statusCode).toBe(403);

    const unchanged = await db.creator.findUnique({ where: { id: creator.id } });
    expect(unchanged?.emailEnabled).toBe(true);
  });

  it("returns 400 when the query is missing creator or token", async () => {
    app = await buildApp();

    const response = await app.inject({
      method: "GET",
      url: "/notifications/unsubscribe",
    });

    expect(response.statusCode).toBe(400);
  });

  it("does not require authentication", async () => {
    app = await buildApp();

    const creator = await db.creator.create({
      data: {
        walletAddress: "GUNSUBSCRIBE5",
        slug: "unsubtest5",
        jarId: "@unsubtest5",
        emailEnabled: true,
      },
    });
    const token = unsubscribeToken(creator.id);

    const response = await app.inject({
      method: "GET",
      url: `/notifications/unsubscribe?creator=${creator.id}&token=${token}`,
      // Deliberately no authorization header.
    });

    expect(response.statusCode).toBe(200);
  });
});

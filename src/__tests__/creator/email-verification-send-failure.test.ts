import { jest } from "@jest/globals";
import Fastify from "fastify";
import jwt from "@fastify/jwt";

const updateProfileMock = jest.fn(async () => ({
  id: "c1",
  slug: "alice",
  displayName: "Alice",
  email: "alice@example.com",
  emailVerifiedAt: null,
}));
const isInCooldownMock = jest.fn(async () => false);
const recordCooldownMock = jest.fn(async () => undefined);
const sendEmailMock = jest.fn(async () => {
  throw new Error("Resend 503");
});

jest.unstable_mockModule("../../modules/creator/creator.service.js", () => ({
  claimSlug: jest.fn(),
  renameSlug: jest.fn(),
  getCreatorBySlug: jest.fn(),
  isSlugAvailable: jest.fn(),
  updateProfile: updateProfileMock,
  updateCreatorSplits: jest.fn(),
  isEmailVerificationInCooldown: isInCooldownMock,
  recordEmailVerificationCooldown: recordCooldownMock,
}));

jest.unstable_mockModule("../../modules/email/email.service.js", () => ({
  sendEmailVerificationEmail: sendEmailMock,
}));

jest.unstable_mockModule("../../db.js", () => ({
  db: { creator: { findFirst: jest.fn(), updateMany: jest.fn() }, tip: {} },
}));

const { creatorRoutes } = await import(
  "../../modules/creator/creator.routes.js"
);

describe("PATCH /me email verification send failure", () => {
  it("returns 200 with updated profile and does not burn cooldown when email send fails", async () => {
    const app = Fastify();
    await app.register(jwt, { secret: "test-secret" });
    app.decorate("authenticate", async (req) => {
      (req as unknown as { user: { sub: string; wallet: string; slug: string } }).user = {
        sub: "c1",
        wallet: "GABC",
        slug: "alice",
      };
    });
    await app.register(creatorRoutes);

    const res = await app.inject({
      method: "PATCH",
      url: "/me",
      payload: { email: "alice@example.com" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().creator.email).toBe("alice@example.com");
    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(recordCooldownMock).not.toHaveBeenCalled();

    await app.close();
  });
});

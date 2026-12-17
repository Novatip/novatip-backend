import { jest } from "@jest/globals";
import { createFakeDb } from "./fake-db.helper.js";

process.env["DATABASE_URL"] ??= "postgresql://localhost:5432/test";
process.env["JWT_SECRET"] ??= "test-secret-at-least-32-chars-long-123456";
process.env["TIP_SPLITTER_CONTRACT_ID"] ??= `C${"A".repeat(55)}`;
process.env["MAX_WEBHOOKS_PER_CREATOR"] = "0";

const fake = createFakeDb();

jest.unstable_mockModule("../../db.js", () => ({
  db: fake.db,
  disconnectDb: async (): Promise<void> => undefined,
}));

const { createWebhook, WEBHOOK_URL_EXISTS_CODE } =
  await import("../../modules/webhooks/webhooks.service.js");
const { config } = await import("../../config.js");
const { normalizeWebhookUrl } =
  await import("../../modules/webhooks/url-normalization.js");

const CREATOR = "creator_url_unique";
const OTHER_CREATOR = "creator_url_unique_other";
const SECRET = "s".repeat(32);

beforeEach(() => {
  Reflect.set(config.webhooks, "maxPerCreator", 0);
  fake.webhooks.clear();
});

describe("webhook URL uniqueness", () => {
  it("rejects an exact duplicate for the same creator", async () => {
    await createWebhook(CREATOR, "https://hooks.example.com/hook", SECRET);

    await expect(
      createWebhook(CREATOR, "https://hooks.example.com/hook", SECRET),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: WEBHOOK_URL_EXISTS_CODE,
    });
    expect(fake.webhooks.size).toBe(1);
  });

  it("reports a duplicate before the per-creator cap is reached", async () => {
    await createWebhook(CREATOR, "https://hooks.example.com/hook", SECRET);
    Reflect.set(config.webhooks, "maxPerCreator", 1);

    await expect(
      createWebhook(CREATOR, "https://hooks.example.com/hook/", SECRET),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: WEBHOOK_URL_EXISTS_CODE,
    });
  });

  it("ignores host capitalization", async () => {
    await createWebhook(CREATOR, "https://Hooks.Example.COM/hook", SECRET);

    await expect(
      createWebhook(CREATOR, "https://hooks.example.com/hook", SECRET),
    ).rejects.toMatchObject({ statusCode: 409, code: "WEBHOOK_URL_EXISTS" });
    expect([...fake.webhooks.values()][0]?.url).toBe(
      "https://hooks.example.com/hook",
    );
  });

  it.each([
    ["https://hooks.example.com/hook/", "https://hooks.example.com/hook"],
    ["https://hooks.example.com/hook///", "https://hooks.example.com/hook"],
    ["https://hooks.example.com/", "https://hooks.example.com"],
  ])("normalizes trailing slashes (%s)", async (firstUrl, duplicateUrl) => {
    await createWebhook(CREATOR, firstUrl, SECRET);

    await expect(
      createWebhook(CREATOR, duplicateUrl, SECRET),
    ).rejects.toMatchObject({ statusCode: 409, code: "WEBHOOK_URL_EXISTS" });
  });

  it("preserves distinct paths, queries, and protocols during normalization", () => {
    expect(normalizeWebhookUrl("https://Hooks.Example.com/a/?key=one")).toBe(
      "https://hooks.example.com/a?key=one",
    );
    expect(normalizeWebhookUrl("https://hooks.example.com/b?key=one")).not.toBe(
      normalizeWebhookUrl("https://hooks.example.com/a?key=one"),
    );
    expect(normalizeWebhookUrl("https://hooks.example.com/a?key=two")).not.toBe(
      normalizeWebhookUrl("https://hooks.example.com/a?key=one"),
    );
    expect(normalizeWebhookUrl("http://hooks.example.com/a?key=one")).not.toBe(
      normalizeWebhookUrl("https://hooks.example.com/a?key=one"),
    );
  });

  it("normalizes an empty port accepted by the URL validator", () => {
    expect(normalizeWebhookUrl("https://Hooks.Example.com:/hook/")).toBe(
      "https://hooks.example.com/hook",
    );
  });

  it.each([
    ["https://hooks.example.com\\hook", "https://hooks.example.com/hook"],
    ["https:\\\\hooks.example.com\\hook", "https://hooks.example.com/hook"],
    [
      "https://hooks.example.com\\hook?key=one",
      "https://hooks.example.com/hook?key=one",
    ],
  ])(
    "treats backslashes as path separators, matching WHATWG URL authority parsing (%s)",
    (withBackslash, withSlash) => {
      expect(normalizeWebhookUrl(withBackslash)).toBe(
        normalizeWebhookUrl(withSlash),
      );
    },
  );

  it("rejects a duplicate registered with backslashes instead of slashes", async () => {
    await createWebhook(CREATOR, "https://hooks.example.com/hook", SECRET);

    await expect(
      createWebhook(CREATOR, "https://hooks.example.com\\hook", SECRET),
    ).rejects.toMatchObject({ statusCode: 409, code: WEBHOOK_URL_EXISTS_CODE });
  });

  it.each([
    "https://hooks.example.com/a",
    "https://Hooks.Example.COM/a",
    "https://[::1]/a",
    "https://hooks.example.com:8443/a",
  ])(
    "derives the host from the URL authority, matching new URL().hostname (%s)",
    (rawUrl) => {
      const normalized = normalizeWebhookUrl(rawUrl);
      expect(new URL(normalized).hostname).toBe(
        new URL(rawUrl).hostname.toLowerCase(),
      );
    },
  );

  it("allows distinct paths and query parameters for one creator", async () => {
    const first = await createWebhook(
      CREATOR,
      "https://hooks.example.com/a?key=one",
      SECRET,
    );
    const second = await createWebhook(
      CREATOR,
      "https://hooks.example.com/b?key=one",
      SECRET,
    );
    const third = await createWebhook(
      CREATOR,
      "https://hooks.example.com/a?key=two",
      SECRET,
    );

    expect(new Set([first.url, second.url, third.url]).size).toBe(3);
    expect(fake.webhooks.size).toBe(3);
  });

  it("allows the same canonical URL for different creators", async () => {
    const first = await createWebhook(
      CREATOR,
      "https://Hooks.Example.com/hook/",
      SECRET,
    );
    const second = await createWebhook(
      OTHER_CREATOR,
      "https://hooks.example.com/hook",
      SECRET,
    );

    expect(first.url).toBe(second.url);
    expect(fake.webhooks.size).toBe(2);
  });

  it("registers a WHATWG-valid slash-less URL instead of crashing createWebhook", async () => {
    const created = await createWebhook(
      CREATOR,
      "https:hooks.example.com",
      SECRET,
    );

    expect(created.url).toBe("https://hooks.example.com/");
  });

  it("maps concurrent duplicate registrations to one success and one conflict", async () => {
    const attempts = await Promise.allSettled([
      createWebhook(CREATOR, "https://hooks.example.com/race/", SECRET),
      createWebhook(CREATOR, "https://Hooks.Example.com/race", SECRET),
    ]);

    expect(
      attempts.filter(({ status }) => status === "fulfilled"),
    ).toHaveLength(1);
    expect(attempts.filter(({ status }) => status === "rejected")).toHaveLength(
      1,
    );
    const rejected = attempts.find((attempt) => attempt.status === "rejected");
    expect(rejected).toMatchObject({
      reason: { statusCode: 409, code: WEBHOOK_URL_EXISTS_CODE },
    });
    expect(fake.webhooks.size).toBe(1);
  });
});

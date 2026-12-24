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

  it("collapses a trailing root dot in the hostname (#533)", () => {
    expect(normalizeWebhookUrl("https://hooks.example.com./hook")).toBe(
      normalizeWebhookUrl("https://hooks.example.com/hook"),
    );
  });

  it("rejects the trailing-dot form of a registered URL as a duplicate (#533)", async () => {
    await createWebhook(CREATOR, "https://hooks.example.com/hook", SECRET);

    await expect(
      createWebhook(CREATOR, "https://hooks.example.com./hook", SECRET),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: WEBHOOK_URL_EXISTS_CODE,
    });
    expect(fake.webhooks.size).toBe(1);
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

  it("agrees with new URL() on the host for a backslash in the authority (#483)", () => {
    // The real WHATWG parser (the SSRF guard's own parser) treats a
    // backslash as a path separator for a special scheme, so the host here
    // is good.com, not evil.com — the old regex-based normalizer mis-parsed
    // "good.com\@evil.com" as userinfo "good.com\" plus host "evil.com".
    const rawUrl = "https://good.com\\@evil.com/x";
    expect(new URL(rawUrl).host).toBe("good.com");
    expect(normalizeWebhookUrl(rawUrl)).toContain("good.com");
    expect(normalizeWebhookUrl(rawUrl)).not.toContain("evil.com");
  });

  it("does not crash on a URL with no // after the scheme (#483)", () => {
    // Valid per new URL() (and therefore accepted by the SSRF guard); the
    // old regex required a literal "://" and would always throw here.
    expect(() => normalizeWebhookUrl("https:hooks.example.com")).not.toThrow();
    expect(normalizeWebhookUrl("https:hooks.example.com")).toBe(
      new URL("https:hooks.example.com").toString(),
    );
  });

  it("canonicalizes an IPv6 host literal to the same compressed form new URL().host produces (#483)", () => {
    const expanded = normalizeWebhookUrl(
      "https://[2001:0db8:0000:0000:0000:0000:0000:0001]/x",
    );
    const compressed = normalizeWebhookUrl("https://[2001:db8::1]/x");
    expect(expanded).toBe(compressed);
    expect(expanded).toContain(
      new URL("https://[2001:db8::1]/x").host,
    );
  });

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

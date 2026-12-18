import { jest } from "@jest/globals";

const script = "../../../scripts/rotate-webhook-key.js";
const rotateWebhookSecrets = jest.fn(async () => ({
  rotated: 0,
  total: 0,
  failed: 0,
}));
jest.unstable_mockModule("../../modules/webhooks/webhooks.service.js", () => ({
  rotateWebhookSecrets,
}));
jest.unstable_mockModule("../../db.js", () => ({
  disconnectDb: async () => undefined,
}));

describe("rotate-webhook-key CLI", () => {
  beforeEach(() => {
    jest.resetModules();
    jest.replaceProperty(process, "argv", ["node", "rotate-webhook-key.ts"]);
    jest.replaceProperty(process, "env", {
      OLD_WEBHOOK_ENCRYPTION_KEY: "old-value",
      WEBHOOK_ENCRYPTION_KEY: "fallback-value",
    });
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it.each([
    { args: ["first-argument"] },
    { args: ["first-argument", "second-argument"] },
    { args: [], missing: "OLD_WEBHOOK_ENCRYPTION_KEY" },
    { args: [], missing: "WEBHOOK_ENCRYPTION_KEY" },
  ])(
    "rejects invalid inputs without echoing keys: %j",
    async ({ args, missing }) => {
      const stderr = jest.spyOn(console, "error").mockImplementation(() => {});
      process.argv.push(...args);
      if (missing) delete process.env[missing];

      await expect(import(script)).rejects.toThrow("exit 1");

      expect(rotateWebhookSecrets).not.toHaveBeenCalled();
      const usage = stderr.mock.calls.flat().join(" ");
      expect(usage).toContain("OLD_WEBHOOK_ENCRYPTION_KEY");
      expect(usage).toContain("NEW_WEBHOOK_ENCRYPTION_KEY");
      expect(usage).toContain("process listings and shell history");
      expect(usage).not.toMatch(
        /first-argument|second-argument|old-value|fallback-value/,
      );
      expect(jest.mocked(console).log).not.toHaveBeenCalled();
    },
  );

  it("uses the explicit new key in preference to the configured key", async () => {
    process.env["NEW_WEBHOOK_ENCRYPTION_KEY"] = "new-value";
    await import(script);
    expect(rotateWebhookSecrets).toHaveBeenCalledWith("old-value", "new-value");
  });

  it("falls back to WEBHOOK_ENCRYPTION_KEY", async () => {
    await import(script);
    expect(rotateWebhookSecrets).toHaveBeenCalledWith(
      "old-value",
      "fallback-value",
    );
  });
});

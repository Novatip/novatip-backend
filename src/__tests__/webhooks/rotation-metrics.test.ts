import { jest } from "@jest/globals";
import { randomBytes } from "node:crypto";
import { webhookDecryptErrorsCounter } from "../../modules/metrics/metrics.service.js";
import { encryptWebhookSecret } from "../../modules/webhooks/secret-crypto.js";

const rows: { id: string; secret: string }[] = [];
const updateMany = jest.fn(async () => ({ count: 1 }));

jest.unstable_mockModule("../../db.js", () => ({
  db: { webhook: { findMany: async () => rows, updateMany } },
}));
jest.unstable_mockModule("../../config.js", () => ({ config: {} }));
jest.unstable_mockModule("../../utils/logger.js", () => ({
  logger: { child: () => ({ error: jest.fn(), info: jest.fn() }) },
}));

const { rotateWebhookSecrets } =
  await import("../../modules/webhooks/webhooks.service.js");

describe("rotateWebhookSecrets decrypt-error metric", () => {
  beforeEach(() => {
    rows.length = 0;
    updateMany.mockClear();
    webhookDecryptErrorsCounter.reset();
  });

  it("counts each failed decrypt with a wrong old key and skips plaintext rows", async () => {
    const storedKey = randomBytes(32);
    const wrongOldKey = randomBytes(32);
    rows.push(
      { id: "one", secret: encryptWebhookSecret("first", storedKey) },
      { id: "legacy", secret: "plaintext" },
      { id: "two", secret: encryptWebhookSecret("second", storedKey) },
    );

    const result = await rotateWebhookSecrets(wrongOldKey, randomBytes(32));

    expect(result).toEqual({ total: 3, rotated: 0, failed: 2 });
    expect(updateMany).not.toHaveBeenCalled();
    expect((await webhookDecryptErrorsCounter.get()).values[0]?.value).toBe(2);
  });

  it("does not count write failures or successful rotations as decrypt errors", async () => {
    const oldKey = randomBytes(32);
    rows.push(
      { id: "one", secret: encryptWebhookSecret("first", oldKey) },
      { id: "two", secret: encryptWebhookSecret("second", oldKey) },
    );
    updateMany.mockRejectedValueOnce(new Error("write failed"));

    const result = await rotateWebhookSecrets(oldKey, randomBytes(32));

    expect(result).toEqual({ total: 2, rotated: 1, failed: 1 });
    expect((await webhookDecryptErrorsCounter.get()).values[0]?.value).toBe(0);
  });
});

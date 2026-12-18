/**
 * scripts/rotate-webhook-key.ts
 *
 * Rotates stored webhook secrets from an old encryption key to a new one.
 *
 * Supply keys through environment variables only. Positional arguments can
 * expose keys in process listings and shell history.
 */

const oldKey = process.env["OLD_WEBHOOK_ENCRYPTION_KEY"];
const newKey =
  process.env["NEW_WEBHOOK_ENCRYPTION_KEY"] ??
  process.env["WEBHOOK_ENCRYPTION_KEY"];

if (process.argv.length > 2 || !oldKey || !newKey) {
  console.error(
    `Usage: npx tsx scripts/rotate-webhook-key.ts
Use environment variables for both keys (64 hex characters each):
  OLD_WEBHOOK_ENCRYPTION_KEY  Current key
  NEW_WEBHOOK_ENCRYPTION_KEY  New key (defaults to WEBHOOK_ENCRYPTION_KEY)
Positional arguments are rejected because they can expose keys in
process listings and shell history.`,
  );
  process.exit(1);
}

// Show usage before loading the database and validating unrelated app settings.
const { rotateWebhookSecrets } =
  await import("../src/modules/webhooks/webhooks.service.js");
const { disconnectDb } = await import("../src/db.js");

try {
  const result = await rotateWebhookSecrets(oldKey, newKey);
  console.log(
    `Key rotation complete: ${result.rotated}/${result.total} secrets rotated (${result.failed} failed).`,
  );
  await disconnectDb();
  if (result.failed > 0) {
    process.exit(1);
  }
} catch (err) {
  console.error("Key rotation failed:", err);
  await disconnectDb();
  process.exit(1);
}

export {};

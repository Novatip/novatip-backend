-- Normalize equivalent webhook URLs before adding uniqueness. Keep query
-- strings, fragments, paths, ports, credentials, and protocols distinct.
WITH parsed AS (
  SELECT
    "id",
    "url",
    regexp_match(
      "url",
      '^([^:/?#]+://)([^/?#]*@)?(\[[^]]+\]|[^:/?#]+)(:[0-9]*)?([^?#]*)([?#].*)?$'
    ) AS parts
  FROM "Webhook"
),
normalized AS (
  SELECT
    "id",
    CASE
      WHEN parts IS NULL THEN "url"
      ELSE lower(parts[1])
        || coalesce(parts[2], '')
        || lower(parts[3])
        || coalesce(nullif(parts[4], ':'), '')
        || regexp_replace(parts[5], '/+$', '')
        || coalesce(parts[6], '')
    END AS "url"
  FROM parsed
)
UPDATE "Webhook" AS webhook
SET "url" = normalized."url"
FROM normalized
WHERE webhook."id" = normalized."id"
  AND webhook."url" IS DISTINCT FROM normalized."url";

-- Keep the earliest row for each normalized URL and move its history before
-- removing duplicate webhook rows.
WITH ranked AS (
  SELECT
    "id",
    first_value("id") OVER (
      PARTITION BY "creatorId", "url"
      ORDER BY "createdAt", "id"
    ) AS keeper_id,
    row_number() OVER (
      PARTITION BY "creatorId", "url"
      ORDER BY "createdAt", "id"
    ) AS duplicate_number
  FROM "Webhook"
)
UPDATE "WebhookDelivery" AS delivery
SET "webhookId" = ranked.keeper_id
FROM ranked
WHERE delivery."webhookId" = ranked."id"
  AND ranked.duplicate_number > 1;

WITH ranked AS (
  SELECT
    "id",
    first_value("id") OVER (
      PARTITION BY "creatorId", "url"
      ORDER BY "createdAt", "id"
    ) AS keeper_id,
    row_number() OVER (
      PARTITION BY "creatorId", "url"
      ORDER BY "createdAt", "id"
    ) AS duplicate_number
  FROM "Webhook"
)
UPDATE "Notification" AS notification
SET "payload" = jsonb_set(
  notification."payload",
  '{webhookId}',
  to_jsonb(ranked.keeper_id),
  false
)
FROM ranked
WHERE notification."payload"->>'webhookId' = ranked."id"
  AND jsonb_typeof(notification."payload") = 'object'
  AND ranked.duplicate_number > 1;

WITH ranked AS (
  SELECT
    "id",
    row_number() OVER (
      PARTITION BY "creatorId", "url"
      ORDER BY "createdAt", "id"
    ) AS duplicate_number
  FROM "Webhook"
)
DELETE FROM "Webhook" AS webhook
USING ranked
WHERE webhook."id" = ranked."id"
  AND ranked.duplicate_number > 1;

DROP INDEX IF EXISTS "Webhook_creatorId_idx";
CREATE UNIQUE INDEX "Webhook_creatorId_url_key"
  ON "Webhook"("creatorId", "url");

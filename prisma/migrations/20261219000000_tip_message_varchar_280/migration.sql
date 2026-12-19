-- Bound Tip.message to VARCHAR(280).
--
-- schema.prisma has declared `message String @db.VarChar(280)` as a
-- database-level backstop for the Soroban contract's 280-byte message cap,
-- but the init migration created the column as unbounded TEXT, so every
-- database built by `prisma migrate deploy` lacked that backstop.
--
-- Deployment note: ALTER TYPE fails if any existing row exceeds the new
-- bound. Before applying against a live database, confirm no stored message
-- is longer than 280 characters:
--   SELECT COUNT(*) FROM "Tip" WHERE LENGTH("message") > 280;
-- (rows returned by that query must be truncated or deleted first).
ALTER TABLE "Tip" ALTER COLUMN "message" TYPE VARCHAR(280);


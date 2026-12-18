/**
 * db.ts
 *
 * Prisma client singleton.
 * Import `db` anywhere in the app — a single connection pool is shared
 * across the entire process lifetime.
 *
 * @example
 * import { db } from "./db.js";
 * const creator = await db.creator.findUnique({ where: { slug: "alice" } });
 */

import { PrismaClient } from "@prisma/client";
import { config } from "./config.js";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

/**
 * Applies the pool-size/pool-timeout knobs via Prisma's documented
 * `connection_limit` / `pool_timeout` query-string parameters
 * (https://www.prisma.io/docs/orm/overview/databases/postgresql#connection-pool).
 * Neither config value is set unless its env var is, so with both unset the
 * URL — and Prisma's own default pool behavior — is untouched. An existing
 * query string (sslmode, schema, …) is kept either way, and an existing
 * connection_limit or pool_timeout already in the URL wins over the config
 * value.
 */
export function withPoolSettings(databaseUrl: string): string {
  if (config.dbConnectionLimit === null && config.dbPoolTimeoutSeconds === null) {
    return databaseUrl;
  }
  const url = new URL(databaseUrl);
  if (config.dbConnectionLimit !== null && !url.searchParams.has("connection_limit")) {
    url.searchParams.set("connection_limit", String(config.dbConnectionLimit));
  }
  if (config.dbPoolTimeoutSeconds !== null && !url.searchParams.has("pool_timeout")) {
    url.searchParams.set("pool_timeout", String(config.dbPoolTimeoutSeconds));
  }
  return url.toString();
}

export const db: PrismaClient =
  globalForPrisma.prisma ??
  new PrismaClient({
    log:
      config.nodeEnv === "development"
        ? ["query", "warn", "error"]
        : ["warn", "error"],
    datasources: {
      db: { url: withPoolSettings(config.databaseUrl) },
    },
  });

// In development, reuse the client across hot reloads to avoid
// exhausting the PostgreSQL connection pool.
if (config.nodeEnv !== "production") {
  globalForPrisma.prisma = db;
}

/**
 * Gracefully disconnect Prisma on process shutdown.
 * Called by the Fastify onClose hook in server.ts.
 */
export async function disconnectDb(): Promise<void> {
  await db.$disconnect();
}

/**
 * __tests__/db-pool-settings.test.ts
 *
 * withPoolSettings applies DATABASE_CONNECTION_LIMIT / DATABASE_POOL_TIMEOUT_SECONDS
 * as Prisma's connection_limit / pool_timeout query-string parameters (#393),
 * without touching the URL — or Prisma's own default pool behavior — when
 * neither is configured.
 *
 * config.ts validates required env vars at module load, so those are set
 * before each isolated import of db.js.
 */

import { jest } from "@jest/globals";

const envKeys = [
  "DATABASE_URL",
  "JWT_SECRET",
  "TIP_SPLITTER_CONTRACT_ID",
  "DATABASE_CONNECTION_LIMIT",
  "DATABASE_POOL_TIMEOUT_SECONDS",
] as const;
const originalEnv = Object.fromEntries(
  envKeys.map((key) => [key, process.env[key]]),
);

async function loadWithPoolSettings(): Promise<
  (typeof import("../db.js"))["withPoolSettings"]
> {
  const modules: Array<typeof import("../db.js")> = [];
  await jest.isolateModulesAsync(async () => {
    modules.push(await import("../db.js"));
  });
  return modules[0]!.withPoolSettings;
}

beforeEach(() => {
  process.env["DATABASE_URL"] =
    "postgresql://user:pass@localhost:5432/test";
  process.env["JWT_SECRET"] = "test-secret-not-used-for-signing";
  process.env["TIP_SPLITTER_CONTRACT_ID"] = `C${"A".repeat(55)}`;
  delete process.env["DATABASE_CONNECTION_LIMIT"];
  delete process.env["DATABASE_POOL_TIMEOUT_SECONDS"];
});

afterEach(() => {
  for (const key of envKeys) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});

describe("withPoolSettings", () => {
  it("leaves the URL untouched when neither setting is configured", async () => {
    const withPoolSettings = await loadWithPoolSettings();
    const url = "postgresql://user:pass@localhost:5432/test";
    expect(withPoolSettings(url)).toBe(url);
  });

  it("adds connection_limit and pool_timeout when both are configured", async () => {
    process.env["DATABASE_CONNECTION_LIMIT"] = "25";
    process.env["DATABASE_POOL_TIMEOUT_SECONDS"] = "30";
    const withPoolSettings = await loadWithPoolSettings();
    const result = new URL(
      withPoolSettings("postgresql://user:pass@localhost:5432/test"),
    );
    expect(result.searchParams.get("connection_limit")).toBe("25");
    expect(result.searchParams.get("pool_timeout")).toBe("30");
  });

  it("keeps an existing query string and an explicit connection_limit in the URL", async () => {
    process.env["DATABASE_CONNECTION_LIMIT"] = "25";
    const withPoolSettings = await loadWithPoolSettings();
    const result = new URL(
      withPoolSettings(
        "postgresql://user:pass@localhost:5432/test?sslmode=require&connection_limit=5",
      ),
    );
    expect(result.searchParams.get("sslmode")).toBe("require");
    expect(result.searchParams.get("connection_limit")).toBe("5");
  });
});

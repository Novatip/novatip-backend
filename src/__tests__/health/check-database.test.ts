/**
 * __tests__/health/check-database.test.ts
 *
 * Coverage for checkDatabase's production transaction branch (#540): when the
 * Prisma client exposes $transaction, the probe runs inside an interactive
 * transaction with a database-side statement timeout so a hung database cannot
 * hold a pool connection indefinitely.
 */

import { jest } from "@jest/globals";

process.env["DATABASE_URL"] ??= "postgresql://user:pass@localhost:5432/test";
process.env["JWT_SECRET"] ??= "test-secret-not-used-for-signing";
process.env["TIP_SPLITTER_CONTRACT_ID"] ??= `C${"A".repeat(55)}`;

const executeRawUnsafeMock = jest.fn<() => Promise<unknown>>(async () => undefined);
const queryRawMock = jest.fn(async () => undefined);
const transactionMock = jest.fn(
  async (callback: (tx: unknown) => Promise<unknown>) =>
    callback({ $executeRawUnsafe: executeRawUnsafeMock, $queryRaw: queryRawMock }),
);

jest.unstable_mockModule("../../db.js", () => ({
  db: { $transaction: transactionMock },
  disconnectDb: async (): Promise<void> => undefined,
}));

jest.unstable_mockModule("../../redis.js", () => ({
  redis: { ping: jest.fn(async () => "PONG") },
  disconnectRedis: async (): Promise<void> => undefined,
}));

const { checkDatabase } = await import("../../modules/health/health.service.js");

describe("checkDatabase transaction branch (#540)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("runs the probe inside a transaction with a statement timeout when $transaction is available", async () => {
    const report = await checkDatabase();

    expect(report.status).toBe("up");
    expect(transactionMock).toHaveBeenCalledTimes(1);
    expect(executeRawUnsafeMock).toHaveBeenCalledWith(
      "SET LOCAL statement_timeout = 2000",
    );
    expect(queryRawMock).toHaveBeenCalled();
    expect(transactionMock).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 2000,
      maxWait: 2000,
    });
  });
});

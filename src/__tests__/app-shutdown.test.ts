/**
 * __tests__/app-shutdown.test.ts
 *
 * Regression test for #380: shutdown must await each background pruner's
 * in-flight run before closing the server (and therefore disconnecting
 * Prisma/Redis), not just stop scheduling future runs.
 */
import { jest } from "@jest/globals";

process.env["DATABASE_URL"] ??= "postgresql://localhost:5432/test";
process.env["JWT_SECRET"] ??= "test-secret-at-least-32-chars-long-123456";
process.env["TIP_SPLITTER_CONTRACT_ID"] ??= `C${"A".repeat(55)}`;

const logErrorMock = jest.fn();
const logInfoMock = jest.fn();
const listenMock = jest.fn<() => Promise<void>>(async () => undefined);
const closeMock = jest.fn<() => Promise<void>>(async () => undefined);
const processExitMock = jest
  .spyOn(process, "exit")
  .mockImplementation((() => undefined) as never);

let resolveInFlightRun: () => void = () => {};
const inFlightRun = new Promise<void>((resolve) => {
  resolveInFlightRun = resolve;
});
const stopUnownedTipPrunerMock = jest.fn(() => inFlightRun);

jest.unstable_mockModule("../server.js", () => ({
  buildServer: async () => ({
    log: { error: logErrorMock, info: logInfoMock },
    listen: listenMock,
    close: closeMock,
  }),
}));
jest.unstable_mockModule("../indexer/indexer.js", () => ({
  startIndexer: () => Promise.resolve(),
  stopIndexer: async () => undefined,
}));
jest.unstable_mockModule("../indexer/persist.js", () => ({
  startUnownedTipPruner: jest.fn(),
  stopUnownedTipPruner: stopUnownedTipPrunerMock,
}));
jest.unstable_mockModule("../modules/webhooks/retention.js", () => ({
  startDeliveryPruner: jest.fn(),
  stopDeliveryPruner: jest.fn(async () => undefined),
}));
jest.unstable_mockModule("../modules/notifications/email.service.js", () => ({
  startTipDigestScheduler: jest.fn(),
  stopTipDigestScheduler: jest.fn(async () => undefined),
}));
jest.unstable_mockModule("../modules/creator/placeholder-retention.js", () => ({
  startPlaceholderCreatorPruner: jest.fn(),
  stopPlaceholderCreatorPruner: jest.fn(async () => undefined),
}));
jest.unstable_mockModule("../modules/webhooks/webhooks.service.js", () => ({
  migrateWebhookSecrets: async () => undefined,
}));

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe("application shutdown", () => {
  afterAll(() => {
    processExitMock.mockRestore();
  });

  it("waits for an in-flight pruner run before closing the server on SIGTERM", async () => {
    await import("../app.js");

    process.emit("SIGTERM");
    expect(stopUnownedTipPrunerMock).toHaveBeenCalled();

    // Let every already-resolved promise in the shutdown chain settle; the
    // in-flight run is still pending, so the server must not be closed yet.
    await flushMicrotasks();
    expect(closeMock).not.toHaveBeenCalled();

    resolveInFlightRun();
    await inFlightRun;
    await flushMicrotasks();

    expect(closeMock).toHaveBeenCalled();
    expect(processExitMock).toHaveBeenCalledWith(0);
  });
});

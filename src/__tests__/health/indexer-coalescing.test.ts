import { describe, it, expect, jest } from "@jest/globals";

const mockFetchLatestLedger = jest.fn<() => Promise<number>>();
const mockReadCursor = jest.fn<() => Promise<number>>().mockResolvedValue(100);

jest.unstable_mockModule("../../modules/indexer/indexer.service.js", () => ({
  fetchLatestLedger: mockFetchLatestLedger,
  readCursor: mockReadCursor,
  getIndexerPollStatus: () => ({
    lastPollAt: null,
    consecutiveFailures: 0,
  }),
}));

const { getIndexerStatus } = await import(
  "../../modules/health/health.service.js"
);

describe("getIndexerStatus RPC coalescing", () => {
  it("coalesces concurrent chain-head RPC calls into a single fetch", async () => {
    let resolveRpc!: (ledger: number) => void;
    mockFetchLatestLedger.mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          resolveRpc = resolve;
        }),
    );

    const calls = [
      getIndexerStatus(),
      getIndexerStatus(),
      getIndexerStatus(),
      getIndexerStatus(),
    ];

    await new Promise((r) => setTimeout(r, 10));
    expect(mockFetchLatestLedger).toHaveBeenCalledTimes(1);

    resolveRpc(105);
    const results = await Promise.all(calls);
    expect(results).toHaveLength(4);
    for (const res of results) {
      expect(res.chainHead).toEqual({ status: "known", ledger: 105 });
    }
  });
});

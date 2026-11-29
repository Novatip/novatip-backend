import { jest } from "@jest/globals";

process.env["DATABASE_URL"] ??= "postgresql://localhost:5432/test";
process.env["JWT_SECRET"] ??= "test-secret-at-least-32-chars-long-123456";
process.env["TIP_SPLITTER_CONTRACT_ID"] ??= `C${"A".repeat(55)}`;

const creatorFindUniqueMock = jest.fn(
  async (_args: {
    where: { slug?: string; jarId?: string };
  }): Promise<{ id: string } | null> => null,
);
const releasedSlugFindUniqueMock = jest.fn(
  async (_args: { where: { slug: string } }): Promise<null> => null,
);

jest.unstable_mockModule("../../db.js", () => ({
  db: {
    creator: { findUnique: creatorFindUniqueMock },
    releasedSlug: { findUnique: releasedSlugFindUniqueMock },
  },
  disconnectDb: async (): Promise<void> => undefined,
}));

jest.unstable_mockModule("../../redis.js", () => ({
  cacheInvalidate: jest.fn(async () => undefined),
  cacheGet: jest.fn(async () => null),
  cacheSet: jest.fn(async () => undefined),
  revokeCreatorTokens: jest.fn(async () => undefined),
  disconnectRedis: async (): Promise<void> => undefined,
}));

const { isSlugAvailable } = await import(
  "../../modules/creator/creator.service.js"
);

beforeEach(() => {
  creatorFindUniqueMock.mockClear();
  releasedSlugFindUniqueMock.mockClear();
});

describe("isSlugAvailable slug validation", () => {
  test.each(["ab", "Alice", "al.ice"])(
    "reports malformed slug %s as unavailable before querying",
    async (slug) => {
      await expect(isSlugAvailable(slug)).resolves.toBe(false);
      expect(creatorFindUniqueMock).not.toHaveBeenCalled();
      expect(releasedSlugFindUniqueMock).not.toHaveBeenCalled();
    },
  );

  test.each(["api", "admin", "dashboard", "novatip"])(
    "reports reserved slug %s as unavailable before querying",
    async (slug) => {
      await expect(isSlugAvailable(slug)).resolves.toBe(false);
      expect(creatorFindUniqueMock).not.toHaveBeenCalled();
      expect(releasedSlugFindUniqueMock).not.toHaveBeenCalled();
    },
  );

  test("reports a valid, unreserved slug as available", async () => {
    await expect(isSlugAvailable("valid-slug")).resolves.toBe(true);
    expect(creatorFindUniqueMock).toHaveBeenCalledTimes(2);
    expect(releasedSlugFindUniqueMock).toHaveBeenCalledWith({
      where: { slug: "valid-slug" },
    });
  });
});

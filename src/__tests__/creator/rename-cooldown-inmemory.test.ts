import { jest } from "@jest/globals";

const creators = new Map<string, { id: string; slug: string; jarId: number }>();
const releasedSlugs = new Map<
  string,
  { slug: string; previousOwnerId: string | null; releasedAt: Date }
>();

const matchesNot = (slug: string, where: Record<string, unknown>) => {
  const not = where.NOT as { slug?: { startsWith?: string } } | undefined;
  if (not?.slug?.startsWith && slug.startsWith(not.slug.startsWith)) {
    return false;
  }
  return true;
};

const tx = {
  creator: {
    findUnique: async ({ where }: { where: { id?: string; slug?: string } }) =>
      where.id
        ? (creators.get(where.id) ?? null)
        : ([...creators.values()].find((c) => c.slug === where.slug) ?? null),
    update: async ({
      where,
      data,
    }: {
      where: { id: string };
      data: Partial<{ slug: string; jarId: number }>;
    }) => {
      const existing = creators.get(where.id)!;
      const updated = { ...existing, ...data };
      creators.set(where.id, updated);
      return updated;
    },
  },
  tip: { updateMany: async () => ({ count: 0 }) },
  releasedSlug: {
    findUnique: async ({ where }: { where: { slug: string } }) =>
      releasedSlugs.get(where.slug) ?? null,
    findFirst: async ({
      where,
    }: {
      where: { previousOwnerId: string } & Record<string, unknown>;
    }) =>
      [...releasedSlugs.values()]
        .filter(
          (r) =>
            r.previousOwnerId === where.previousOwnerId &&
            matchesNot(r.slug, where),
        )
        .sort((a, b) => b.releasedAt.getTime() - a.releasedAt.getTime())[0] ??
      null,
    upsert: async ({
      where,
      create,
      update,
    }: {
      where: { slug: string };
      create: { slug: string; previousOwnerId: string; releasedAt: Date };
      update: { previousOwnerId: string; releasedAt: Date };
    }) => {
      const row = releasedSlugs.has(where.slug)
        ? { slug: where.slug, ...update }
        : create;
      releasedSlugs.set(where.slug, row);
      return row;
    },
  },
};

jest.unstable_mockModule("../../db.js", () => ({
  db: {
    ...tx,
    $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
  },
}));

jest.unstable_mockModule("../../redis.js", () => ({
  cacheInvalidate: jest.fn(),
  cacheGet: jest.fn(),
  cacheSet: jest.fn(),
  revokeCreatorTokens: jest.fn(),
}));

jest.unstable_mockModule("../../config.js", () => ({
  config: {
    creators: { slugRenameCooldownDays: 7, slugHoldDays: 30 },
  },
}));

const { claimSlug, renameSlug } = await import(
  "../../modules/creator/creator.service.js"
);

describe("claimSlug followed by renameSlug cooldown", () => {
  beforeEach(() => {
    creators.clear();
    releasedSlugs.clear();
    creators.set("c1", { id: "c1", slug: "user_a1b2c3d4", jarId: 1 });
  });

  it("allows first rename after claimSlug and enforces cooldown on second rename", async () => {
    await claimSlug({ creatorId: "c1", slug: "alice" });
    const firstRename = await renameSlug({ creatorId: "c1", slug: "alice-two" });
    expect(firstRename.slug).toBe("alice-two");

    await expect(
      renameSlug({ creatorId: "c1", slug: "alice-three" }),
    ).rejects.toMatchObject({ code: "RENAME_COOLDOWN", statusCode: 429 });
  });
});

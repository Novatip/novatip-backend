/**
 * __tests__/notifications/unsubscribe-token.test.ts
 *
 * Pins unsubscribeToken()/verifyUnsubscribeToken() (#374), the stateless
 * HMAC pair backing the one-click List-Unsubscribe link. No DB lookup
 * verifies it, so a silent change here only surfaces as every previously
 * sent unsubscribe link being rejected.
 *
 * config.ts validates required env vars at module load, so those are set
 * before the module graph is imported.
 */

process.env["DATABASE_URL"] ??= "postgresql://user:pass@localhost:5432/test";
process.env["JWT_SECRET"] ??= "test-secret-not-used-for-signing";
process.env["TIP_SPLITTER_CONTRACT_ID"] ??= `C${"A".repeat(55)}`;

const { unsubscribeToken, verifyUnsubscribeToken } = await import(
  "../../modules/notifications/unsubscribe-token.js"
);

describe("unsubscribeToken / verifyUnsubscribeToken", () => {
  it("is deterministic for the same creator id", () => {
    expect(unsubscribeToken("creator_1")).toBe(unsubscribeToken("creator_1"));
  });

  it("differs between creators", () => {
    expect(unsubscribeToken("creator_1")).not.toBe(
      unsubscribeToken("creator_2"),
    );
  });

  it("verifies a token issued for the same creator id", () => {
    const token = unsubscribeToken("creator_1");
    expect(verifyUnsubscribeToken("creator_1", token)).toBe(true);
  });

  it("rejects a token issued for a different creator id", () => {
    const token = unsubscribeToken("creator_1");
    expect(verifyUnsubscribeToken("creator_2", token)).toBe(false);
  });

  it("rejects a garbage token without throwing", () => {
    expect(verifyUnsubscribeToken("creator_1", "not-hex-at-all!!")).toBe(
      false,
    );
  });

  it("rejects an empty token", () => {
    expect(verifyUnsubscribeToken("creator_1", "")).toBe(false);
  });
});

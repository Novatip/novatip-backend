/**
 * notifications/unsubscribe-token.ts
 *
 * Stateless, unauthenticated one-click unsubscribe tokens (#374) for the
 * List-Unsubscribe-Post link in tip notification and digest emails. HMAC'd
 * with the JWT secret rather than stored, so verifying one needs no DB
 * lookup and no new table.
 */
import { createHmac, timingSafeEqual } from "crypto";
import { config } from "../../config.js";

export function unsubscribeToken(creatorId: string): string {
  return createHmac("sha256", config.jwtSecret).update(creatorId).digest("hex");
}

export function verifyUnsubscribeToken(
  creatorId: string,
  token: string,
): boolean {
  const expected = Buffer.from(unsubscribeToken(creatorId), "hex");
  const actual = Buffer.from(token, "hex");
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

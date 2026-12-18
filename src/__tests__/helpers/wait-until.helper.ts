/**
 * __tests__/helpers/wait-until.helper.ts
 *
 * Bounded poll for background-loop test synchronization (#378), replacing
 * fixed-delay sleeps that assume (without verifying) a loop has reached a
 * given checkpoint by the time the sleep resolves.
 */

export async function waitUntil(
  condition: () => boolean,
  { timeoutMs = 2_000, intervalMs = 5 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) {
      throw new Error(`waitUntil: condition not met within ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

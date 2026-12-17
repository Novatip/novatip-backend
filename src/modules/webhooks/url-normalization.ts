/**
 * Canonicalize only URL components that are equivalent for webhook routing:
 * scheme and hostname casing, plus trailing slashes on the path.
 *
 * Path case, query strings, fragments, ports, credentials, and protocol are
 * retained so URLs with meaningful differences remain distinct.
 */
export function normalizeWebhookUrl(rawUrl: string): string {
  let parsed: URL;

  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new TypeError("Webhook URL must be a valid absolute URL.");
  }

  if (parsed.pathname.length > 1) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  }

  return parsed.toString();
}

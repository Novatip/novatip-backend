/**
 * Canonicalize only URL components that are equivalent for webhook routing:
 * scheme and hostname casing, plus trailing slashes on the path.
 *
 * Path case, query strings, fragments, ports, credentials, and protocol are
 * retained so URLs with meaningful differences remain distinct.
 */
export function normalizeWebhookUrl(rawUrl: string): string {
  const parts =
    /^([^:/?#]+:\/\/)([^/?#]*@)?(\[[^\]]+\]|[^:/?#]+)(:[0-9]*)?([^?#]*)([?#].*)?$/.exec(
      rawUrl,
    );

  if (!parts) {
    throw new TypeError("Webhook URL must be a valid absolute URL.");
  }

  return (
    parts[1]!.toLowerCase() +
    (parts[2] ?? "") +
    parts[3]!.toLowerCase() +
    (parts[4] === ":" ? "" : (parts[4] ?? "")) +
    parts[5]!.replace(/\/+$/, "") +
    (parts[6] ?? "")
  );
}

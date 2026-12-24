/**
 * Canonicalize only URL components that are equivalent for webhook routing:
 * scheme and hostname casing, plus a trailing slash on a non-root path.
 *
 * Path case, query strings, fragments, ports, and credentials are retained
 * so URLs with meaningful differences remain distinct. Built entirely on
 * `new URL()` — the same parser the SSRF guard in webhook-url.ts validates
 * the submitted URL with — rather than a second, independent regex-based
 * parse of the same raw string. The previous hand-written regex didn't
 * implement the same grammar: it mis-parsed a backslash in the authority
 * the way `new URL()` does for special schemes, crashed on a URL with no
 * `//` after the scheme, and never canonicalized an IPv6 host literal to
 * the compressed form `new URL().host` produces. Deriving the normalized
 * form from the already-parsed URL object's own components makes this
 * agree with the SSRF guard by construction instead of by coincidence.
 */
export function normalizeWebhookUrl(rawUrl: string): string {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new TypeError("Webhook URL must be a valid absolute URL.");
  }

  // The URL parser already lowercases the scheme and hostname (including
  // canonicalizing an IPv6 literal to its compressed form) per spec. It does
  // not collapse a trailing root dot in the hostname, so strip that to match
  // the SSRF guard's own hostname normalizer. The root path ("/") is left as
  // `new URL()` always produces it for a special scheme, which is already the
  // same for "https://host" and "https://host/" without any trimming.
  if (url.hostname.endsWith(".")) {
    url.hostname = url.hostname.replace(/\.$/, "");
  }

  if (url.pathname.length > 1) {
    url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  }

  return url.toString();
}

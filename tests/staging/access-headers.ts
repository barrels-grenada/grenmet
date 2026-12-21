/**
 * Cloudflare Access service-token headers for the staging hosts. One Access gate
 * covers every `*.staging.barrels.gd` host, so the two headers go on requests to
 * any https host that is exactly the staging domain or a subdomain of it (no
 * port, no http), and never to production, a look-alike host or any other
 * origin. The rule matches scripts/production/smoke.mjs `withAccessToken`.
 * Nothing is sent when either credential is unset.
 *
 * The headers ride on the browser's own request (`route.continue`), not on a
 * proxied copy: the browser follows redirects itself, and Playwright does not
 * route a redirect hop it follows after a fulfilled 3xx, so a proxy lost the
 * token on every app -> sign-in hop (#4566). Chromium keeps the overridden
 * headers across redirects, so a redirect that leaves the staging domain would
 * carry them too; `offDomainRedirect` lets the fixture fail such a run loudly.
 * The suite records no trace, so no report holds request headers. Pure, so it
 * runs under node:test.
 */
export interface CloudflareAccessCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
}

/** The headers for `url`, or null when this request must not carry them. */
export function accessHeadersFor(
  url: string,
  domain: string,
  credentials: CloudflareAccessCredentials | undefined
): Record<string, string> | null {
  if (!(credentials?.clientId && credentials.clientSecret)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const bare = domain.toLowerCase();
  const onStagingHost =
    parsed.hostname === bare || parsed.hostname.endsWith(`.${bare}`);
  if (
    !(
      onStagingHost &&
      parsed.protocol === "https:" &&
      parsed.port === "" &&
      parsed.username === "" &&
      parsed.password === ""
    )
  ) {
    return null;
  }
  return {
    "CF-Access-Client-Id": credentials.clientId,
    "CF-Access-Client-Secret": credentials.clientSecret,
  };
}

/**
 * The headers for a browser request to `url`: the request's own headers with the
 * token added, or null when the request must not carry it (off the staging
 * domain, or no credentials). Any token headers the request already has are
 * replaced, whatever their case.
 */
export function withAccessHeaders(
  url: string,
  requestHeaders: Record<string, string>,
  domain: string,
  credentials: CloudflareAccessCredentials | undefined
): Record<string, string> | null {
  const extra = accessHeadersFor(url, domain, credentials);
  if (!extra) return null;
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(requestHeaders)) {
    if (!name.toLowerCase().startsWith("cf-access-client-")) {
      headers[name] = value;
    }
  }
  return { ...headers, ...extra };
}

/**
 * True when the browser reached `url` by a redirect from `from` and the token
 * would have followed it out of the staging domain: `from` is a staging host
 * that carried the token and `url` is not one.
 */
export function offDomainRedirect(
  from: string,
  url: string,
  domain: string
): boolean {
  const probe = { clientId: "probe", clientSecret: "probe" };
  return (
    accessHeadersFor(from, domain, probe) !== null &&
    accessHeadersFor(url, domain, probe) === null
  );
}

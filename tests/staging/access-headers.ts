import type { Route } from "@playwright/test";

/**
 * Cloudflare Access for the staging hosts. One Access gate covers every
 * `*.staging.barrels.gd` host. Our Zero Trust organisation has "strict service
 * token authentication" on (Cloudflare changelog 2026-10-02) and it cannot be
 * turned off: the organisation was created after 2026-10-05. In strict mode
 * Access never returns a CF_Authorization cookie to a service-token request, so
 * every request must carry the token headers itself.
 *
 * The browser never holds the token. A context-level route handler
 * (`accessRouteHandler`) adds the headers in Node, only to https requests whose
 * host is on the staging domain, fetches with `maxRedirects: 0` and fulfils the
 * browser with that response. A 3xx therefore reaches the browser, which
 * follows it as a new request that the handler decides again by host: a
 * redirect to production or a third party goes out untouched, with no token.
 * Never use `route.continue({ headers })` or `setExtraHTTPHeaders`: Playwright
 * keeps those headers across redirects and they leaked the token (#4573).
 * Pure apart from the injected route, so it runs under node:test.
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

const TOKEN_HEADER_PREFIX = "cf-access-client-";

/** The request headers with any token-named header dropped (any letter case). */
function withoutTokenHeaders(
  headers: Record<string, string>
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) => !name.toLowerCase().startsWith(TOKEN_HEADER_PREFIX)
    )
  );
}

/**
 * The handler for `context.route("**\/*", handler)`. A request to an allowed
 * staging host is fetched by Node with the token and no redirect followed, and
 * the browser is fulfilled with the response (Set-Cookie, status and body
 * included; the request body is forwarded by Playwright). Every other request
 * continues untouched, with no added header. A failed fetch aborts the request
 * and keeps nothing: the cause may echo the token.
 */
export function accessRouteHandler(
  domain: string,
  credentials: CloudflareAccessCredentials | undefined
): (route: Route) => Promise<void> {
  return async (route) => {
    const request = route.request();
    const token = accessHeadersFor(request.url(), domain, credentials);
    if (!token) {
      await route.continue();
      return;
    }
    let response: Awaited<ReturnType<Route["fetch"]>>;
    try {
      response = await route.fetch({
        headers: { ...withoutTokenHeaders(request.headers()), ...token },
        maxRedirects: 0,
      });
    } catch {
      // Discarded on purpose: the cause may echo the token.
      await route.abort("failed").catch(() => undefined);
      return;
    }
    await route.fulfill({ response });
  };
}

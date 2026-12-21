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
 * (`accessRouteHandler`) adds the headers in Node, only to requests whose host
 * is on the staging domain (https, default port), and fulfils the browser with
 * the response. Playwright calls a route only for the FIRST url of a redirect
 * chain (verified on 1.65.1 with Chromium), so a staging -> staging redirect
 * the browser followed itself would lose the token. The handler therefore
 * resolves redirects itself, hop by hop, deciding every hop by host: a
 * navigation is answered with a small page that keeps the Set-Cookie headers
 * and calls `location.replace` (a fresh, routed navigation); any other request
 * is followed in Node with the fetch redirect rules. A redirect that leaves
 * staging (production, a third party) is handed to the browser as it is, and
 * the browser follows it with no token. Never use
 * `route.continue({ headers })` or `setExtraHTTPHeaders`: Playwright keeps
 * those headers across redirects and they leaked the token (#4573).
 * Pure apart from the injected route, so it runs under node:test.
 */
export interface CloudflareAccessCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
}

/**
 * Which scheme and ports count as a staging host. The default is production:
 * https on the default port. A test passes another policy to reach a local
 * server; nothing else ever does.
 */
export interface AccessOriginPolicy {
  readonly ports: readonly string[];
  readonly protocol: string;
}

const STAGING_ORIGIN: AccessOriginPolicy = { protocol: "https:", ports: [""] };

/** The headers for `url`, or null when this request must not carry them. */
export function accessHeadersFor(
  url: string,
  domain: string,
  credentials: CloudflareAccessCredentials | undefined,
  policy: AccessOriginPolicy = STAGING_ORIGIN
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
      parsed.protocol === policy.protocol &&
      policy.ports.includes(parsed.port) &&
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

/** The request headers without a token-named header (any case) or `host`. */
function withoutTokenHeaders(
  headers: Record<string, string>
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) =>
        !(
          name.toLowerCase().startsWith(TOKEN_HEADER_PREFIX) ||
          name.toLowerCase() === "host"
        )
    )
  );
}

const CREDENTIAL_HEADERS = new Set([
  "authorization",
  "cookie",
  "proxy-authorization",
]);

/** The headers without any that carry the previous host's credentials. */
function withoutCredentialHeaders(
  headers: Record<string, string>
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) => !CREDENTIAL_HEADERS.has(name.toLowerCase())
    )
  );
}

/**
 * The headers for the next hop: no body headers once the body is dropped and,
 * as fetch does across origins, no credential header of the previous host.
 */
function headersForHop(
  headers: Record<string, string>,
  from: string,
  to: string,
  bodyDropped: boolean
): Record<string, string> {
  const kept = bodyDropped ? withoutBodyHeaders(headers) : headers;
  return new URL(to).host === new URL(from).host
    ? kept
    : withoutCredentialHeaders(kept);
}

const MAX_HOPS = 10;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
// Headers that describe a body or the old host; dropped when a hop changes them.
const BODY_HEADERS = [
  "content-encoding",
  "content-language",
  "content-length",
  "content-location",
  "content-type",
];

type Fetched = Awaited<ReturnType<Route["fetch"]>>;

/** `text` safe inside a script block: no tag, comment or line-separator break-out. */
function scriptString(text: string): string {
  return JSON.stringify(text)
    .replaceAll("<", "\\u003c")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

/** The page that sends a navigation on to `url` as a fresh, routed request. */
function redirectPage(url: string): string {
  return [
    '<!doctype html><meta charset="utf-8"><title></title><script>',
    "location.replace(",
    scriptString(url),
    ")</script>",
  ].join("");
}

/** The method after a redirect, per the fetch spec; null keeps the body. */
function redirectedMethod(status: number, method: string): string {
  if (status === 303) return method === "HEAD" ? "HEAD" : "GET";
  if ((status === 301 || status === 302) && method === "POST") return "GET";
  return method;
}

/** The absolute Location of `response` as seen from `url`, if it has a valid one. */
function locationOf(response: Fetched, url: string): string | undefined {
  const location = response.headers().location;
  if (!location) return undefined;
  try {
    return new URL(location, url).href;
  } catch {
    return undefined;
  }
}

/** Fulfils a navigation with the page that continues to `next`, keeping Set-Cookie. */
function fulfillWithRedirectPage(
  route: Route,
  response: Fetched,
  next: string
): Promise<void> {
  const cookies = response
    .headersArray()
    .filter((header) => header.name.toLowerCase() === "set-cookie")
    .map((header) => header.value);
  return route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    headers: {
      "cache-control": "no-store",
      ...(cookies.length > 0 ? { "set-cookie": cookies.join("\n") } : {}),
    },
    body: redirectPage(next),
  });
}

/** The headers without the ones that describe a body the redirect dropped. */
function withoutBodyHeaders(
  headers: Record<string, string>
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) => !BODY_HEADERS.includes(name.toLowerCase())
    )
  );
}

/**
 * The handler for `context.route("**\/*", handler)`. A request to an allowed
 * staging host is fetched by Node with the token and no redirect followed by
 * Playwright; redirects are resolved here, hop by hop, as the header explains.
 * Every other request continues untouched, with no added header. A failure
 * aborts the request and keeps nothing: the cause may echo the token.
 */
export function accessRouteHandler(
  domain: string,
  credentials: CloudflareAccessCredentials | undefined,
  policy: AccessOriginPolicy = STAGING_ORIGIN
): (route: Route) => Promise<void> {
  const tokenFor = (url: string) =>
    accessHeadersFor(url, domain, credentials, policy);

  async function serve(route: Route): Promise<void> {
    const request = route.request();
    const base = withoutTokenHeaders(request.headers());
    let url = request.url();
    let method = request.method();
    let bodyDropped = false;
    let headers = base;
    for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
      const token = tokenFor(url);
      if (!token) throw new Error("hop left staging");
      const response: Fetched = await route.fetch({
        url,
        method,
        headers: { ...headers, ...token },
        maxRedirects: 0,
        ...(bodyDropped ? { postData: "" } : {}),
      });
      const status = response.status();
      const next = locationOf(response, url);
      if (!(REDIRECT_STATUSES.has(status) && next && tokenFor(next))) {
        // Not a redirect, or one that leaves staging: the browser gets it as is.
        await route.fulfill({ response });
        return;
      }
      const after = redirectedMethod(status, method);
      if (request.isNavigationRequest() && after === "GET") {
        await fulfillWithRedirectPage(route, response, next);
        return;
      }
      if (after !== method) {
        method = after;
        bodyDropped = true;
      }
      headers = headersForHop(headers, url, next, after !== request.method());
      url = next;
    }
    throw new Error("too many redirects");
  }

  return async (route) => {
    if (!tokenFor(route.request().url())) {
      await route.continue();
      return;
    }
    try {
      await serve(route);
    } catch {
      // Discarded on purpose: the cause may echo the token.
      await route.abort("failed").catch(() => undefined);
    }
  };
}

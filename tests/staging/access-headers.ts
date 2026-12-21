/**
 * Cloudflare Access for the staging hosts. One Access gate covers every
 * `*.staging.barrels.gd` host. The service-token headers are sent only by Node,
 * never by the browser: a browser request header survives every redirect, and
 * several staging hosts redirect to production or to a third party. Instead
 * Node asks each staging host once, with the token and `redirect: "manual"`,
 * reads the host-only `CF_Authorization` cookie Access returns after a
 * successful service-token authentication, and the journey's browser context
 * carries only that cookie. Browser cookie rules keep it on its own host.
 * Access returns the cookie unless "strict service token authentication"
 * (Cloudflare changelog 2026-10-02) is on; then acquisition fails fast.
 * Pure apart from the injected fetch, so it runs under node:test.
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

/** A cookie in the shape of Playwright's `context.addCookies`. */
export interface BrowserCookie {
  readonly domain: string;
  readonly expires?: number;
  readonly httpOnly: boolean;
  readonly name: string;
  readonly path: string;
  readonly sameSite?: "Strict" | "Lax" | "None";
  readonly secure: boolean;
  readonly value: string;
}

export const ACCESS_COOKIE = "CF_Authorization";

const INTEGER = /^-?\d+$/u;
const SAME_SITE = { strict: "Strict", lax: "Lax", none: "None" } as const;

/** The cookie fields one Set-Cookie attribute changes (never the domain). */
function cookieAttribute(
  key: string,
  value: string,
  now: number,
  current: BrowserCookie
): Partial<BrowserCookie> {
  const sameSite = SAME_SITE[value.toLowerCase() as keyof typeof SAME_SITE];
  if (key === "path" && value.startsWith("/")) return { path: value };
  if (key === "secure") return { secure: true };
  if (key === "httponly") return { httpOnly: true };
  if (key === "samesite" && sameSite) return { sameSite };
  if (key === "max-age" && INTEGER.test(value)) {
    return { expires: Math.floor(now / 1000) + Number(value) };
  }
  if (key === "expires" && current.expires === undefined) {
    const time = Date.parse(value);
    if (!Number.isNaN(time)) return { expires: Math.floor(time / 1000) };
  }
  return {};
}

/**
 * Reads one Set-Cookie value as a host-only cookie for `host`. The Domain
 * attribute is ignored on purpose, so the cookie can never be widened to a
 * parent domain. Null for a malformed value.
 */
export function parseHostCookie(
  header: string,
  host: string,
  now: number = Date.now()
): BrowserCookie | null {
  const [pair, ...attributes] = header.split(";").map((part) => part.trim());
  const equals = pair?.indexOf("=") ?? -1;
  if (!pair || equals <= 0) return null;
  let cookie: {
    -readonly [K in keyof BrowserCookie]: BrowserCookie[K];
  } = {
    name: pair.slice(0, equals),
    value: pair.slice(equals + 1),
    domain: host,
    path: "/",
    httpOnly: false,
    secure: false,
  };
  for (const attribute of attributes) {
    const index = attribute.indexOf("=");
    const key = (index < 0 ? attribute : attribute.slice(0, index))
      .trim()
      .toLowerCase();
    const value = index < 0 ? "" : attribute.slice(index + 1).trim();
    cookie = { ...cookie, ...cookieAttribute(key, value, now, cookie) };
  }
  return cookie;
}

export type AccessFetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Asks `https://<host>/` with the token (Node fetch, no redirect followed) and
 * returns the host-only CF_Authorization cookie, or null when the host did not
 * answer or returned none. Every failure is swallowed: no error, message or
 * cause is kept, so nothing can echo the token.
 */
export async function acquireAccessCookie(
  host: string,
  domain: string,
  credentials: CloudflareAccessCredentials | undefined,
  fetchImpl: AccessFetch = fetch,
  timeoutMs = 20_000
): Promise<BrowserCookie | null> {
  const url = `https://${host}/`;
  const headers = accessHeadersFor(url, domain, credentials);
  if (!headers) return null;
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    for (const value of response.headers.getSetCookie()) {
      const cookie = parseHostCookie(value, host);
      if (cookie?.name === ACCESS_COOKIE && cookie.value) {
        return { ...cookie, secure: true };
      }
    }
  } catch {
    // Discarded on purpose: the cause may echo the token.
  }
  return null;
}

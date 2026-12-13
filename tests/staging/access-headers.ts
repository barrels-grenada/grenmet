/**
 * Cloudflare Access service-token headers for the staging sites behind Access:
 * Events and the GMS Dashboard (#3638). The rule matches scripts/production/smoke.mjs
 * `withAccessToken`: the two headers go only on requests whose origin is exactly
 * https://<app>.<domain> for the one app a journey opts in to, never on the API,
 * the Barrels sign-in host or another app, and nothing is sent when either
 * credential is unset.
 *
 * The request that carries the token is made with Node's fetch, not with a
 * Playwright API request: Playwright writes the headers of its own requests into
 * its error call logs, which the report uploads. Pure, so it runs under node:test.
 */
export interface CloudflareAccessCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
}

/**
 * The options a journey uses to reach the Events site with the Access token. The
 * journey that carries the token records no trace, screenshot or video.
 */
export const EVENTS_ACCESS_USE = {
  eventsAccess: true,
  trace: "off",
  screenshot: "off",
  video: "off",
} as const;

/**
 * The options a GMS Dashboard journey uses. Same recording rule as Events: the
 * trace, screenshot and video would hold the token's request headers.
 */
export const GMSDASH_ACCESS_USE = {
  gmsdashAccess: true,
  trace: "off",
  screenshot: "off",
  video: "off",
} as const;

/** The staging apps that sit behind Access. */
export type AccessApp = "events" | "gmsdash";

/** The headers for `url`, or null when this request must not carry them. */
export function accessHeadersFor(
  url: string,
  domain: string,
  credentials: CloudflareAccessCredentials | undefined,
  app: AccessApp = "events"
): Record<string, string> | null {
  if (!(credentials?.clientId && credentials.clientSecret)) return null;
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return null;
  }
  if (origin !== `https://${app}.${domain}`) return null;
  return {
    "CF-Access-Client-Id": credentials.clientId,
    "CF-Access-Client-Secret": credentials.clientSecret,
  };
}

/** What the browser's request looks like, as the route hands it over. */
export interface RoutedRequest {
  readonly body: Uint8Array | null;
  readonly headers: Record<string, string>;
  readonly method: string;
  readonly url: string;
}

/** What the route does with the request. */
export type RouteDecision =
  | { readonly kind: "fallback" }
  | { readonly kind: "abort" }
  | {
      readonly kind: "fulfill";
      readonly status: number;
      readonly headers: Record<string, string>;
      readonly body: Uint8Array;
      /** Raw Set-Cookie values, only when the route asked to keep cookies. */
      readonly setCookies: readonly string[];
    };

export interface RouteOptions {
  /** The app whose origin carries the token. Defaults to "events". */
  readonly app?: AccessApp;
  /**
   * The staging basic-auth gate (STAGING_BASIC_AUTH). Traefik checks it behind
   * Access on every staging web host, Events included. The browser sends it only
   * after a 401 challenge, and a routed request never sees that challenge, so the
   * proxied request carries it itself when the browser did not.
   */
  readonly basicAuth?: { username: string; password: string } | undefined;
  readonly credentials: CloudflareAccessCredentials | undefined;
  readonly domain: string;
  /** Node's fetch in a run; a stub in the unit tests. */
  readonly fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  /**
   * Hand the upstream Set-Cookie values back (as `setCookies`) so a signed-in
   * journey keeps its session. Off for the read-only Events journeys.
   */
  readonly keepCookies?: boolean;
  readonly timeoutMs?: number;
}

/** Request headers the proxied request must not carry over (the client's own). */
const DROPPED_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "accept-encoding",
  "transfer-encoding",
  "keep-alive",
  "upgrade",
]);

/**
 * Response headers not copied back: the body is decoded and re-framed by Node,
 * and Set-Cookie is never copied as a header (a multi-value header cannot be
 * handed back to the browser); with keepCookies the caller gets the raw values
 * in `setCookies` and stores them on the browser context.
 */
const DROPPED_RESPONSE_HEADERS = new Set([
  "set-cookie",
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
]);

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Decides one routed request. Requests off the exact app origin, or with no
 * credentials, fall back to the browser untouched. Events requests are sent by
 * Node's fetch with the Access headers and never follow a redirect: a 3xx from
 * Access goes back to the browser as it is, so the login host never sees the
 * headers. Any failure becomes "abort" with no error kept, so no message, cause or
 * call log can carry the token.
 */
export async function routeAccessRequest(
  request: RoutedRequest,
  options: RouteOptions
): Promise<RouteDecision> {
  const extra = accessHeadersFor(
    request.url,
    options.domain,
    options.credentials,
    options.app
  );
  if (!extra) return { kind: "fallback" };
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (!DROPPED_REQUEST_HEADERS.has(name.toLowerCase())) headers[name] = value;
  }
  const hasAuthorization = Object.keys(headers).some(
    (name) => name.toLowerCase() === "authorization"
  );
  if (options.basicAuth && !hasAuthorization) {
    const { username, password } = options.basicAuth;
    headers.Authorization = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
  }
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const fetchImpl = options.fetchImpl ?? fetch;
  try {
    const upstream = await fetchImpl(request.url, {
      method: request.method,
      headers: { ...headers, ...extra },
      body: hasBody ? (request.body ?? undefined) : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    const body = new Uint8Array(await upstream.arrayBuffer());
    const responseHeaders: Record<string, string> = {};
    upstream.headers.forEach((value, name) => {
      if (!DROPPED_RESPONSE_HEADERS.has(name)) responseHeaders[name] = value;
    });
    return {
      kind: "fulfill",
      status: upstream.status,
      headers: responseHeaders,
      body,
      setCookies: options.keepCookies ? upstream.headers.getSetCookie() : [],
    };
  } catch {
    // The error is discarded on purpose: its message or cause may echo the token.
    return { kind: "abort" };
  }
}

/** A cookie in the shape of Playwright's `context.addCookies`. */
export interface BrowserCookie {
  readonly domain?: string;
  readonly expires?: number;
  readonly httpOnly?: boolean;
  readonly name: string;
  readonly path?: string;
  readonly sameSite?: "Strict" | "Lax" | "None";
  readonly secure?: boolean;
  readonly value: string;
}

const INTEGER = /^-?\d+$/u;
const LEADING_DOT = /^\./u;
const SAME_SITE = { strict: "Strict", lax: "Lax", none: "None" } as const;

type CookieDraft = {
  -readonly [K in keyof BrowserCookie]: BrowserCookie[K];
};

interface ParsedCookie {
  cookie: CookieDraft;
  domain?: string;
  path?: string;
}

/** Applies one Set-Cookie attribute to the cookie being built. */
function applyAttribute(
  state: ParsedCookie,
  key: string,
  value: string,
  now: number
): ParsedCookie {
  const { cookie } = state;
  if (key === "domain" && value) return { ...state, domain: value };
  if (key === "path" && value.startsWith("/")) return { ...state, path: value };
  if (key === "secure")
    return { ...state, cookie: { ...cookie, secure: true } };
  if (key === "httponly") {
    return { ...state, cookie: { ...cookie, httpOnly: true } };
  }
  if (key === "samesite" && value.toLowerCase() in SAME_SITE) {
    const sameSite = SAME_SITE[value.toLowerCase() as keyof typeof SAME_SITE];
    return { ...state, cookie: { ...cookie, sameSite } };
  }
  if (key === "max-age" && INTEGER.test(value)) {
    const expires = Math.floor(now / 1000) + Number(value);
    return { ...state, cookie: { ...cookie, expires } };
  }
  if (key === "expires" && cookie.expires === undefined) {
    const time = Date.parse(value);
    if (!Number.isNaN(time)) {
      return {
        ...state,
        cookie: { ...cookie, expires: Math.floor(time / 1000) },
      };
    }
  }
  return state;
}

/** True when a Domain is the request host or a parent of it, as a browser requires. */
function domainMatchesHost(domain: string, requestUrl: string): boolean {
  const host = new URL(requestUrl).hostname;
  const bare = domain.replace(LEADING_DOT, "").toLowerCase();
  return (host === bare || host.endsWith(`.${bare}`)) && bare.includes(".");
}

/**
 * Parses one Set-Cookie value for `requestUrl`. A cookie with no Domain
 * attribute is host-only. Returns null for a malformed value.
 */
export function parseSetCookie(
  header: string,
  requestUrl: string,
  now: number = Date.now()
): BrowserCookie | null {
  const [pair, ...attributes] = header.split(";").map((part) => part.trim());
  const equals = pair?.indexOf("=") ?? -1;
  if (!pair || equals <= 0) return null;
  let state: ParsedCookie = {
    cookie: { name: pair.slice(0, equals), value: pair.slice(equals + 1) },
  };
  for (const attribute of attributes) {
    const index = attribute.indexOf("=");
    const key = (index < 0 ? attribute : attribute.slice(0, index))
      .trim()
      .toLowerCase();
    const value = index < 0 ? "" : attribute.slice(index + 1).trim();
    state = applyAttribute(state, key, value, now);
  }
  const { cookie, domain, path } = state;
  if (domain && !domainMatchesHost(domain, requestUrl)) return null;
  // No Domain attribute means host-only: a domain without a leading dot.
  return {
    ...cookie,
    domain: domain ?? new URL(requestUrl).hostname,
    path: path ?? "/",
  };
}

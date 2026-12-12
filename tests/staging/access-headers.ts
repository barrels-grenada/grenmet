/**
 * Cloudflare Access service-token headers for the staging Events site (the
 * Events app sits behind Access). The rule matches scripts/production/smoke.mjs
 * `withAccessToken`: the two headers go only on requests whose origin is exactly
 * https://events.<domain>, never on the API or another host, and nothing is sent
 * when either credential is unset.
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

/** The headers for `url`, or null when this request must not carry them. */
export function accessHeadersFor(
  url: string,
  domain: string,
  credentials: CloudflareAccessCredentials | undefined
): Record<string, string> | null {
  if (!(credentials?.clientId && credentials.clientSecret)) return null;
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return null;
  }
  if (origin !== `https://events.${domain}`) return null;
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
    };

export interface RouteOptions {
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
 * and Set-Cookie is not copied (the Events journeys are read-only and need no
 * session; a multi-value header cannot be handed back to the browser).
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
 * Decides one routed request. Requests off the exact Events origin, or with no
 * credentials, fall back to the browser untouched. Events requests are sent by
 * Node's fetch with the Access headers and never follow a redirect: a 3xx from
 * Access goes back to the browser as it is, so the login host never sees the
 * headers. Any failure becomes "abort" with no error kept, so no message, cause or
 * call log can carry the token.
 */
export async function routeEventsRequest(
  request: RoutedRequest,
  options: RouteOptions
): Promise<RouteDecision> {
  const extra = accessHeadersFor(
    request.url,
    options.domain,
    options.credentials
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
    };
  } catch {
    // The error is discarded on purpose: its message or cause may echo the token.
    return { kind: "abort" };
  }
}

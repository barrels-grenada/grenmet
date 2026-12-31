import { isLockedAnswer, isSessionLocked } from "@barrelsgd/auth/server";
import {
  contentSecurityPolicyNonceHeaders,
  generateNonce,
} from "@barrelsgd/ui/lib/content-security-policy";
import { twoStepProblemIn } from "@barrelsgd/ui/lib/two-step-refusal";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { buildApiProxyUrl } from "@/lib/api-proxy-target";
import { getAuthApiBaseUrl } from "@/lib/auth-config";
import { isBackgroundRequest } from "@/lib/background-request";
import { env } from "@/lib/env";
import { OLD_REGISTER_PAGE } from "@/lib/page-account";
import { reportError } from "@/lib/report-error";
import {
  isOldRegisterCheck,
  isSameOrigin,
  isWriteMethod,
  pageAccountRefusal,
  refusalStatus,
} from "@/lib/request-guards";
import type { SessionAccessTokenResponse } from "@/lib/server-session";
import {
  clearSessionCookieOnResponse,
  exchangeSessionForAccessToken,
  isAuthApiError,
  readSessionCookie,
} from "@/lib/server-session";

/**
 * Largest request body the proxy will read. The biggest upload staff make
 * through this proxy is an HR document (the API accepts up to 25 MB and answers
 * with its own 413 message above that). The extra 1 MB covers multipart framing,
 * so that message stays reachable while an unbounded body is still stopped here.
 */
const MAX_REQUEST_BYTES = 26 * 1024 * 1024;

const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  "connection",
  "content-length",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/**
 * Request headers passed to FastAPI. Everything else is dropped: the browser
 * cookie (the session is exchanged for the bearer token), x-forwarded-* (the API
 * reads its own proxy's), and any header a caller adds to steer the upstream.
 */
const FORWARDED_REQUEST_HEADERS = [
  "accept",
  "accept-language",
  "content-type",
  "if-match",
  "if-modified-since",
  "if-none-match",
  "if-unmodified-since",
  "range",
  "x-request-id",
] as const;

/**
 * Organisation-zone modules that read `X-Barrels-Organisation`. The header is
 * forwarded for these paths only; FastAPI re-checks membership on every call.
 */
const ORGANISATION_HEADER_PATHS = [
  "/api/v1/aviationmet/",
  "/api/v1/forecast-verification/",
] as const;

const STORES_BOOKING_PATH =
  /^\/api\/v1\/stores\/(?:stock-movements|requisitions\/[^/]+\/deliver)$/u;

function buildUpstreamHeaders(
  request: NextRequest,
  accessToken: string,
  upstreamUrl: URL
): Headers {
  const upstreamHeaders = new Headers();

  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) {
      upstreamHeaders.set(name, value);
    }
  }
  const organisation = request.headers.get("x-barrels-organisation");
  // Decided on the validated upstream path, not the browser's spelling of it.
  const { pathname } = upstreamUrl;
  if (
    organisation !== null &&
    ORGANISATION_HEADER_PATHS.some((prefix) => pathname.startsWith(prefix))
  ) {
    upstreamHeaders.set("x-barrels-organisation", organisation);
  }
  const bookingKey = request.headers.get("idempotency-key");
  if (
    bookingKey !== null &&
    request.method === "POST" &&
    STORES_BOOKING_PATH.test(pathname)
  ) {
    upstreamHeaders.set("idempotency-key", bookingKey);
  }
  upstreamHeaders.set("authorization", `Bearer ${accessToken}`);

  return upstreamHeaders;
}

type BoundedBody =
  | { status: "ok"; body: ArrayBuffer | undefined }
  | { status: "too-large" };

/** Reads the body up to MAX_REQUEST_BYTES, never more than that into memory. */
async function readBoundedBody(request: NextRequest): Promise<BoundedBody> {
  if (request.method === "GET" || request.method === "HEAD") {
    return { status: "ok", body: undefined };
  }
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) {
    return { status: "too-large" };
  }
  if (!request.body) {
    return { status: "ok", body: undefined };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > MAX_REQUEST_BYTES) {
      await reader.cancel();
      return { status: "too-large" };
    }
    chunks.push(value);
  }
  if (total === 0) {
    return { status: "ok", body: undefined };
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { status: "ok", body: body.buffer };
}

function buildProxyResponse(upstreamResponse: Response): NextResponse {
  const responseHeaders = new Headers(upstreamResponse.headers);

  for (const headerName of HOP_BY_HOP_RESPONSE_HEADERS) {
    responseHeaders.delete(headerName);
  }
  // The API sets no global no-store, and these responses are personal: a
  // response with no Cache-Control of its own is never cached by a shared cache.
  if (!responseHeaders.has("cache-control")) {
    responseHeaders.set("cache-control", "private, no-store");
  }

  // src/proxy.ts no longer sees /api (its body would be copied first, #2351), so
  // the app's policy is set here, as the proxy used to set it: a file the API
  // sends and a person opens at its address (HTML, SVG) still gets the same
  // nonce policy, with `frame-ancestors 'self'` so the PDF previews that frame
  // these answers keep working. Appended, so a policy the API sent stays too and
  // the browser applies both.
  for (const { key, value } of contentSecurityPolicyNonceHeaders({
    app: "gaa-admin",
    dsn: env.NEXT_PUBLIC_SENTRY_DSN,
    environment: env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
    isProduction: env.NODE_ENV === "production",
    nonce: generateNonce(),
  })) {
    responseHeaders.append(key, value);
  }

  return new NextResponse(upstreamResponse.body, {
    headers: responseHeaders,
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
  });
}

/** The session gave no token, so nothing was sent on. */
function refuseSession(error: unknown): NextResponse {
  if (isAuthApiError(error) && error.status === 401) {
    const response = NextResponse.json(
      { code: error.code, detail: error.detail },
      { status: 401 }
    );
    // A locked session is not over: its person unlocks it on the page.
    if (!isSessionLocked(error)) clearSessionCookieOnResponse(response);
    return response;
  }
  // A clear refusal, before anything was sent on: the page must be able to say that
  // nothing was changed and which sign-in is missing. The session itself stays.
  if (
    isAuthApiError(error) &&
    error.status === 403 &&
    twoStepProblemIn(error.detail)
  ) {
    return NextResponse.json(
      { detail: error.detail },
      { headers: { "cache-control": "no-store" }, status: 403 }
    );
  }
  reportError(error, "api-proxy");

  return NextResponse.json(
    {
      detail: isAuthApiError(error)
        ? error.detail
        : "Unable to reach the auth service.",
    },
    { status: 503 }
  );
}

async function handleProxy(request: NextRequest): Promise<NextResponse> {
  const upstreamUrl = buildApiProxyUrl(
    request.nextUrl.pathname,
    request.nextUrl.search,
    getAuthApiBaseUrl()
  );
  if (!upstreamUrl) {
    return NextResponse.json(
      { detail: "Invalid request path." },
      { status: 400 }
    );
  }

  if (isWriteMethod(request.method) && !isSameOrigin(request.headers)) {
    return NextResponse.json(
      { detail: "Request origin not allowed." },
      { status: 403 }
    );
  }

  const sessionToken = await readSessionCookie();
  if (!sessionToken) {
    return NextResponse.json(
      { detail: "Authentication required." },
      { status: 401 }
    );
  }

  let session: SessionAccessTokenResponse;
  try {
    // A poll nobody made (the notification bell) must not keep the session alive.
    session = await exchangeSessionForAccessToken(
      sessionToken,
      isBackgroundRequest(request)
    );
  } catch (error) {
    return refuseSession(error);
  }

  if (isOldRegisterCheck(request, upstreamUrl.pathname)) {
    return NextResponse.json(OLD_REGISTER_PAGE, {
      headers: { "cache-control": "no-store" },
    });
  }

  // The same exchange gave the token the write goes on with, so nobody can sign in
  // between this check and the write.
  const refusal = pageAccountRefusal(
    request,
    upstreamUrl.pathname,
    session.user
  );
  if (refusal) {
    return NextResponse.json(refusal, {
      headers: { "cache-control": "no-store" },
      status: refusalStatus(refusal, upstreamUrl.pathname),
    });
  }

  const bounded = await readBoundedBody(request);
  if (bounded.status === "too-large") {
    return NextResponse.json(
      { detail: "The request is too large." },
      { headers: { "cache-control": "no-store" }, status: 413 }
    );
  }

  const upstreamResponse = await fetch(upstreamUrl, {
    body: bounded.body,
    cache: "no-store",
    headers: buildUpstreamHeaders(request, session.access_token, upstreamUrl),
    method: request.method,
    redirect: "manual",
  });

  const locked = await isLockedAnswer(upstreamResponse);
  const response = buildProxyResponse(upstreamResponse);

  if (upstreamResponse.status === 401 && !locked) {
    clearSessionCookieOnResponse(response);
  }

  return response;
}

export {
  handleProxy as DELETE,
  handleProxy as GET,
  handleProxy as HEAD,
  handleProxy as OPTIONS,
  handleProxy as PATCH,
  handleProxy as POST,
  handleProxy as PUT,
};

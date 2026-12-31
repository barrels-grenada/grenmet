import { isAuthApiError } from "@barrelsgd/auth";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getAuthConfig } from "@/lib/auth-config";
import { isBackgroundRequest } from "@/lib/background-request";
import { BodyTooLargeError, readCapped } from "@/lib/inputs";
import {
  PAGE_ACCOUNT_HEADER,
  PAGE_ACCOUNT_STATUS,
  pageAccountRefusal,
} from "@/lib/page-account";
import { isSameOrigin } from "@/lib/request-guards";
import {
  exchangeSessionForAccessToken,
  readSessionCookie,
} from "@/lib/server-session";
import { serviceApiUrl } from "@/lib/service-api";

/**
 * The calls that the pages of the airport services make from the browser (Bus, Janitor
 * and Stores), and no others (`serviceApiUrl`). The session cookie never leaves this
 * server: FastAPI gets the person's token and checks their right on every call.
 */

const TIMEOUT_MS = 15_000;
const NO_STORE = { "Cache-Control": "private, no-store" };
const ANSWER_HEADERS = [
  "content-type",
  "idempotency-replayed",
  "retry-after",
  "x-request-id",
] as const;
/** A repeated booking counts once: FastAPI knows it by the key of the form. */
const BOOKING_PATH =
  /\/stores\/(?:stock-movements|requisitions\/[^/]+\/deliver)$/u;

const refuse = (status: number, detail: string, code?: string) =>
  NextResponse.json({ code, detail }, { headers: NO_STORE, status });

/** No token, so nothing was sent on. The page's `SignInWatch` sees to a lock. */
function refuseSession(error: unknown) {
  if (isAuthApiError(error) && (error.status === 401 || error.status === 403)) {
    return refuse(error.status, error.detail, error.code);
  }
  return refuse(503, "Sign-in could not be checked. Nothing was sent.");
}

async function forward(
  request: NextRequest,
  url: URL,
  accessToken: string,
  body: string | undefined
) {
  const headers = new Headers({
    accept: "application/json",
    authorization: `Bearer ${accessToken}`,
  });
  const type = request.headers.get("content-type");
  if (type && body) headers.set("content-type", type);
  const bookingKey = request.headers.get("idempotency-key");
  if (
    bookingKey !== null &&
    request.method === "POST" &&
    BOOKING_PATH.test(url.pathname)
  ) {
    headers.set("idempotency-key", bookingKey);
  }
  const response = await fetch(url, {
    body: body || undefined,
    cache: "no-store",
    headers,
    method: request.method,
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const kept = new Headers(NO_STORE);
  for (const name of ANSWER_HEADERS) {
    const value = response.headers.get(name);
    if (value) kept.set(name, value);
  }
  return new NextResponse(response.body, {
    headers: kept,
    status: response.status,
  });
}

async function handle(request: NextRequest) {
  const { authApiBaseUrl, authApiPrefix } = getAuthConfig();
  const { pathname, search } = request.nextUrl;
  const url = serviceApiUrl(
    request.method,
    { pathname, search },
    { apiPrefix: authApiPrefix ?? "/api/v1", baseUrl: authApiBaseUrl }
  );
  if (!url) return refuse(404, "Not found.");
  const isWrite = request.method !== "GET";
  if (isWrite && !isSameOrigin(request.headers)) {
    return refuse(403, "Request origin not allowed.");
  }
  const secret = await readSessionCookie();
  if (!secret) return refuse(401, "Sign in to go on.");

  let session: Awaited<ReturnType<typeof exchangeSessionForAccessToken>>;
  try {
    session = await exchangeSessionForAccessToken(
      secret,
      isBackgroundRequest(request.headers)
    );
  } catch (error) {
    return refuseSession(error);
  }
  // The same exchange gave the token that the write goes on with, so nobody can sign
  // in between this check and the write.
  const refusal = pageAccountRefusal(
    request.headers.get(PAGE_ACCOUNT_HEADER),
    isWrite,
    session.user
  );
  if (refusal) return refuse(PAGE_ACCOUNT_STATUS, refusal);

  let body: string | undefined;
  try {
    body = isWrite ? await readCapped(request) : undefined;
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return refuse(413, "That was too long to send. Nothing was saved.");
    }
    throw error;
  }
  try {
    return await forward(request, url, session.access_token, body);
  } catch {
    // After a write nobody knows whether it was stored: the page says so for a 5xx.
    return refuse(504, "The server did not answer.");
  }
}

export {
  handle as DELETE,
  handle as GET,
  handle as PATCH,
  handle as POST,
  handle as PUT,
};

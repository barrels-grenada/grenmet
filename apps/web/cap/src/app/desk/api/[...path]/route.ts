import type { AuthConfig, SessionUserPublic } from "@barrelsgd/auth";
import { isAuthApiError } from "@barrelsgd/auth";
import {
  clearSessionCookieOnResponse,
  exchangeSessionForAccessToken,
  isLockedAnswer,
  isSessionLocked,
  readSessionCookie,
} from "@barrelsgd/auth/server";
import { twoStepProblemIn } from "@barrelsgd/ui/lib/two-step-refusal";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getAuthConfig } from "@/lib/desk/auth-config";
import {
  addNote,
  answerNotes,
  NOT_DONE_COOKIE,
  NOT_DONE_OPTIONS,
  NOT_DONE_SECONDS,
  notDoneNote,
} from "@/lib/desk/not-done";
import {
  PAGE_ACCOUNT_HEADER,
  PAGE_OUT_OF_DATE,
  pageAccountRefusal,
} from "@/lib/desk/page-account";
import type { DeskCall } from "@/lib/desk/proxy-rules";
import {
  DESK_API_PREFIX,
  deskUpstreamUrl,
  resolveDeskCall,
} from "@/lib/desk/proxy-rules";
import {
  BodyTooLargeError,
  isSameOrigin,
  readLimitedBody,
} from "@/lib/desk/request-guards";
import { reportError } from "@/lib/report-error";

/**
 * Validate and proxy only (AGENTS.md): the desk's browser calls reach FastAPI
 * here with the forecaster's staff token. No rules live in this file; FastAPI
 * checks every permission and transition.
 */
export const dynamic = "force-dynamic";

const NO_STORE = "private, no-store";

function refuse(status: number, detail: string): NextResponse {
  return NextResponse.json(
    { detail },
    { status, headers: { "Cache-Control": NO_STORE } }
  );
}

/** The read of one warning, the first call of a step: its refusal keeps what was typed. */
const ALERT_READ = "/alerts/{id}";

/**
 * The answer to a change, or to the read before it, from a page that was opened for
 * another account. A read from a page that names no account goes on.
 */
function refuseOtherPage(
  request: NextRequest,
  user: SessionUserPublic,
  call: DeskCall
): NextResponse | null {
  const named = request.headers.get(PAGE_ACCOUNT_HEADER);
  if (
    request.method === "GET" &&
    !(named && call.template.endsWith(ALERT_READ))
  )
    return null;
  const refusal = pageAccountRefusal(named, {
    id: user.id,
    name: user.full_name || user.email,
  });
  if (!refusal) return null;
  const response = NextResponse.json(refusal.data, {
    headers: { "Cache-Control": NO_STORE },
    status: refusal.status,
  });
  const now = new Date();
  const kept = request.cookies.get(NOT_DONE_COOKIE)?.value ?? "";
  const note =
    refusal.data.code === PAGE_OUT_OF_DATE
      ? notDoneNote(call.template, now, call.ids[0])
      : null;
  if (note) keepNotes(response, kept, addNote(kept, note, now));
  return response;
}

function keepNotes(response: NextResponse, before: string, notes: string) {
  if (notes === before) return;
  response.cookies.set(NOT_DONE_COOKIE, notes, {
    ...NOT_DONE_OPTIONS,
    maxAge: notes ? NOT_DONE_SECONDS : 0,
  });
}

/**
 * A change was sent on, whatever came of it, so the notice of an earlier refusal goes.
 * One about a step on a warning stays until a step on that warning was sent on.
 */
function clearNote(
  request: NextRequest,
  call: DeskCall,
  response: NextResponse
) {
  const kept = request.cookies.get(NOT_DONE_COOKIE)?.value;
  if (request.method === "GET" || !kept) return;
  const sent = notDoneNote(call.template, new Date(), call.ids[0]);
  if (sent) keepNotes(response, kept, answerNotes(kept, sent));
}

/** Built new: nothing else that the browser sent goes to FastAPI. */
function upstreamHeaders(request: NextRequest, accessToken: string): Headers {
  const headers = new Headers({
    accept: "application/json",
    authorization: `Bearer ${accessToken}`,
  });
  for (const name of ["content-type", "x-request-id"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

/**
 * The session gave no token, or the API no longer takes it, so the change was not made.
 * A locked session keeps its cookie, for the unlock on the page.
 */
function refuseSession(config: AuthConfig, error: unknown): NextResponse {
  if (isSessionLocked(error)) {
    return NextResponse.json(
      {
        code: "session_locked",
        detail: "Your desk session is locked. Unlock it to go on.",
      },
      { headers: { "Cache-Control": NO_STORE }, status: 401 }
    );
  }
  if (isAuthApiError(error) && error.status === 401) {
    const response = refuse(401, "Your desk session has ended.");
    clearSessionCookieOnResponse(config, response);
    return response;
  }
  // A clear refusal, before anything was sent on: the page must be able to say that
  // nothing was done and which sign-in is missing. The session itself stays.
  if (
    isAuthApiError(error) &&
    error.status === 403 &&
    twoStepProblemIn(error.detail)
  ) {
    return refuse(403, error.detail);
  }
  reportError(error, "cap-desk-proxy");
  return refuse(503, "The sign-in service did not answer.");
}

/** A 401 that no unlock can answer: the cookie is of no more use. */
async function isSessionOver(upstream: Response): Promise<boolean> {
  return upstream.status === 401 && !(await isLockedAnswer(upstream));
}

async function handle(request: NextRequest): Promise<NextResponse> {
  const path = request.nextUrl.pathname.slice(DESK_API_PREFIX.length);
  // Only the allow-listed template and its UUIDs reach the upstream URL below.
  // The browser's path and query string are never used to build it.
  const call = resolveDeskCall(request.method, path);
  if (!call) {
    return refuse(404, "Not found.");
  }
  // Same-site pages on other barrels.gd hosts still send a Lax cookie, so a
  // change must come from this host's own pages.
  if (request.method !== "GET" && !isSameOrigin(request.headers)) {
    return refuse(403, "This request did not come from the warning desk.");
  }

  const config = getAuthConfig();
  const sessionToken = await readSessionCookie(config);
  if (!sessionToken) return refuse(401, "Sign in to the warning desk.");

  let exchange: Awaited<ReturnType<typeof exchangeSessionForAccessToken>>;
  try {
    exchange = await exchangeSessionForAccessToken(config, sessionToken);
  } catch (error) {
    return refuseSession(config, error);
  }

  const otherPage = refuseOtherPage(request, exchange.user, call);
  if (otherPage) return otherPage;

  let body: Uint8Array | undefined;
  if (request.method !== "GET") {
    try {
      body = await readLimitedBody(request);
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        return refuse(413, "The request is too large.");
      }
      throw error;
    }
  }
  let upstream: Response;
  try {
    upstream = await fetch(deskUpstreamUrl(call, config.authApiBaseUrl), {
      body: body && body.byteLength > 0 ? Buffer.from(body) : undefined,
      cache: "no-store",
      headers: upstreamHeaders(request, exchange.access_token),
      method: request.method,
      redirect: "manual",
    });
  } catch (error) {
    // The change may have arrived all the same, so the note goes here too.
    reportError(error, "cap-desk-proxy");
    const response = refuse(502, "The warning service did not answer.");
    clearNote(request, call, response);
    return response;
  }

  const over = await isSessionOver(upstream);
  const response = new NextResponse(upstream.body, {
    status: upstream.status,
    headers: {
      "Cache-Control": NO_STORE,
      "Content-Type":
        upstream.headers.get("content-type") ?? "application/json",
    },
  });
  clearNote(request, call, response);
  if (over) clearSessionCookieOnResponse(config, response);
  return response;
}

export { handle as GET, handle as PATCH, handle as POST };

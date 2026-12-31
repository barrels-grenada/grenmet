import "server-only";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import type { AuthConfig } from "../types";
import { isAuthApiError } from "../types";
import {
  clearSessionCookieOnResponse,
  readSessionCookie,
} from "./auth-api-fetch";
import { isSameOrigin } from "./auth-redirect";
import {
  exchangeSessionForAccessToken,
  logoutAllSessions,
  readSessionState,
  sessionAccountId,
  signOutOfBrowser,
} from "./session";

/** Set by completeAppSignIn({ notice: true }); read once by the status route. */
export function noticeCookieName(config: AuthConfig): string {
  return `${config.sessionCookieName}_notice`;
}

export interface AccountStatus {
  /** The account's id: the page sends it with its sign-out. */
  readonly accountId?: string;
  readonly accountUrl?: string;
  readonly email?: string;
  readonly name?: string;
  /** First page after a single sign-on sign-in: say which account it was. */
  readonly notice?: boolean;
  readonly signedIn: boolean;
}

function json(status: AccountStatus): NextResponse {
  const response = NextResponse.json(status);
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/**
 * `GET /auth/me` for public sites (ADR-0017): who is signed in, without making
 * every page read cookies. Visitors without a cookie never reach the API.
 */
export async function accountStatusResponse(
  config: AuthConfig,
  request: NextRequest
): Promise<NextResponse> {
  const sessionToken = await readSessionCookie(config);
  if (!sessionToken) return json({ signedIn: false });
  try {
    const { user } = await exchangeSessionForAccessToken(config, sessionToken);
    const response = json({
      signedIn: true,
      name: user.full_name || user.email,
      email: user.email,
      accountId: user.id,
      accountUrl: config.authAppUrl,
      notice: request.cookies.has(noticeCookieName(config)),
    });
    response.cookies.delete(noticeCookieName(config));
    return response;
  } catch (error) {
    if (
      isAuthApiError(error) &&
      (error.status === 401 || error.status === 403)
    ) {
      const response = json({ signedIn: false });
      clearSessionCookieOnResponse(config, response);
      return response;
    }
    throw error;
  }
}

/**
 * A deliberate browser sign-out after the origin and page account checks.
 * Clear this app's cookie even if the other sessions might still be open.
 */
export async function browserSignOutResponse(
  config: AuthConfig,
  options: {
    signedOutUrl: string | URL;
    reportError: (error: unknown, area: string) => void;
    json?: boolean;
  }
): Promise<NextResponse> {
  const token = await readSessionCookie(config);
  const result = token
    ? await signOutOfBrowser(config, token)
    : { ended: true as const };
  const landing = new URL(options.signedOutUrl);
  if (!result.ended) {
    options.reportError(result.error, `${config.appName}-logout`);
    landing.searchParams.set("app", config.appName);
    landing.searchParams.set("done", "not-ended");
  }
  const response = options.json
    ? NextResponse.json(
        { ok: result.ended },
        { status: result.ended ? 200 : 502 }
      )
    : NextResponse.redirect(landing, 303);
  clearSessionCookieOnResponse(config, response);
  return response;
}

function signedOutPage(config: AuthConfig): string {
  const page = new URL("/signed-out", config.authAppUrl);
  page.searchParams.set("app", config.appName);
  return page.toString();
}

/**
 * `POST /auth/logout` for a page that calls it with fetch: signs out of this browser,
 * every app included. 409 when the page was opened for another account than the one
 * signed in now; 502, with the cookie kept for another try, when nobody confirmed it.
 * `check` when this app had no session left to end: the caller opens that page, which
 * says whether the browser is still signed in to Barrels.
 */
export async function signOutResponse(
  config: AuthConfig,
  request: NextRequest
): Promise<NextResponse> {
  if (!isSameOrigin(request.headers)) {
    return new NextResponse("Forbidden", { status: 403 });
  }
  const refused = await refuseSignOutOfOther(config, request);
  if (refused) return refused;
  const sessionToken = await readSessionCookie(config);
  if (!sessionToken) {
    return NextResponse.json({ check: signedOutPage(config), ok: true });
  }
  const signOut = await signOutOfBrowser(config, sessionToken);
  if (!signOut.ended) {
    return NextResponse.json({ error: "Not signed out" }, { status: 502 });
  }
  const response = NextResponse.json({ ok: true });
  clearSessionCookieOnResponse(config, response);
  return response;
}

/** The posted `account`, or null for a body that is not a form. */
async function postedAccount(request: Request): Promise<string | null> {
  try {
    const account = (await request.formData()).get("account");
    return typeof account === "string" ? account : null;
  } catch {
    return null;
  }
}

/** Ended (401), refused (403), or a cookie that holds no session (422). */
const NO_LIVE_SESSION = new Set([401, 403, 422]);

/** The person waits for the sign-out, so an API that hangs is not asked for long. */
const WHOSE_TIMEOUT_MS = 4000;

/**
 * Whether this app's session is known to belong to another account. A staff app's own
 * state also answers while it is locked; any other app has no lock and no state.
 */
async function isOfOther(
  config: AuthConfig,
  account: string
): Promise<boolean> {
  const asking = { ...config, authApiTimeoutMs: WHOSE_TIMEOUT_MS };
  const state = await readSessionState(asking).catch(() => null);
  if (state) return state.account !== account;
  const sessionToken = await readSessionCookie(config);
  const owner =
    sessionToken &&
    (await sessionAccountId(asking, sessionToken).catch(() => null));
  return Boolean(owner) && owner !== account;
}

/**
 * What a "Sign out everywhere" press ended, by the account its page was drawn
 * for: `everywhere` only when the API confirmed it; `kept` (nothing) when another
 * account is signed in now; `here` when no session was left, or when the form names
 * no account (a page from before an update). `not-ended` when the API confirmed
 * nothing. In an outage that is so without a smaller sign-out, which the person could
 * take for the one they asked for: they are offered the same again.
 */
async function endAllSessions(
  config: AuthConfig,
  account: string | null
): Promise<"everywhere" | "here" | "kept" | "not-ended"> {
  const sessionToken = await readSessionCookie(config);
  if (!sessionToken) return "here";
  let outage = false;
  try {
    const signedIn = account && (await sessionAccountId(config, sessionToken));
    if (signedIn) {
      if (signedIn !== account) return "kept";
      await logoutAllSessions(config, sessionToken);
      return "everywhere";
    }
  } catch (error) {
    // Not known whose session it is, or not everything ended.
    outage = !(isAuthApiError(error) && NO_LIVE_SESSION.has(error.status));
  }
  // Locked, it still belongs to its person, and is not another one's to end.
  if (account && (await isOfOther(config, account))) return "kept";
  if (outage) return "not-ended";
  // This browser only: never reach another person's other devices.
  const signOut = await signOutOfBrowser(config, sessionToken);
  return signOut.ended ? "here" : "not-ended";
}

/**
 * Nothing was ended. Said by the app itself and not by auth's page, so it is also
 * right while the two run different releases. It names nobody.
 */
const NOBODY_SIGNED_OUT = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Nobody was signed out</title>
</head>
<body>
<main>
<h1>Nobody was signed out</h1>
<p>The page you used was opened for another account than the one that is signed in to this app now, so we ended nothing.</p>
<p>Open the app again and check whose name it shows. If it is not yours, ask that person before you sign them out.</p>
<p><a href="/">Open the app again</a></p>
</main>
</body>
</html>
`;

function nobodySignedOut(): NextResponse {
  return new NextResponse(NOBODY_SIGNED_OUT, {
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Type": "text/html; charset=utf-8",
    },
    status: 409,
  });
}

/**
 * For an app's `POST /auth/logout`: the answer when the form names another account
 * than the one signed in now, open or locked, and null when the sign-out may go on. It
 * goes on too for a form that names nobody and when nobody can say whose session it is.
 */
export async function refuseSignOutOfOther(
  config: AuthConfig,
  request: Request
): Promise<NextResponse | null> {
  const account = await postedAccount(request);
  if (!account) return null;
  return (await isOfOther(config, account)) ? nobodySignedOut() : null;
}

/**
 * `POST /auth/logout-all` (ADR-0017): ends every session of the account in the
 * form's hidden `account` field, clears this app's cookie and lands on auth's
 * signed-out page. The cookie stays when nothing was confirmed. When another account is signed in now, nothing ends, and the
 * answer says so.
 */
export async function signOutOfAllAppsResponse(
  config: AuthConfig,
  request: Request,
  input: {
    /** Auth's signed-out page; `all` only when every session ended. */
    signedOutUrl: (options: { all: boolean }) => string | URL;
  }
): Promise<NextResponse> {
  // Same-site hosts share the cookie: only this host's own pages may do this.
  if (!isSameOrigin(request.headers)) {
    return new NextResponse("This request did not come from this app.", {
      headers: { "Cache-Control": "private, no-store" },
      status: 403,
    });
  }
  const account = await postedAccount(request);
  const ended = await endAllSessions(config, account);
  if (ended === "kept") {
    return nobodySignedOut();
  }
  const landing = new URL(input.signedOutUrl({ all: ended === "everywhere" }));
  if (ended === "not-ended") {
    landing.searchParams.set("done", "not-ended");
    // Auth's page then offers the same sign-out again, and not a smaller one.
    if (account) {
      landing.searchParams.set("account", account);
      landing.searchParams.set("try", "all");
    }
  }
  const response = NextResponse.redirect(landing, 303);
  // Nothing ended: the app still shows who is signed in, and Sign out works there.
  if (ended !== "not-ended") clearSessionCookieOnResponse(config, response);
  return response;
}

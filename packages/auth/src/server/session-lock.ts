import "server-only";

import {
  passkeyOptionsPublicSchema,
  sessionStatePublicSchema,
} from "@barrelsgd/api-client";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import type { AuthConfig, SessionState } from "../types";
import { isAuthApiError } from "../types";
import { startAppSignIn } from "./app-sign-in";
import { authApiFetch, readSessionCookie } from "./auth-api-fetch";
import {
  getRequestOrigin,
  getSafeLocalReturnTo,
  isSameOrigin,
} from "./auth-redirect";

/**
 * The lock of a staff app (ADR-0086): after an hour without activity the session
 * does nothing until the person unlocks it. `sessionLockResponse` is mounted at
 * `POST /auth/lock` for `SignInWatch` (admin kit); `signInOrUnlock` answers sign-in.
 */

const SESSION_LOCKED_CODE = "session_locked";
const NO_STORE = { "Cache-Control": "private, no-store" } as const;

/** The session is locked, not over: keep its cookie, the person can unlock it. */
export function isSessionLocked(error: unknown): boolean {
  return isAuthApiError(error) && error.code === SESSION_LOCKED_CODE;
}

/** The same for an answer of the API that a proxy passes on. The body stays unread. */
export async function isLockedAnswer(response: Response): Promise<boolean> {
  if (response.status !== 401) return false;
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => null);
  return (
    typeof body === "object" &&
    body !== null &&
    "code" in body &&
    body.code === SESSION_LOCKED_CODE
  );
}

/**
 * Whose session this app's cookie holds and whether it is locked. Null when there
 * is none or it has ended. Asking is no activity.
 */
export async function readSessionState(
  config: AuthConfig
): Promise<SessionState | null> {
  const sessionToken = await readSessionCookie(config);
  if (!sessionToken) return null;
  try {
    return await authApiFetch(
      config,
      "/auth/sessions/state",
      sessionStatePublicSchema,
      { body: { session_token: sessionToken }, method: "POST" }
    );
  } catch (error) {
    if (isAuthApiError(error) && error.status < 500) return null;
    throw error;
  }
}

/**
 * Sign-in for a staff app: a locked session that its person can unlock goes to the
 * app's unlock page, everybody else to auth.barrels.gd. When the answer cannot be
 * read, a full sign-in still works.
 */
export async function signInOrUnlock(
  config: AuthConfig,
  request: NextRequest,
  unlockPath: string
): Promise<NextResponse> {
  const state = await readSessionState(config).catch(() => null);
  if (state?.status !== "locked" || !(state.password || state.passkey)) {
    return startAppSignIn(config, request);
  }
  const target = new URL(unlockPath, getRequestOrigin(request.headers));
  const returnTo = getSafeLocalReturnTo(
    request.nextUrl.searchParams.get("returnTo")
  );
  if (returnTo) target.searchParams.set("returnTo", returnTo);
  return NextResponse.redirect(target, { headers: NO_STORE });
}

/**
 * What an app's unlock page shows, or where it sends the person instead: to `returnTo`
 * when nothing is locked, to sign-in when there is nothing to unlock with.
 */
export async function loadUnlockPage(
  config: AuthConfig,
  returnTo: string
): Promise<
  | { redirectTo: string }
  | {
      form: Pick<SessionState, "account" | "name"> & {
        passkey: boolean;
        password: boolean;
        returnTo: string;
      };
    }
> {
  const state = await readSessionState(config);
  if (state?.status === "open") return { redirectTo: returnTo };
  const passkey = state?.passkey ?? false;
  const password = state?.password ?? false;
  if (!(state && (passkey || password))) {
    return { redirectTo: `/auth/start?${new URLSearchParams({ returnTo })}` };
  }
  const { account, name } = state;
  return { form: { account, name, passkey, password, returnTo } };
}

const ACTIONS = {
  options: "/auth/sessions/unlock/options",
  state: "/auth/sessions/state",
  unlock: "/auth/sessions/unlock",
} as const;

function answer(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { headers: NO_STORE, status });
}

/** The posted fields the API knows; the session secret comes from the cookie only. */
function fieldsFor(action: keyof typeof ACTIONS, posted: object) {
  const { account, active, ceremony_token, credential, password } =
    posted as Record<string, unknown>;
  if (action === "state") return { account, active };
  if (action === "options") return { account };
  return { account, ceremony_token, credential, password };
}

export async function sessionLockResponse(
  config: AuthConfig,
  request: NextRequest
): Promise<NextResponse> {
  // Same-site hosts share the cookie rules: only this app's own pages may ask.
  if (!isSameOrigin(request.headers)) {
    return answer({ detail: "Request origin not allowed." }, 403);
  }
  const posted: unknown = await request.json().catch(() => null);
  const action =
    typeof posted === "object" && posted !== null && "action" in posted
      ? posted.action
      : null;
  if (action !== "state" && action !== "options" && action !== "unlock") {
    return answer({ detail: "Unknown request." }, 400);
  }
  const sessionToken = await readSessionCookie(config);
  if (!sessionToken) return answer({ detail: "Sign in again." }, 401);
  try {
    const body = {
      ...fieldsFor(action, posted as object),
      session_token: sessionToken,
    };
    return answer(
      action === "options"
        ? await authApiFetch(
            config,
            ACTIONS.options,
            passkeyOptionsPublicSchema,
            { body, method: "POST" }
          )
        : await authApiFetch(
            config,
            ACTIONS[action],
            sessionStatePublicSchema,
            { body, method: "POST" }
          )
    );
  } catch (error) {
    if (isAuthApiError(error) && error.status < 500) {
      return answer({ code: error.code, detail: error.detail }, error.status);
    }
    return answer({ detail: "Unable to reach the auth service." }, 503);
  }
}

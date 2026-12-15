import type { Route } from "next";
import "server-only";

import { appHandoffCodeSchema, appPublicSchema } from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "./auth-config";
import { isAuthApiError } from "./session";

/** Single sign-on into another app (ADR-0017). */
export type HandoffResult =
  | { kind: "redirect"; url: Route }
  /** `request`: a staff app, where joining asks an administrator. */
  | { kind: "join"; label: string; request: boolean }
  | { kind: "pending"; label: string }
  | { kind: "denied"; label: string; detail: string }
  | { kind: "mfa-enrol" }
  | { kind: "mfa-sign-in" }
  /** A staff tool or the scanner wants a sign-in from the last few minutes (ADR-0086 f). */
  | { kind: "reauth" }
  /** The API refused: the account has not agreed to the current Terms (#3661). */
  | { kind: "agree" }
  | { kind: "sign-in" }
  | { kind: "unavailable" };

const APP_KEY = /^[a-z][a-z0-9-]{1,30}$/u;
const STATE = /^[A-Za-z0-9_-]{16,200}$/u;

/** PKCE S256 challenge: base64url of a SHA-256 digest, 43 characters (ADR-0086). */
const CODE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/u;
const MAX_REDIRECT_URI = 500;

export interface HandoffRequest {
  app: string;
  /** Public clients (phone apps): PKCE challenge and the app's return address. */
  codeChallenge?: string;
  /**
   * `prompt=login` (ADR-0086): never hand a code over on the live account
   * session; the person signs in again first. Sent by an app after its sign-out.
   */
  promptLogin?: boolean;
  redirectUri?: string;
  state: string;
}

export interface PkceParams {
  codeChallenge: string | null;
  /** Only `S256` is accepted; anything else makes the request invalid. */
  codeChallengeMethod: string | null;
  /** Only `login` has a meaning; anything else is ignored. */
  prompt?: string | null;
  redirectUri: string | null;
}

/**
 * A request is a confidential client's (app, state) or a public client's with all
 * of challenge, method `S256` and return address. A partial or `plain` set is
 * refused here; whether the address is registered is FastAPI's call, and the
 * redirect always goes to the address it returns, never to this one.
 */
export function parseHandoffRequest(
  app: string | null,
  state: string | null,
  pkce?: PkceParams
): HandoffRequest | null {
  if (!(app && state && APP_KEY.test(app) && STATE.test(state))) return null;
  const promptLogin = pkce?.prompt === "login" ? { promptLogin: true } : {};
  const given = pkce
    ? [pkce.codeChallenge, pkce.codeChallengeMethod, pkce.redirectUri].filter(
        Boolean
      ).length
    : 0;
  if (!pkce || given === 0) return { app, state, ...promptLogin };
  if (
    given !== 3 ||
    !pkce.codeChallenge ||
    !CODE_CHALLENGE.test(pkce.codeChallenge) ||
    pkce.codeChallengeMethod !== "S256" ||
    !pkce.redirectUri ||
    pkce.redirectUri.length > MAX_REDIRECT_URI
  ) {
    return null;
  }
  return {
    app,
    state,
    codeChallenge: pkce.codeChallenge,
    redirectUri: pkce.redirectUri,
    ...promptLogin,
  };
}

/** The same request without `prompt=login`: where a fresh sign-in returns to. */
export function withoutPrompt(request: HandoffRequest): HandoffRequest {
  const { promptLogin: _promptLogin, ...rest } = request;
  return rest;
}

export function continuePath({
  app,
  state,
  codeChallenge,
  redirectUri,
  promptLogin,
}: HandoffRequest): Route {
  const query = new URLSearchParams({ app, state });
  if (promptLogin) query.set("prompt", "login");
  if (codeChallenge && redirectUri) {
    query.set("code_challenge", codeChallenge);
    query.set("code_challenge_method", "S256");
    query.set("redirect_uri", redirectUri);
  }
  return `/continue?${query}`;
}

/** The PKCE parameters of a query, for `parseHandoffRequest`. */
export function pkceFromQuery(
  read: (name: string) => string | null
): PkceParams {
  return {
    codeChallenge: read("code_challenge"),
    codeChallengeMethod: read("code_challenge_method"),
    redirectUri: read("redirect_uri"),
    prompt: read("prompt"),
  };
}

const CONTINUE_PREFIX = "/continue?";

/**
 * The handoff a sign-in will return to, read from a validated local `returnTo`
 * (`/continue?app=…&state=…`). Null for any other address.
 */
export function handoffRequestFromReturnTo(
  returnTo: string | null
): HandoffRequest | null {
  if (!returnTo?.startsWith(CONTINUE_PREFIX)) return null;
  const query = new URLSearchParams(returnTo.slice(CONTINUE_PREFIX.length));
  return parseHandoffRequest(
    query.get("app"),
    query.get("state"),
    pkceFromQuery((name) => query.get(name))
  );
}

/** FastAPI's reply once a staff-app access request is waiting. */
const STAFF_REQUEST_PENDING = "Your request is waiting for an administrator";

/** How long the sign-in page waits for an app's name before going without it. */
export const APP_LABEL_TIMEOUT_MS = 1500;

/**
 * The registry's name for an app ("Barrels Bookings"); null when it can't be
 * read, or not within `timeoutMs` when one is given. Nothing is reported: the
 * caller falls back to wording that names no app.
 *
 * The timeout goes in through the config (`authApiTimeoutMs`): the shared fetch
 * wrapper sets its own abort signal and ignores one passed by a caller.
 */
export async function fetchAppLabel(
  app: string,
  timeoutMs?: number
): Promise<string | null> {
  const config = getAuthConfig();
  try {
    const result = await authApiFetch(
      timeoutMs ? { ...config, authApiTimeoutMs: timeoutMs } : config,
      `/auth/apps/${app}`,
      appPublicSchema
    );
    return result.label;
  } catch {
    return null;
  }
}

async function appLabel(app: string): Promise<string> {
  return (await fetchAppLabel(app)) ?? "this app";
}

export async function startHandoff(
  request: HandoffRequest,
  sessionToken: string,
  join = false
): Promise<HandoffResult> {
  try {
    const { code, callback_url } = await authApiFetch(
      getAuthConfig(),
      `/auth/apps/${request.app}/handoff`,
      appHandoffCodeSchema,
      {
        body: {
          session_token: sessionToken,
          state: request.state,
          join,
          ...(request.codeChallenge && request.redirectUri
            ? {
                code_challenge: request.codeChallenge,
                code_challenge_method: "S256",
                redirect_uri: request.redirectUri,
              }
            : {}),
        },
        method: "POST",
      }
    );
    const url = new URL(callback_url);
    url.searchParams.set("code", code);
    url.searchParams.set("state", request.state);
    return { kind: "redirect", url: url.toString() as Route };
  } catch (error) {
    return await handoffFailure(error, request.app);
  }
}

/** True when a 403 means a two-step sign-in is needed (see `handoffFailure`). */
function needsMfaSignIn(error: { code?: string; detail: string }): boolean {
  return (
    error.detail.startsWith("Sign in again with your authenticator") ||
    // A passkey holder with no authenticator app (a code sign-in has no stamp).
    (error.code === "authenticator_required" &&
      error.detail.startsWith("Sign in on auth.barrels.gd with your"))
  );
}

async function forbiddenResult(
  error: { code?: string; detail: string },
  app: string
): Promise<HandoffResult> {
  if (error.code === "fresh_login_required") return { kind: "reauth" };
  if (error.code === "terms_acceptance_required") return { kind: "agree" };
  if (error.detail.startsWith("Set up two-step verification"))
    return { kind: "mfa-enrol" };
  if (needsMfaSignIn(error)) return { kind: "mfa-sign-in" };
  if (error.detail.startsWith(STAFF_REQUEST_PENDING)) {
    return { kind: "pending", label: await appLabel(app) };
  }
  return { kind: "denied", label: await appLabel(app), detail: error.detail };
}

async function handoffFailure(
  error: unknown,
  app: string
): Promise<HandoffResult> {
  if (!isAuthApiError(error)) throw error;
  switch (error.status) {
    case 401:
      return { kind: "sign-in" };
    case 403:
      return await forbiddenResult(error, app);
    case 400: // A public client's unregistered return address or challenge.
    case 404:
      return { kind: "unavailable" };
    case 409:
      return {
        kind: "join",
        label: await appLabel(app),
        request: error.detail.startsWith("Request access"),
      };
    default:
      throw error;
  }
}

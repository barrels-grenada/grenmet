/**
 * Builds the Playwright storage-state object for a signed-in browser. Pure
 * functions with no imports, so node can test them.
 */

export interface StateCookie {
  domain: string;
  expires: number;
  httpOnly: boolean;
  name: string;
  path: string;
  sameSite: "Lax" | "Strict" | "None";
  secure: boolean;
  value: string;
}

export interface StateOrigin {
  localStorage: { name: string; value: string }[];
  origin: string;
}

export interface StorageStateFile {
  cookies: StateCookie[];
  origins: StateOrigin[];
}

export interface SessionCookieInput {
  /** The app's session cookie name, e.g. "auth_session" (AUTH_SESSION_COOKIE_NAME). */
  cookieName: string;
  /** `session_expires_at` from the same response (ISO 8601). */
  expiresAt: string;
  /** The app's origin, e.g. "http://localhost:3000". The cookie is host-only (ADR-0017). */
  origin: string;
  /** Extra local storage to start with, e.g. the declined-privacy-prompt choice. */
  origins?: StateOrigin[];
  /** `session_token` from POST /auth/sessions. */
  sessionToken: string;
}

/** The signed-in state: the host-only, HttpOnly session cookie the app would set. */
export function sessionStorageState(
  input: SessionCookieInput
): StorageStateFile {
  const url = new URL(input.origin);
  const expires = Math.floor(new Date(input.expiresAt).getTime() / 1000);
  if (!Number.isFinite(expires)) {
    throw new Error("The session expiry is not a date.");
  }
  const cookie: StateCookie = {
    name: input.cookieName,
    value: input.sessionToken,
    domain: url.hostname,
    path: "/",
    expires,
    httpOnly: true,
    secure: url.protocol === "https:",
    sameSite: "Lax",
  };
  return {
    // Both names: a development server reads the bare one, a production build
    // the `__Host-` one (packages/auth). Browsers treat localhost as secure.
    cookies: [
      cookie,
      { ...cookie, name: `__Host-${input.cookieName}`, secure: true },
    ],
    origins: input.origins ?? [],
  };
}

/**
 * The local storage that records "privacy prompt declined" (the local key of
 * packages/ui/src/lib/consent.ts), so the prompt never sits over a control a
 * journey uses. The prompt has its own tests (#2703).
 */
export function declinedConsent(
  origin: string,
  nowMs = Date.now()
): StateOrigin {
  return {
    origin,
    localStorage: [
      {
        name: "barrels-analytics-consent-v1",
        value: JSON.stringify({
          value: "declined",
          expires: nowMs + 24 * 60 * 60 * 1000,
        }),
      },
    ],
  };
}

// The Janitor calls: sign-in by emailed code and the resumed session. Every
// answer must match the generated schema before a screen shows it.
//
// The cleaner's shift list (`GET /janitorial/me/shift-assignments`) is not in the
// API yet; it arrives with issue #2892, and Today calls nothing until then.

import {
  authAppEmailCodeStart,
  authAppEmailCodeVerify,
} from "@barrelsgd/api-client";
import { failed, type Outcome } from "@/lib/problems";
import { type JanitorSession, type Person, parseLogin } from "@/lib/session";

/** The app's name in the sign-in routes (`/auth/apps/{app}/...`). */
export const JANITOR_APP = "janitor";

const REQUEST_TIMEOUT_MS = 15_000;

function signal(): AbortSignal {
  return AbortSignal.timeout(REQUEST_TIMEOUT_MS);
}

/** Asks for a 6-digit code by email. The reply is the same for every address. */
export async function requestEmailCode(
  session: JanitorSession,
  email: string
): Promise<Outcome<true>> {
  session.prepare();
  try {
    await authAppEmailCodeStart({
      path: { app: JANITOR_APP },
      body: { email },
      signal: signal(),
    });
    return { ok: true, value: true };
  } catch (error) {
    return failed(error, "janitor-sign-in");
  }
}

/**
 * Checks the emailed code and, when it passes, stores the session on `session`.
 * An account with an authenticator also needs `totpCode` (a one-time or recovery
 * code); an account without one signs in with the email code alone.
 */
export async function verifyEmailCode(
  session: JanitorSession,
  email: string,
  code: string,
  totpCode?: string
): Promise<Outcome<Person>> {
  session.prepare();
  try {
    const { data } = await authAppEmailCodeVerify({
      path: { app: JANITOR_APP },
      body: totpCode ? { email, code, totp_code: totpCode } : { email, code },
      signal: signal(),
    });
    session.adopt(parseLogin(data));
    return signedInPerson(session);
  } catch (error) {
    return failed(error, "janitor-sign-in");
  }
}

/** After a reload: renews the stored session and says who is signed in. */
export async function resumeSession(
  session: JanitorSession
): Promise<Outcome<Person>> {
  try {
    await session.ensureFresh();
    return signedInPerson(session);
  } catch (error) {
    return failed(error, "janitor-resume");
  }
}

function signedInPerson(session: JanitorSession): Outcome<Person> {
  const person = session.person();
  return person
    ? { ok: true, value: person }
    : { ok: false, problem: { kind: "session-ended" } };
}

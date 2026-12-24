/*
 * A call that only fills a part of a screen (a notice list, a warning) and must
 * never sign the person out.
 *
 * An app session's `call` ends the session on a second 401. That is right for
 * the app's own work, but a route that refuses app tokens answers 401 however
 * fresh the token is, so one such section signed people out when they opened Me.
 * Here the session's own refresh decides: a refused refresh still ends it, and a
 * 401 that stays after a good refresh is only this call's error.
 */

/** What a side call needs of an app's session class. */
export interface SideCallSession {
  /** The headers of the access token in use, or none. */
  authorisation: () => Record<string, string>;
  /** Renews the access token when it is near its end. */
  ensureFresh: () => Promise<void>;
  person: () => { readonly id: string } | null;
  /** Renews the session unless a newer token than `stale` is in place; ends it when refused. */
  refresh: (stale: string | null) => Promise<void>;
}

const BEARER = "Bearer ";

function accessToken(session: SideCallSession): string | null {
  const header = session.authorisation().Authorization;
  return header?.startsWith(BEARER) ? header.slice(BEARER.length) : null;
}

function isUnauthorised(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    error.status === 401
  );
}

/**
 * Runs one side call. On a 401 it renews the session once and tries again; a
 * second 401 is thrown as it came and the session stays. The second try never
 * runs for someone else who signed in meanwhile.
 */
export async function sideCall<T>(
  session: SideCallSession,
  run: () => Promise<T>
): Promise<T> {
  await session.ensureFresh();
  const caller = session.person()?.id ?? null;
  const used = accessToken(session);
  try {
    return await run();
  } catch (error) {
    if (!isUnauthorised(error)) {
      throw error;
    }
    await session.refresh(used);
    if (caller === null || session.person()?.id !== caller) {
      throw error;
    }
    return await run();
  }
}

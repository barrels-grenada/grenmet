import "server-only";

import { createHash } from "node:crypto";
import { readSessionCookie } from "./session";

/** The name of the hidden field that a sign-out form carries the mark in. */
export const SESSION_MARK_FIELD = "session";

/** Stands for one session. The session's own secret can't be read back from it. */
export function markOfSession(sessionToken: string): string {
  return createHash("sha256").update(`sign-out:${sessionToken}`).digest("hex");
}

/**
 * The mark of the session that is in this browser now; empty when there is none. A
 * sign-out form carries it, so that a form without a name also counts only for the
 * session it was drawn for.
 */
export async function sessionMark(): Promise<string> {
  const sessionToken = await readSessionCookie();
  return sessionToken ? markOfSession(sessionToken) : "";
}

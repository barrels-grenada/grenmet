import "server-only";

import {
  getAuthApiBaseUrl,
  getAuthApiPrefix,
  getSessionCookieName,
} from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";
import { readSessionCookie } from "@/lib/server-session";

/** The figures of a register page, or the sentence that it shows instead. */
export type RegisterRead<T> =
  | { data: T; ok: true }
  | { message: string; ok: false };

/**
 * Reads figures of the observation register from FastAPI with the signed-in session cookie.
 * What goes wrong comes back as a sentence for the page and is not thrown: Next hides the
 * text of an error from a server component, so the reader never saw why. A 403 can be a
 * missing key or a fresh-login or two-step requirement, so it gets one sentence.
 */
export async function readRegister<T>(
  path: string,
  {
    parse,
    query,
    refusals,
    what,
  }: {
    parse: (body: unknown) => T;
    query: Record<string, string>;
    /** Sentences for answers that only this read can give, by their status. */
    refusals?: Record<number, string>;
    /** As in "Your account cannot view the missing hours." */
    what: string;
  }
): Promise<RegisterRead<T>> {
  const secret = await readSessionCookie();
  if (!secret) return { message: `Sign in to view ${what}.`, ok: false };
  const sentences: Record<number, string> = {
    401: `Sign in again to view ${what}.`,
    403: `Your account cannot view ${what}.`,
    ...refusals,
  };
  try {
    const response = await fetch(
      new URL(
        `${getAuthApiPrefix()}${path}?${new URLSearchParams(query)}`,
        getAuthApiBaseUrl()
      ),
      {
        headers: {
          Cookie: `${getSessionCookieName()}=${encodeURIComponent(secret)}`,
        },
        cache: "no-store",
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      }
    );
    const message = sentences[response.status];
    if (message) return { message, ok: false };
    if (!response.ok) throw new Error(`${path} answered ${response.status}`);
    return { data: parse(await response.json()), ok: true };
  } catch (error) {
    reportError(error, "register-read");
    return {
      message: "These figures are unavailable right now. Try again later.",
      ok: false,
    };
  }
}

import "server-only";

import type { Route } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { PageRefusal } from "@/lib/page-account";
import {
  NOT_CHECKED,
  NOT_SIGNED_IN,
  pageAccountRefusal,
} from "@/lib/page-account";
import { reportError } from "@/lib/report-error";
import type { HrSession } from "@/lib/session";
import { getSession, requireSession } from "@/lib/session";

/** Next's own header on an action that its client code sends. */
const ACTION_HEADER = "next-action";

async function isAction(): Promise<boolean> {
  return (await headers()).has(ACTION_HEADER);
}

/** The page that says a form was not sent by the person signed in now. */
export function notDonePath(back: string): Route {
  return `/auth/not-done?${new URLSearchParams({ back })}` as Route;
}

/**
 * The session for a change, and why the change may not go on: the form names the
 * account of its page (`AccountForm`), and nothing is done for anybody else. Every
 * server action that a form sends starts here.
 *
 * A plain post (scripts off) is answered with a whole new page, drawn for the
 * person signed in now. A refusal then goes to `/auth/not-done`, which has no forms and
 * links back to `returnTo`.
 *
 * A page that was locked, or whose sign-in ended, as the form was sent is answered with a
 * refusal too: a visit of the sign-in page would lose what was typed. The form then has
 * the page look at the sign-in (`AccountForm`). So is one that was sent while the server
 * did not answer: the error page would lose it too.
 */
export async function requirePageSession(
  returnTo: string,
  data: FormData
): Promise<
  | { refusal: null; session: HrSession }
  | { refusal: PageRefusal; session: HrSession | null }
> {
  let session: HrSession | null;
  try {
    session = await getSession();
  } catch (error) {
    if (!(await isAction())) throw error;
    reportError(error, "hr-page-session");
    return { refusal: NOT_CHECKED, session: null };
  }
  if (!session) {
    return (await isAction())
      ? { refusal: NOT_SIGNED_IN, session }
      : { refusal: null, session: await requireSession(returnTo) };
  }
  const refusal = pageAccountRefusal(data, session);
  if (refusal === null) return { refusal, session };
  if (!(await isAction())) redirect(notDonePath(returnTo));
  return { refusal, session };
}

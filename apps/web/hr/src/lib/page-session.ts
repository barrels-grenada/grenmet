import "server-only";

import type { Route } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { pageAccountRefusal } from "@/lib/page-account";
import type { HrSession } from "@/lib/session";
import { requireSession } from "@/lib/session";

/** Next's own header on an action that its client code sends. */
const ACTION_HEADER = "next-action";

/**
 * The session for a change, and why the change may not go on: the form names the
 * account of its page (`AccountForm`), and nothing is done for anybody else. Every
 * server action that changes something starts here.
 *
 * A plain post (scripts off) is answered with a whole new page, drawn for the
 * person signed in now. A refusal then goes to `/auth/not-done`, which has no forms and
 * links back to `returnTo`.
 */
export async function requirePageSession(
  returnTo: string,
  data: FormData
): Promise<{ refusal: string | null; session: HrSession }> {
  const session = await requireSession(returnTo);
  const refusal = pageAccountRefusal(data, session);
  if (refusal && !(await headers()).has(ACTION_HEADER)) {
    redirect(
      `/auth/not-done?${new URLSearchParams({ back: returnTo })}` as Route
    );
  }
  return { refusal, session };
}

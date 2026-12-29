"use server";

import { isAuthApiError } from "@barrelsgd/auth";
import type { Route } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  authPageUrl,
  createPasskeyStepUpRequest,
  PASSKEY_REQUEST_COOKIE,
  PASSKEY_REQUEST_SECONDS,
  redeemPasskeyStepUp,
} from "@/lib/hr-passkey-step-up";
import type { PasskeyStepUpOutcome } from "@/lib/hr-passkey-step-up-shared";
import { isOrganisationSlug, isStepUpSection } from "@/lib/hr-step-up";
import { notDonePath, requirePageSession } from "@/lib/page-session";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";

const FORBIDDEN = 403;
const NOT_FOUND = 404;
const SERVER_ERROR = 500;

/**
 * Starts a passkey step-up from a payroll screen: asks the API for a request, keeps
 * its id in a cookie only the server reads, and sends the person to the auth page
 * with the id in the #fragment (never sent to a server). The return address is
 * built from a checked slug and a fixed section; a refusal comes back as
 * `?step_up=passkey-unavailable`, and a form of another person goes to
 * `/auth/not-done`. The read is never repeated here.
 */
export async function startPasskeyStepUpAction(
  orgSlug: string,
  section: string,
  data: FormData
): Promise<void> {
  if (!(isOrganisationSlug(orgSlug) && isStepUpSection(section))) {
    redirect("/");
  }
  const back = `/${orgSlug}/payroll/${section}`;
  const { refusal, session } = await requirePageSession(back, data);
  if (refusal) {
    redirect(notDonePath(back));
  }
  let target: string | null = null;
  let problem = "failed";
  try {
    const created = await createPasskeyStepUpRequest(session.accessToken);
    target = authPageUrl(created.auth_url, created.request_id);
    if (target) {
      (await cookies()).set(PASSKEY_REQUEST_COOKIE, created.request_id, {
        httpOnly: true,
        maxAge: PASSKEY_REQUEST_SECONDS,
        path: "/",
        sameSite: "lax",
        secure: true,
      });
    }
  } catch (error) {
    if (!isAuthApiError(error)) {
      throw error;
    }
    if (error.status === FORBIDDEN || error.status === NOT_FOUND) {
      problem = "passkey-unavailable";
    } else if (error.status >= SERVER_ERROR) {
      reportError(error, "hr-passkey-step-up");
    }
  }
  redirect((target ?? `${back}?step_up=${problem}`) as Route);
}

/**
 * Redeems the request this browser sent to the auth page; verified, or why not. No
 * form sends it, so it names no account: the API takes a request only from the
 * person who started it.
 */
export async function redeemPasskeyStepUpAction(): Promise<PasskeyStepUpOutcome> {
  const session = await requireSession("/");
  const store = await cookies();
  const requestId = store.get(PASSKEY_REQUEST_COOKIE)?.value;
  if (!requestId) {
    return "idle";
  }
  // Single use: the cookie goes whatever the answer. Same attributes as set, because
  // a `__Host-` cookie is ignored without Secure and path /.
  store.delete({ name: PASSKEY_REQUEST_COOKIE, path: "/", secure: true });
  try {
    await redeemPasskeyStepUp(session.accessToken, requestId);
    return "verified";
  } catch (error) {
    if (!isAuthApiError(error)) {
      throw error;
    }
    if (error.status >= SERVER_ERROR) {
      reportError(error, "hr-passkey-step-up");
    }
    return "failed";
  }
}

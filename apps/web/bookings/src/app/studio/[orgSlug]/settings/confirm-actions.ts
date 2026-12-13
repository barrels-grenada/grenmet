"use server";

import { ResponseError } from "@barrelsgd/api-client";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";
import {
  confirmIdentity,
  getConfirmNeeds,
  sendConfirmCode,
} from "@/lib/studio-api";
import { detailText } from "@/lib/studio-errors";

// "Confirm it's you" before a payment setting changes (#3618): the same proof the
// account app asks for before deleting an account, stamped on this app's own session.

export type ConfirmNeeds =
  | { ok: true; hasPassword: boolean; twoStep: boolean }
  | { ok: false; message: string };
export type ConfirmResult = { ok: true } | { ok: false; message: string };

const SIGN_IN_AGAIN = "Your session has ended. Sign in again, then save.";
const CONFIRM_FAILED = "We could not check that. Try again in a moment.";
const TOO_MANY = "Too many attempts. Wait a few minutes and try again.";

/** The sentence for a refused proof: the API's own wording for a wrong one. */
function refusal(caught: unknown): { ok: false; message: string } {
  if (!ResponseError.is(caught)) {
    reportError(caught, "studio-confirm");
    return { ok: false, message: CONFIRM_FAILED };
  }
  if (caught.status === 401) {
    return { ok: false, message: SIGN_IN_AGAIN };
  }
  if (caught.status === 429) {
    return { ok: false, message: detailText(caught.data) || TOO_MANY };
  }
  const detail = detailText(caught.data);
  if (caught.status === 400 && detail) {
    return { ok: false, message: detail };
  }
  reportError(caught, "studio-confirm");
  return { ok: false, message: CONFIRM_FAILED };
}

/** What the proof asks for, so the form shows a password, a code, or both. */
export async function confirmNeedsAction(): Promise<ConfirmNeeds> {
  const session = await getSession();
  if (!session) {
    return { ok: false, message: SIGN_IN_AGAIN };
  }
  try {
    return { ok: true, ...(await getConfirmNeeds(session.accessToken)) };
  } catch (caught) {
    return refusal(caught);
  }
}

/** Email the 6-digit code an account with no password confirms with. */
export async function sendConfirmCodeAction(): Promise<ConfirmResult> {
  const session = await getSession();
  if (!session) {
    return { ok: false, message: SIGN_IN_AGAIN };
  }
  try {
    await sendConfirmCode(session.accessToken);
    return { ok: true };
  } catch (caught) {
    return refusal(caught);
  }
}

/** The password is sent as typed: trimming would break one with edge spaces. */
function rawField(formData: FormData, name: string): string | undefined {
  const value = formData.get(name);
  return typeof value === "string" && value ? value : undefined;
}

function field(formData: FormData, name: string): string | undefined {
  const value = formData.get(name);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * Check the proof. The API stamps this session for its own window
 * (`AUTH_STEP_UP_MAX_AGE_MINUTES`) and answers when it ends as `expires_at`;
 * nothing here assumes a length.
 */
export async function confirmItsYouAction(
  formData: FormData
): Promise<ConfirmResult> {
  const session = await getSession();
  if (!session) {
    return { ok: false, message: SIGN_IN_AGAIN };
  }
  try {
    await confirmIdentity(session.accessToken, {
      ...(rawField(formData, "password") && {
        password: rawField(formData, "password"),
      }),
      ...(field(formData, "email_code") && {
        email_code: field(formData, "email_code"),
      }),
      ...(field(formData, "code") && { code: field(formData, "code") }),
    });
    return { ok: true };
  } catch (caught) {
    return refusal(caught);
  }
}

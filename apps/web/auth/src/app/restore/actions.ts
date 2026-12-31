"use server";

import {
  authCheckClosedAccount,
  authRestoreClosedAccount,
  authSendClosedAccountCode,
  authWipeClosedAccount,
  closedAccountPublicSchema,
  messageSchema,
} from "@barrelsgd/api-client";
import { requestApiClient } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import {
  forgetProof,
  readProof,
  rememberProof,
} from "@/lib/closed-account-cookie";
import { EMAIL_CODE_RESEND_SECONDS } from "@/lib/email-code";
import { reportError } from "@/lib/report-error";
import { isAuthApiError } from "@/lib/session";
import type { RestoreState } from "./restore-state";
import {
  CONFIRM_FIELD,
  DELETE_CONFIRMATION,
  INTENT_FIELD,
  NOT_ME_FIELD,
  noAnswer,
  RESTORE_START,
} from "./restore-state";

const UNAVAILABLE =
  "Restoring an account is not available right now. Try again in a moment.";
const TOO_MANY = "Too many attempts. Wait a few minutes and try again.";
const PROOF_ENDED =
  "For your safety this page works for ten minutes. Ask for a new code to go on.";
const NOT_RESTORABLE =
  "This account can no longer be restored: it was brought back already, or its final date has passed.";
/** The API's code for "the emailed code is right, now the authenticator". */
const SECOND_STEP_CODE = "second_step_required";

function read(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

/** The sentence for a refusal every step can get, or null for one of its own. */
function commonRefusal(error: unknown): string | null {
  if (!isAuthApiError(error) || error.status >= 500 || error.status === 404) {
    reportError(error, "auth-restore");
    return UNAVAILABLE;
  }
  return error.status === 429 ? TOO_MANY : null;
}

async function send(
  previous: RestoreState,
  email: string
): Promise<RestoreState> {
  if (!email) {
    return { ...RESTORE_START, error: "Enter your email address." };
  }
  try {
    await authSendClosedAccountCode({
      body: { email },
      client: await requestApiClient(getAuthConfig()),
      validator: { response: messageSchema },
    });
  } catch (error) {
    return {
      email,
      error: commonRefusal(error) ?? "Check the email address and try again.",
      step: previous.step === "code" ? "code" : "email",
    };
  }
  return {
    email,
    error: null,
    resendAfterSeconds: EMAIL_CODE_RESEND_SECONDS,
    step: "code",
  };
}

async function check(
  previous: RestoreState,
  formData: FormData
): Promise<RestoreState> {
  const { email } = previous;
  const code = read(formData, "code") || previous.code || "";
  const secondCode = read(formData, "totp_code");
  if (!email) return RESTORE_START;
  if (!code) return { email, error: "Enter the code.", step: "code" };
  try {
    const { data: checked } = await authCheckClosedAccount({
      body: { code, email, totp_code: secondCode || null },
      client: await requestApiClient(getAuthConfig()),
      validator: { response: closedAccountPublicSchema },
    });
    const closing = { email, restorableUntil: checked.restorable_until };
    await rememberProof(closing, checked.proof);
    return {
      ...closing,
      error: null,
      step: "choose",
    };
  } catch (error) {
    if (isAuthApiError(error) && error.code === SECOND_STEP_CODE) {
      return { code, email, error: null, step: "second" };
    }
    const common = commonRefusal(error);
    if (common) return { ...previous, error: common };
    if (isAuthApiError(error) && error.status === 409) {
      return { email, error: NOT_RESTORABLE, step: "email" };
    }
    const refused = (previous.refused ?? 0) + 1;
    if (previous.step === "second") {
      return {
        code,
        email,
        error:
          "That did not work. Try the current code from your authenticator app. If we emailed you more than 10 minutes ago, ask for a new email first.",
        refused,
        step: "second",
      };
    }
    return {
      email,
      error: "That code is wrong or has expired. Check it, or send a new one.",
      refused,
      step: "code",
    };
  }
}

/** Spend the proof on one of the two ends. A refusal says what is still true. */
async function finish(
  previous: RestoreState,
  end: "restore" | "wipe",
  closedBySomeoneElse = false
): Promise<RestoreState> {
  const { email, restorableUntil } = previous;
  const proof = restorableUntil
    ? await readProof({ email, restorableUntil })
    : null;
  if (!proof) return { email, error: PROOF_ENDED, step: "email" };
  try {
    const request = {
      client: await requestApiClient(getAuthConfig()),
      validator: { response: messageSchema },
    };
    if (end === "restore") {
      await authRestoreClosedAccount({
        ...request,
        body: { closed_by_someone_else: closedBySomeoneElse, proof },
      });
    } else {
      await authWipeClosedAccount({ ...request, body: { proof } });
    }
  } catch (error) {
    if (
      isAuthApiError(error) &&
      (error.status === 400 || error.status === 409)
    ) {
      await forgetProof();
      return {
        email,
        error: error.status === 400 ? PROOF_ENDED : NOT_RESTORABLE,
        step: "email",
      };
    }
    // 403: the person is employed; the sentence is written for them.
    if (isAuthApiError(error) && error.status === 403) {
      return { ...previous, error: error.detail };
    }
    const common = commonRefusal(error) ?? UNAVAILABLE;
    // An outage or a lost answer: it may have been done all the same.
    const known = isAuthApiError(error) && error.status < 500;
    return { ...previous, error: known ? common : noAnswer(end) };
  }
  await forgetProof();
  return { email, error: null, step: end === "restore" ? "restored" : "wiped" };
}

/**
 * Bring a closed account back, or have it deleted now (#5140). It proves who asks as
 * an ordinary sign-in does, and signs nobody in.
 */
export async function restoreAction(
  previous: RestoreState,
  formData: FormData
): Promise<RestoreState> {
  switch (read(formData, INTENT_FIELD)) {
    case "check":
      return await check(previous, formData);
    case "restore":
      return await finish(
        previous,
        "restore",
        read(formData, NOT_ME_FIELD) === "on"
      );
    case "wipe":
      if (read(formData, CONFIRM_FIELD) !== DELETE_CONFIRMATION) {
        return {
          ...previous,
          error: `Type ${DELETE_CONFIRMATION} to delete the account now.`,
        };
      }
      return await finish(previous, "wipe");
    default:
      return await send(
        previous,
        (read(formData, "email") || previous.email).toLowerCase()
      );
  }
}

import { NotSentError } from "@barrelsgd/ui/lib/not-sent";
import type { TwoStepProblem } from "@barrelsgd/ui/lib/two-step-refusal";
import { twoStepProblemIn } from "@barrelsgd/ui/lib/two-step-refusal";
import { hrApiErrorMessage } from "../hr/api-error";

export interface SuperuserActionFailure {
  message: string;
  /** True when the superuser must enrol an authenticator first. */
  mfaRequired: boolean;
  /** True for failures we did not expect; the caller reports these. */
  unexpected: boolean;
}

const MFA_CODE = "superuser_mfa_required";
const TRAILING_DOT = /\.$/u;

function statusOf(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    return typeof error.status === "number" ? error.status : undefined;
  }
  return undefined;
}

function expected(
  message: string,
  mfaRequired = false
): SuperuserActionFailure {
  return { mfaRequired, message, unexpected: false };
}

const STEP_UP_CODE = "step_up_required";

/** Shown when reactivating needs the admin console's fresh two-step check (#3453). */
export const REACTIVATE_STEP_UP_MESSAGE =
  "Reactivating an account with admin roles needs the admin console with a fresh two-step check.";

/** Shown when a change was refused again right after a good code: it is not retried. */
export const STEP_UP_AGAIN_MESSAGE =
  "That change was still refused after the code. Start it again.";

/** Shown when the person closes the code prompt instead of giving a code. */
export const STEP_UP_CANCELLED_MESSAGE = "Cancelled. This change was not made.";

/** Said when the refusal arrives after the screen was closed: nobody can give a code there. */
export const STEP_UP_NOT_MADE_MESSAGE =
  "The last change was not made: it needs a fresh two-step check. Start it again.";

/** The same, where it is known for whom the change was. */
export function notMadeMessage(username: string): string {
  return `A change for ${username} was not made: it needs a fresh two-step check. Open the person again to make it.`;
}

/** Said when the answer is missing: the change can have been stored all the same. */
export function notKnownMessage(
  what: string,
  look: string,
  storedNow?: string
): string {
  const now = storedNow ? ` What is stored now: ${storedNow}.` : "";
  return `It is not known whether ${what}: something went wrong.${now} Check ${look} before you try again.`;
}

/** Said when a change of `access` ends and its field is not there to say it. */
export function accessNotChangedMessage(
  access: string,
  username: string,
  why = "it can no longer be changed here"
): string {
  return `The ${access} of ${username} was not changed: ${why}.`;
}

/** Said when a private link was made and its panel is not there to show it. */
export function linkNotShownMessage(email: string): string {
  return `A link was made for ${email}, but it is not shown any more. Make a new one when you need it.`;
}

/**
 * True when nothing was stored: the API said no, or the press never left for want of
 * signal. Without such an answer nobody knows.
 */
export function isRefusal(error: unknown): boolean {
  if (error instanceof NotSentError) return true;
  const status = statusOf(error);
  return status !== undefined && status >= 400 && status < 500;
}

/** True for the API's 403 `step_up_required` refusal (body `code`, or named in detail). */
export function isStepUpRequired(error: unknown): boolean {
  if (statusOf(error) !== 403 || !error || typeof error !== "object") {
    return false;
  }
  const data = "data" in error ? error.data : undefined;
  let code: unknown;
  if (data && typeof data === "object" && "code" in data) code = data.code;
  else if ("code" in error) code = error.code;
  return (
    code === STEP_UP_CODE || hrApiErrorMessage(error).includes(STEP_UP_CODE)
  );
}

/** Which part of two-step sign-in the API's 403 says is missing. */
export function twoStepProblem(error: unknown): TwoStepProblem | null {
  if (statusOf(error) !== 403) return null;
  return twoStepProblemIn(hrApiErrorMessage(error));
}

export const TWO_STEP_NEEDED: Record<TwoStepProblem, string> = {
  "set-up":
    "This change was not made. It needs two-step verification, which your account does not have yet. Set it up, then sign in again.",
  "sign-in":
    "This change was not made. It needs a sign-in with your authenticator code.",
};

/** Plain-language outcome for a failed superuser admin action. */
export function describeSuperuserFailure(
  error: unknown
): SuperuserActionFailure {
  if (error instanceof NotSentError) return expected(error.message);
  const status = statusOf(error);
  const detail = hrApiErrorMessage(error);
  if (status === 403 && detail.includes(MFA_CODE)) {
    return expected(
      "Set up two-step verification (an authenticator app) in your account security, then sign in with it. Superuser powers need it.",
      true
    );
  }
  const problem = twoStepProblem(error);
  if (problem) return expected(TWO_STEP_NEEDED[problem], problem === "set-up");
  if (status === 403) return expected("Only a superuser can do this.");
  if (status === 404) {
    return expected("This account no longer exists. Refresh the list.");
  }
  if (status === 409) {
    return expected(
      `${detail.replace(TRAILING_DOT, "")}. Nothing was changed.`
    );
  }
  if (status === 429) {
    return expected("Too many attempts. Wait a minute and try again.");
  }
  return {
    mfaRequired: false,
    message: "Something went wrong. Try again.",
    unexpected: true,
  };
}

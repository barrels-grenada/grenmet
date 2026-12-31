import { NotSentError } from "@barrelsgd/ui/lib/not-sent";
import type { TwoStepProblem } from "@barrelsgd/ui/lib/two-step-refusal";
import { twoStepProblemIn } from "@barrelsgd/ui/lib/two-step-refusal";

const STEP_UP_CODE = "step_up_required";

/** Shown when a change was refused again right after a good code: it is not retried. */
export const STEP_UP_AGAIN_MESSAGE =
  "That change was still refused after the code. Start it again.";

/** Shown when the person closes the code prompt instead of giving a code. */
export const STEP_UP_CANCELLED_MESSAGE = "Cancelled. This change was not made.";

/** Said when the refusal arrives after the screen was closed: nobody can give a code there. */
export const STEP_UP_NOT_MADE_MESSAGE =
  "The last change was not made: it needs a fresh two-step check. Start it again.";

export const TWO_STEP_NEEDED: Record<TwoStepProblem, string> = {
  "set-up":
    "This change was not made. It needs two-step verification, which your account does not have yet. Set it up, then sign in again.",
  "sign-in":
    "This change was not made. It needs a sign-in with your authenticator code.",
};

export function statusOf(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    return typeof error.status === "number" ? error.status : undefined;
  }
  return undefined;
}

/** `name` of a refusal's body, wherever the client put it. */
function bodyField(error: unknown, name: "code" | "detail"): string {
  const { data } = (error ?? {}) as { data?: Record<string, unknown> };
  const value =
    data?.[name] ?? (error as Record<string, unknown> | null)?.[name];
  return typeof value === "string" ? value : "";
}

/** Said when the answer is missing: the change can have been stored all the same. */
export function notKnownMessage(what: string, look: string): string {
  return `It is not known whether ${what}: something went wrong. Check ${look} before you try again.`;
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
  return (
    statusOf(error) === 403 &&
    (bodyField(error, "code") === STEP_UP_CODE ||
      bodyField(error, "detail").includes(STEP_UP_CODE))
  );
}

/** Which part of two-step sign-in the API's 403 says is missing. */
export function twoStepProblem(error: unknown): TwoStepProblem | null {
  return statusOf(error) === 403
    ? twoStepProblemIn(bodyField(error, "detail"))
    : null;
}

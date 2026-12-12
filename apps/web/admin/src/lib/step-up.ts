import { isAuthApiError } from "@barrelsgd/auth";

// Step-up (ADR-0070 section 3): high-impact superuser actions need a code from
// the authenticator within the last few minutes. FastAPI refuses with 403 and
// `code="step_up_required"`. This module is client-safe: the 403 check, the
// notice code, the form state and the wording. The server-only verify call is in
// `step-up-api.ts`. Nothing here retries an action; the user submits again.

export const STEP_UP_REQUIRED_CODE = "step_up_required";
const FORBIDDEN = 403;

/** The typed result a server action returns when FastAPI asks for a step-up. */
export interface StepUpRequired {
  status: "step_up_required";
}

/**
 * Recognises FastAPI's 403 `step_up_required` (ADR-0070 section 3). Returns the
 * typed result for that refusal and null for anything else, so the caller can
 * fall through to its usual handling.
 */
export function stepUpRequired(error: unknown): StepUpRequired | null {
  return isAuthApiError(error) &&
    error.status === FORBIDDEN &&
    error.code === STEP_UP_REQUIRED_CODE
    ? { status: "step_up_required" }
    : null;
}

/** The fixed `?notice=` code a redirect uses when a step-up is needed. */
export const STEP_UP_NOTICE = "step-up-required";

/** The banner text on a page that needs a step-up before the action runs. */
export const STEP_UP_PROBLEM_TEXT =
  "This action needs a current code from your authenticator, or your passkey. Nothing was changed.";

/** The action key sent with a passkey step-up request (the approval page words it). */
export const PASSKEY_STEP_UP_ACTION = "other_admin";

/** Set in this browser while a passkey step-up is out, so the return redeems once. */
export const PASSKEY_PENDING_KEY = "barrels-admin-passkey-step-up";

const SIX_DIGITS = /^\d{6}$/u;

/** What a step-up attempt ended with. Each value maps to fixed wording. */
export type StepUpOutcome =
  | "idle"
  | "verified"
  | "malformed"
  | "wrong-code"
  | "locked"
  | "sign-in-again"
  | "passkey-unavailable"
  | "failed";

export interface StepUpFormState {
  /**
   * After `verified`: the whole minutes the API granted (`expires_at` minus
   * `step_up_verified_at`; `AUTH_STEP_UP_MAX_AGE_MINUTES`, 1 to 120). Absent
   * when the answer gave no readable window.
   */
  minutes?: number;
  outcome: StepUpOutcome;
}

export const STEP_UP_IDLE: StepUpFormState = { outcome: "idle" };

/** Fixed wording per refusal. The API's detail text is never shown. */
export const STEP_UP_MESSAGES: Record<
  Exclude<StepUpOutcome, "idle" | "verified">,
  string
> = {
  malformed: "Enter the 6-digit code from your authenticator app.",
  "wrong-code":
    "That code is not right or has expired. Check the code in your authenticator app and try again.",
  locked: "Too many wrong codes. Wait a few minutes before you try again.",
  "sign-in-again":
    "Sign in again with your authenticator code, then retry this action.",
  "passkey-unavailable":
    "A passkey step-up is not available for this account. Use your authenticator code, or add a passkey in account security.",
  failed: "The code could not be checked. Nothing was changed. Try again.",
};

/**
 * Shown after a successful step-up, before the user tries the action again. It
 * names the window the API granted, never an assumed one.
 */
export function stepUpVerifiedText(minutes: number | undefined): string {
  if (minutes === undefined) return "Verified. Try again.";
  return `Verified for ${minutes} ${minutes === 1 ? "minute" : "minutes"}. Try again.`;
}

/** The sentence for a form state; empty before any result. */
export function stepUpMessage(state: StepUpFormState): string {
  if (state.outcome === "idle") return "";
  if (state.outcome === "verified") return stepUpVerifiedText(state.minutes);
  return STEP_UP_MESSAGES[state.outcome];
}

const MINUTE_MS = 60_000;

/**
 * The whole minutes between the verification and its expiry, from the API's
 * step-up answer. Undefined when either time is unreadable or the window is
 * not positive.
 */
export function stepUpWindowMinutes(
  verifiedAt: string,
  expiresAt: string
): number | undefined {
  const minutes = Math.round(
    (Date.parse(expiresAt) - Date.parse(verifiedAt)) / MINUTE_MS
  );
  return Number.isFinite(minutes) && minutes > 0 ? minutes : undefined;
}

/**
 * The code input's `pattern`: six digits with any spaces around or between
 * them, as `parseStepUpCode` accepts, so a pasted "123 456" is not blocked by
 * the browser. Valid under the `v` flag browsers use for `pattern`.
 */
export const STEP_UP_CODE_PATTERN = String.raw`\s*(?:\d\s*){6}`;

/** Maps the step-up endpoint's HTTP status to an outcome (400 wrong code, 429 locked). */
export function outcomeForStatus(status: number): StepUpOutcome {
  if (status === 400) return "wrong-code";
  if (status === 422) return "malformed";
  if (status === 429) return "locked";
  if (status === 403) return "sign-in-again";
  return "failed";
}

/** The six-digit code from the form, or undefined when it is not six digits. */
export function parseStepUpCode(formData: FormData): string | undefined {
  const value = formData.get("code");
  if (typeof value !== "string") return undefined;
  const code = value.replaceAll(/\s/gu, "");
  return SIX_DIGITS.test(code) ? code : undefined;
}

/** True for the `?notice=` code that asks the page to show the step-up form. */
export function isStepUpNotice(code: string | undefined): boolean {
  return code === STEP_UP_NOTICE;
}

import "server-only";

import { stepUpPublicSchema } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { isUuid } from "@/lib/page-query";
import { reportError } from "@/lib/report-error";

/**
 * Step-up for reading other people's pay (#3934). The API asks for a fresh
 * authenticator code on this app's session (`POST /auth/sessions/me/step-up`,
 * 403 `step_up_required` on the read); the code is checked there, never here, and
 * nothing about it is logged or reported.
 */
export type StepUpResult =
  | "verified"
  | "malformed"
  | "wrong-code"
  | "locked"
  | "sign-in-again"
  | "passkey-unavailable"
  | "failed";

/** The payroll screens that read amounts and so can ask for a step-up. */
export const STEP_UP_SECTIONS = ["rates", "tables"] as const;
/** One of them, or the pay of one period (`<period id>/pay`). */
export type StepUpSection = (typeof STEP_UP_SECTIONS)[number] | `${string}/pay`;

const PERIOD_PAY = "/pay";

const SIX_DIGITS = /^\d{6}$/u;
const WHITESPACE = /\s/gu;
const SLUG = /^[a-z0-9][a-z0-9-]*$/u;

/** Fixed wording per refusal; the API's detail text is never shown. */
export const STEP_UP_MESSAGES: Record<
  Exclude<StepUpResult, "verified">,
  string
> = {
  malformed: "Enter the 6-digit code from your authenticator app.",
  "wrong-code":
    "That code is not right or has expired. Check the code in your authenticator app and try again.",
  locked: "Too many wrong codes. Wait a few minutes before you try again.",
  "sign-in-again":
    "Your sign-in has not passed two-step verification. Set it up in your Barrels account security, sign out of Barrels HR and sign in again.",
  "passkey-unavailable":
    "A passkey step-up is not available for this account. Use your authenticator code, or add a passkey in your Barrels account security.",
  failed: "The code could not be checked. Try again.",
};

/** The notice in `?step_up=`, only if it is one of ours. */
export function stepUpNotice(
  raw: string | string[] | undefined
): Exclude<StepUpResult, "verified"> | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value !== undefined && Object.hasOwn(STEP_UP_MESSAGES, value)
    ? (value as Exclude<StepUpResult, "verified">)
    : null;
}

export function isStepUpSection(value: string): value is StepUpSection {
  return (
    (STEP_UP_SECTIONS as readonly string[]).includes(value) ||
    (value.endsWith(PERIOD_PAY) && isUuid(value.slice(0, -PERIOD_PAY.length)))
  );
}

export function isOrganisationSlug(value: string): boolean {
  return SLUG.test(value);
}

/** The six-digit code from the form, or undefined when it is not six digits. */
export function parseStepUpCode(data: FormData): string | undefined {
  const value = data.get("code");
  if (typeof value !== "string") {
    return undefined;
  }
  const code = value.replaceAll(WHITESPACE, "");
  return SIX_DIGITS.test(code) ? code : undefined;
}

function resultForStatus(status: number): StepUpResult {
  if (status === 400) {
    return "wrong-code";
  }
  if (status === 422) {
    return "malformed";
  }
  if (status === 429) {
    return "locked";
  }
  if (status === 403) {
    return "sign-in-again";
  }
  return "failed";
}

/** What a checked code approves: reading pay, or every other protected change. */
export type StepUpAction = "view_pay" | "other_admin";

/**
 * Check an authenticator code on this session, for one kind of action only. Never throws.
 */
export async function confirmStepUp(
  accessToken: string,
  code: string,
  action: StepUpAction
): Promise<StepUpResult> {
  try {
    await authApiFetch(
      getAuthConfig(),
      "/auth/sessions/me/step-up",
      stepUpPublicSchema,
      { accessToken, method: "POST", body: { action, code } }
    );
    return "verified";
  } catch (error) {
    if (isAuthApiError(error)) {
      const result = resultForStatus(error.status);
      if (result !== "failed") {
        return result;
      }
    }
    reportError(error, "hr-step-up");
    return "failed";
  }
}
